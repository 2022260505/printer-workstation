import { createSocket } from 'node:dgram';
import { isIPv4 } from 'node:net';
import { networkInterfaces } from 'node:os';

const GROUP = '239.255.255.250';
const NOTIFY_PORTS = [1990, 2021];
const PRINTER_TYPE = 'urn:bambulab-com:device:3dprinter:1';
const SCAN_MS = 5000;
const search = (group, port) => Buffer.from([
  'M-SEARCH * HTTP/1.1', `HOST: ${group}:${port}`,
  'MAN: "ssdp:discover"', 'MX: 2', `ST: ${PRINTER_TYPE}`, '', '',
].join('\r\n'));

export function parsePrinterAnnouncement(message, host) {
  if (!isIPv4(host) || message.length > 8192) return null;
  const [start, ...lines] = message.toString().split(/\r?\n/);
  if (!/^(NOTIFY \* HTTP\/1\.[01]|HTTP\/1\.[01] 200(?: OK)?)$/i.test(start.trim())) return null;
  const headers = new Map();
  for (const line of lines) {
    const separator = line.indexOf(':');
    if (separator > 0) headers.set(line.slice(0, separator).trim().toLowerCase(), line.slice(separator + 1).trim());
  }
  if ((headers.get('nt') ?? headers.get('st'))?.toLowerCase() !== PRINTER_TYPE) return null;
  if (headers.get('nts')?.toLowerCase() === 'ssdp:byebye') return null;
  const serial = headers.get('usn');
  if (!serial || !/^[a-z\d]{6,32}$/i.test(serial)) return null;
  const model = headers.get('devmodel.bambu.com')?.slice(0, 64) || null;
  const name = headers.get('devname.bambu.com')?.slice(0, 100) || (model === 'O1D' ? 'Bambu Lab H2D' : '拓竹打印机');
  return { host, serial, name, model };
}

export function discoverPrinters({ group = GROUP, ports = NOTIFY_PORTS } = {}) {
  const interfaces = Object.values(networkInterfaces()).flat()
    .filter((address) => address.family === 'IPv4' && !address.internal);
  const printers = new Map();
  const sockets = [];
  let searchSent = false;
  let listeners = 0;

  return new Promise((resolve) => {
    function listen(port, onListening) {
      const socket = createSocket({ type: 'udp4', reuseAddr: true });
      sockets.push(socket);
      socket.on('error', () => {});
      socket.on('message', (message, remote) => {
        const printer = parsePrinterAnnouncement(message, remote.address);
        if (!printer) return;
        const key = printer.serial.toUpperCase();
        if (printers.has(key) || printers.size < 128) printers.set(key, printer);
      });
      socket.bind(port, () => onListening(socket));
    }

    for (const port of ports) {
      listen(port, (socket) => {
        listeners++;
        for (const { address } of interfaces) {
          try { socket.addMembership(group, address); } catch { /* Interface cannot join multicast. */ }
        }
      });
    }
    listen(0, (socket) => {
      socket.setMulticastTTL(1);
      for (const port of ports) {
        socket.send(search(group, port), port, group, (error) => { if (!error) searchSent = true; });
      }
    });
    setTimeout(() => {
      for (const socket of sockets) {
        try { socket.close(); } catch { /* A socket that failed to bind can already be closed. */ }
      }
      const devices = [...printers.values()].sort((a, b) => a.name.localeCompare(b.name) || a.serial.localeCompare(b.serial));
      resolve({ devices, available: searchSent || listeners > 0 });
    }, SCAN_MS);
  });
}
