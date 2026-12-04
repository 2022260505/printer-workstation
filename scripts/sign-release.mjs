import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { createReadStream, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { installerName, manifestName, parseManifest } from '../backend/update.mjs';

const profile = process.env.LOCALAPPDATA;
const keyFile = process.env.LAB_MANAGER_SIGNING_KEY ?? (profile && join(profile, 'LabManagerRelease', 'ed25519.pem'));
if (!keyFile) throw new Error('Specify a private signing-key path outside the repository.');

const channelFile = new URL('../release-channel.json', import.meta.url);
const channel = JSON.parse(readFileSync(channelFile));
const input = process.argv[2];

if (input === '--init') {
  if (existsSync(keyFile) || channel.publicKey) throw new Error('A signing key already exists or is configured.');
  const { publicKey, privateKey } = generateKeyPairSync('ed25519', {
    publicKeyEncoding: { type: 'spki', format: 'pem' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  mkdirSync(dirname(keyFile), { recursive: true });
  writeFileSync(keyFile, privateKey, { flag: 'wx', mode: 0o600 });
  writeFileSync(channelFile, JSON.stringify({ ...channel, publicKey }, null, 2) + '\n');
  console.log('Release public key configured. The private key was written outside the repository.');
} else {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url)));
  if (!input || basename(input) !== installerName(version)) throw new Error(`Expected ${installerName(version)}`);
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(input)) hash.update(chunk);
  const payload = Buffer.from(JSON.stringify({
    format: 1, platform: 'win32-x64', version, filename: basename(input),
    size: statSync(input).size, sha256: hash.digest('hex'),
  }));
  const envelope = { payload: payload.toString('base64'), signature: sign(null, payload, readFileSync(keyFile)).toString('base64') };
  if (!parseManifest(envelope, '0.0.0', channel.publicKey)) throw new Error('Release manifest validation failed.');
  writeFileSync(join(dirname(input), manifestName), JSON.stringify(envelope, null, 2) + '\n');
  console.log(`Signed ${manifestName}`);
}
