import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { capturePrinterReplay, readPrinterReplay, savePrinterReplay } from '../backend/printer-replay.mjs';

test('printer replay keeps camera frames and safe telemetry across a portable export', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'lab-replay-test-'));
  const file = join(directory, 'printer.labdemo');
  let frameId = 0;
  try {
    const replay = await capturePrinterReplay({
      duration: 25,
      readFrame: () => ({ state: 'ready', frameId: ++frameId, jpeg: Buffer.from([255, 216, 255, 219, 255, 217]) }),
      readStatus: async () => ({ source: 'bambu-studio', connection: 'online', state: 'busy',
        currentJob: { name: '样件', progress: 37, status: 'printing', id: 'private-id' }, accessCode: 'secret' }),
    });
    await savePrinterReplay(file, replay);
    const opened = await readPrinterReplay(file);
    assert.equal(opened.frames.length, 1);
    assert.equal(opened.statuses[0].value.currentJob.progress, 37);
    assert.equal(opened.statuses[0].value.currentJob.id, undefined);
    assert.equal(opened.statuses[0].value.accessCode, undefined);
    await writeFile(file, JSON.stringify({ ...opened, frames: [{ at: 0, jpeg: '<svg/>' }] }));
    await assert.rejects(readPrinterReplay(file), /回放包/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
