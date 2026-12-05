import assert from 'node:assert/strict';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { fixtureScene } from '../backend/demo-fixtures.mjs';
import { readPrinterReplay } from '../backend/printer-replay.mjs';

test('demo scenes separate visitors from active members and never claim a live source', () => {
  const portraits = [{ id: 'astronomy', active: true }, { id: 'newcomer', active: false }];
  assert.deepEqual(fixtureScene({ selection: ['astronomy', 'visitor-one'], portraits }),
    { state: 'multiple', people: 2, members: ['astronomy'], elapsed: 0 });
  assert.equal(fixtureScene({ selection: ['newcomer'], portraits }).state, 'unknown');
  assert.throws(() => fixtureScene({ selection: ['unrecognized'], portraits }), /演示场景/);
});

test('the packaged replay contains synthetic telemetry with changes across frames', async () => {
  const replay = await readPrinterReplay(fileURLToPath(new URL('../resources/printer-replay-sample.labdemo', import.meta.url)));
  assert.ok(replay.frames.length > 1);
  assert.ok(replay.statuses.every(({ value }) => value.source === 'printer-replay' && value.currentJob.name.startsWith('模拟任务')));
  assert.ok(replay.statuses.at(-1).value.currentJob.progress > replay.statuses[0].value.currentJob.progress);
});
