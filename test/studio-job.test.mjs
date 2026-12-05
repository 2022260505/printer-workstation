import assert from 'node:assert/strict';
import test from 'node:test';
import { parseStudioJob } from '../backend/studio-job.mjs';

test('Studio distinguishes a connected device with placeholders from missing telemetry', () => {
  const labels = ['Printing Progress', 'N/A', 'N/A', 'N/A', 'Layer: N/A', 'N/A'];
  const connected = parseStudioJob(labels, { deviceConnected: true });
  assert.equal(connected.reason, 'studio_connected_no_task');
  assert.equal(connected.state, 'unknown');
  assert.equal(connected.currentJob, null);
  assert.equal(parseStudioJob(labels).reason, 'studio_no_task_data');
  assert.equal(parseStudioJob([], { deviceConnected: true }).connection, 'offline');
});

test('Studio keeps active task state and reads localized layer labels', () => {
  const status = parseStudioJob(['列印進度', 'case.3mf', '40', '%', '層： 20/50', '列印中']);
  assert.equal(status.reason, null);
  assert.equal(status.state, 'busy');
  assert.equal(status.currentJob.progress, 40);
  assert.equal(status.currentJob.layer, 20);
  assert.equal(status.currentJob.totalLayers, 50);
});
