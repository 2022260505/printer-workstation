import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { openAssistantHistory } from '../backend/assistant-history.mjs';

test('local assistant history isolates owners, preserves titles and appends replies after reopening', () => {
  const directory = mkdtempSync(join(tmpdir(), 'lab-chat-test-'));
  const file = join(directory, 'chat.sqlite3');
  const encryption = {
    isEncryptionAvailable: () => true,
    getSelectedStorageBackend: () => 'test',
    encryptString: (value) => Buffer.from(value, 'utf8'),
    decryptString: (value) => value.toString('utf8'),
  };
  let history = openAssistantHistory(file, encryption);
  try {
    const question = { role: 'user', content: '打印进度如何？' };
    const reply = { role: 'assistant', content: '工作站正在读取进度。' };
    history.append('member-a', 'one', [question, reply]);
    const withFiles = { role: 'user', content: '怎样校准？', attachments: [
      { kind: 'image', name: 'printer.png', preview: 'data:image/jpeg;base64,YWJj', path: 'local-file' },
      { kind: 'document', name: 'instructions.txt', text: 'original content' },
    ] };
    history.append('member-a', 'two', [withFiles]);
    history.append('member-b', 'one', [{ role: 'user', content: '独立会话' }]);
    history.close();
    history = openAssistantHistory(file, encryption);
    history.append('member-a', 'one', [reply]);
    assert.deepEqual(history.read('member-a', 'one'), [question, reply, reply]);
    assert.deepEqual(history.read('member-a', 'two')[0].attachments, [
      { kind: 'image', name: 'printer.png', preview: 'data:image/jpeg;base64,YWJj' }, { kind: 'document', name: 'instructions.txt' },
    ]);
    assert.deepEqual(history.read('member-b', 'two'), []);
    assert.deepEqual(history.list('member-b').map(({ title }) => title), ['独立会话']);
    assert.equal(history.list('member-a').find(({ id }) => id === 'one').title, question.content);
  } finally {
    history.close();
    rmSync(directory, { recursive: true, force: true });
  }
});
