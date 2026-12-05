import assert from 'node:assert/strict';
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { openSqliteRiskStore } from '../backend/sqlite-risk.mjs';
import { createUserRisk, openRiskStore } from '../backend/user-risk.mjs';

const owner = { login: 'lab-owner-private', pin: '928374' };
const member = { login: 'club-member-private', name: 'Private Member', pin: '784936' };

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'lab-manager-sqlite-'));
  const file = join(directory, 'user-risk.sqlite3');
  const legacyFile = join(directory, 'user-risk.bin');
  const key = randomBytes(32);
  const encryption = {
    encryptString(value) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(value) {
      const decipher = createDecipheriv('aes-256-gcm', key, value.subarray(0, 12));
      decipher.setAuthTag(value.subarray(12, 28));
      return Buffer.concat([decipher.update(value.subarray(28)), decipher.final()]).toString();
    },
  };
  const legacy = openRiskStore(legacyFile, encryption);
  const connections = [];
  t.after(() => {
    for (const connection of connections.reverse()) connection.close();
    rmSync(directory, { recursive: true, force: true });
  });
  const open = (source = legacy) => {
    const store = openSqliteRiskStore(file, encryption, { legacy: source });
    connections.push(store);
    return store;
  };
  return { file, legacyFile, legacy, open };
}

test('SQLite imports legacy data once, keeps private fields encrypted and persists normal member edits', async (t) => {
  const { file, legacyFile, legacy, open } = fixture(t);
  const original = createUserRisk({ store: legacy });
  original.bootstrap(owner.login, owner.pin);
  await original.request('login', owner);
  const area = await original.request('add-organization', { kind: 'association', name: 'Private Association' });
  const organizationId = area.organizations[0].id;
  const added = await original.request('add-user', { ...member, organizationIds: [organizationId] });
  const memberId = added.users.find(({ login }) => login === member.login).id;
  const data = legacy.read();
  const quiz = { score: 2, total: 3, at: 1000 };
  data.users.find(({ id }) => id === memberId).quizResult = quiz;
  data.records.push({ id: 'test-record', userId: memberId, status: 'completed', deviceKey: 'Private Printer' });
  data.faults = [{ key: 'Private Printer', code: 'PRINT_FAILED', time: 1000 }];
  legacy.write(data);
  const bytes = readFileSync(legacyFile);

  const store = open();
  const imported = store.read();
  assert.deepEqual(imported, data);
  assert.ok(readFileSync(file).subarray(0, 15).equals(Buffer.from('SQLite format 3')));
  for (const privateValue of [member.login, member.name, member.pin, 'Private Printer', 'Private Association']) {
    assert.equal(readFileSync(file).includes(Buffer.from(privateValue)), false);
  }
  const query = new DatabaseSync(file, { readOnly: true });
  try {
    const relationship = query.prepare('SELECT member_id, organization_id FROM member_organizations').get();
    assert.equal(relationship.member_id, memberId);
    assert.equal(relationship.organization_id, organizationId);
    assert.equal(query.prepare('SELECT member_id FROM training_results').get().member_id, memberId);
    assert.equal(query.prepare('SELECT member_id FROM print_records').get().member_id, memberId);
  } finally {
    query.close();
  }
  const service = createUserRisk({ store });
  await service.request('login', owner);
  await service.request('update-user', { id: memberId, active: true, trained: true, name: 'Updated Member' });
  assert.deepEqual(readFileSync(legacyFile), bytes);
  const restarted = createUserRisk({ store: open({ read() { assert.fail('Reimported legacy data'); } }) });
  const view = await restarted.request('login', member);
  assert.equal(view.user.name, 'Updated Member');
  assert.equal(view.user.trained, true);
  assert.deepEqual(view.quizResult, quiz);
  assert.equal(view.records[0].status, 'completed');
});

test('SQLite rolls back failed imports and edits and detects a stale writer', async (t) => {
  const { legacy, open } = fixture(t);
  const bad = { version: 1, users: [{ id: 'm1', organizationIds: ['missing'] }], records: [] };
  legacy.write(bad);
  assert.throws(() => open(), /FOREIGN KEY constraint failed/);
  legacy.write({ ...bad, organizations: [{ id: 'missing', name: 'Imported', kind: 'department' }] });
  const first = open();
  const second = open();
  const snapshot = first.read();
  const stale = second.read();
  const invalid = structuredClone(snapshot);
  invalid.users[0].organizationIds.push('different-missing');
  assert.throws(() => first.write(invalid), /FOREIGN KEY constraint failed/);
  assert.deepEqual(second.read(), snapshot);
  snapshot.users[0].name = 'Saved';
  first.write(snapshot);
  stale.users[0].name = 'Stale edit';
  assert.throws(() => second.write(stale), /其他进程/);
  assert.equal(second.read().users[0].name, 'Saved');
});
