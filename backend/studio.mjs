import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

export function studioCameraPath(appData = process.env.APPDATA) {
  return appData ? join(appData, 'BambuStudio', 'cameratools', 'ffmpeg.sdp') : null;
}

export function readStudioDevice(appData = process.env.APPDATA) {
  if (!appData) return { serial: null, cameraSdp: null };
  const root = join(appData, 'BambuStudio');
  const sdp = studioCameraPath(appData);
  let serial = null;
  try {
    const config = readFileSync(join(root, 'BambuStudio.conf'), 'utf8');
    // Bambu Studio appends a checksum comment after the JSON object.
    const json = config.slice(0, config.lastIndexOf('}') + 1);
    const selected = JSON.parse(json)?.app?.user_last_selected_machine;
    if (typeof selected === 'string' && /^[a-z\d]{6,32}$/i.test(selected)) serial = selected;
  } catch {
    // Studio may not be installed or may be replacing its configuration file.
  }
  return { serial, cameraSdp: existsSync(sdp) ? sdp : null };
}
