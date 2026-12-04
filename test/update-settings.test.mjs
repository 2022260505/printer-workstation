import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openAssistantSettings } from '../backend/assistant-settings.mjs';
import { checkUpdate, downloadUpdate, installerName, parseManifest } from '../backend/update.mjs';

test('OTA accepts a signed newer full installer and rejects tampering', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lab-manager-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const bytes = Buffer.from('full installer test data');
  const update = {
    format: 1, platform: 'win32-x64', version: '0.1.8', filename: installerName('0.1.8'),
    size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
  };
  const payload = Buffer.from(JSON.stringify(update));
  const envelope = { payload: payload.toString('base64'), signature: sign(null, payload, privateKey).toString('base64') };
  assert.equal(parseManifest(envelope, '0.1.8', publicKey), null);
  assert.equal(parseManifest(envelope, '0.2.0', publicKey), null);
  assert.throws(() => parseManifest({ ...envelope, payload: Buffer.from('{}').toString('base64') }, '0.1.7', publicKey), /签名/);

  const releases = 'https://github.com/example/project/releases';
  const metadata = await checkUpdate({ releases, publicKey }, '0.1.7', async (url) => {
    assert.equal(url, releases + '/latest/download/lab-manager-update.json');
    return Response.json(envelope);
  });
  assert.equal(metadata.url, releases + '/download/v0.1.8/' + update.filename);
  const file = join(dir, update.filename);
  await downloadUpdate(metadata, file, () => {}, async () => new Response(bytes));
  assert.deepEqual(await readFile(file), bytes);
  await assert.rejects(downloadUpdate(metadata, join(dir, 'invalid.exe'), () => {},
    async () => new Response(Buffer.alloc(bytes.length))), /SHA-256/);
});

test('settings reopen across versions without clearing or forwarding an existing key to a new server', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'lab-manager-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'assistant-settings.bin');
  const encryption = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test',
    encryptString: (value) => Buffer.from(value).reverse(),
    decryptString: (value) => Buffer.from(value).reverse().toString(),
  };
  const settings = openAssistantSettings(file, encryption);
  const inputs = { base: 'http://127.0.0.1:11434/v1', model: 'example' };
  const saved = settings.write({ ...inputs, apiKey: 'local-test-key' });
  assert.doesNotMatch((await readFile(file)).toString(), /local-test-key/);
  assert.deepEqual(openAssistantSettings(file, encryption).read(), saved);
  assert.equal(settings.write({ ...inputs, model: 'other' }, saved).apiKey, saved.apiKey);
  assert.equal(settings.write({ ...inputs, base: 'https://api.example.com/v1' }, saved).apiKey, '');
  assert.throws(() => settings.write({ ...inputs, base: 'http://api.example.com/v1' }, saved), /HTTPS/);
});
