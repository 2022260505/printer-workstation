import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { isDeepStrictEqual } from 'node:util';

const schema = `
  CREATE TABLE storage_revision (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL) STRICT;
  INSERT INTO storage_revision VALUES (1, 0);
  CREATE TABLE organizations (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload BLOB NOT NULL) STRICT;
  CREATE TABLE members (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload BLOB NOT NULL) STRICT;
  CREATE TABLE member_organizations (
    member_id TEXT NOT NULL REFERENCES members(id) ON DELETE CASCADE,
    organization_id TEXT NOT NULL REFERENCES organizations(id),
    position INTEGER NOT NULL,
    PRIMARY KEY (member_id, organization_id)
  ) STRICT;
  CREATE INDEX member_organizations_by_organization ON member_organizations (organization_id, member_id);
  CREATE TABLE training_results (
    member_id TEXT PRIMARY KEY REFERENCES members(id) ON DELETE CASCADE, payload BLOB NOT NULL
  ) STRICT;
  CREATE TABLE print_records (
    id TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id),
    position INTEGER NOT NULL, payload BLOB NOT NULL
  ) STRICT;
  CREATE INDEX print_records_by_member ON print_records (member_id, position);
  CREATE TABLE printer_faults (id TEXT PRIMARY KEY, position INTEGER NOT NULL, payload BLOB NOT NULL) STRICT;
`;

const faultId = ({ key, code, time }) =>
  createHash('sha256').update(JSON.stringify([key, code, time])).digest('hex');

function transaction(db, run, mode = '') {
  db.exec(`BEGIN ${mode}`);
  try {
    const result = run();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw error;
  }
}

export function openSqliteRiskStore(file, encryption, { legacy } = {}) {
  const db = new DatabaseSync(file);
  try {
    db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
    const encrypt = (data) => encryption.encryptString(JSON.stringify(data));
    const decrypt = (payload) => JSON.parse(encryption.decryptString(Buffer.from(payload)));
    const tables = {
      organizations: { name: 'organizations', id: (row) => row.id },
      users: { name: 'members', id: (row) => row.id },
      records: { name: 'print_records', id: (row) => row.id },
      faults: { name: 'printer_faults', id: faultId },
    };

    function writeCollection(collection, value, previous) {
      const { name, id } = tables[collection];
      const old = new Map(previous.map((row, position) => [id(row), { row, position }]));
      const withMember = collection === 'records';
      const upsert = db.prepare(`INSERT INTO ${name} (id, position, payload${withMember ? ', member_id' : ''})
        VALUES (?, ?, ?${withMember ? ', ?' : ''})
        ON CONFLICT(id) DO UPDATE SET position = excluded.position, payload = excluded.payload
        ${withMember ? ', member_id = excluded.member_id' : ''}`);

      value.forEach((row, position) => {
        const key = id(row);
        const prior = old.get(key);
        old.delete(key);
        if (prior?.position === position && isDeepStrictEqual(row, prior.row)) return;
        if (collection === 'users') {
          const { id: memberId, organizationIds = [], quizResult, ...profile } = row;
          const { id: previousId, organizationIds: oldGroups = [], quizResult: oldQuiz, ...oldProfile } = prior?.row ?? {};
          if (position !== prior?.position || !isDeepStrictEqual(profile, oldProfile)) {
            upsert.run(memberId, position, encrypt(profile));
          }
          if (!isDeepStrictEqual(organizationIds, oldGroups)) {
            db.prepare('DELETE FROM member_organizations WHERE member_id = ?').run(memberId);
            const add = db.prepare('INSERT INTO member_organizations VALUES (?, ?, ?)');
            organizationIds.forEach((organizationId, index) => add.run(memberId, organizationId, index));
          }
          if (!isDeepStrictEqual(quizResult, oldQuiz)) {
            if (quizResult == null) db.prepare('DELETE FROM training_results WHERE member_id = ?').run(memberId);
            else db.prepare(`INSERT INTO training_results VALUES (?, ?)
              ON CONFLICT(member_id) DO UPDATE SET payload = excluded.payload`).run(memberId, encrypt(quizResult));
          }
        } else if (collection === 'records') {
          const { id: recordId, userId, ...record } = row;
          upsert.run(recordId, position, encrypt(record), userId);
        } else if (collection === 'organizations') {
          const { id: organizationId, ...organization } = row;
          upsert.run(organizationId, position, encrypt(organization));
        } else {
          upsert.run(key, position, encrypt(row));
        }
      });
      return [...old.keys()];
    }

    function persist(value, previous = {}) {
      const removals = Object.entries(tables).map(([key, { name }]) => ({
        name, ids: writeCollection(key, value[key] ?? [], previous[key] ?? []),
      }));
      for (const { name, ids } of removals.reverse()) {
        if (!ids.length) continue;
        const remove = db.prepare(`DELETE FROM ${name} WHERE id = ?`);
        for (const id of ids) remove.run(id);
      }
    }

    transaction(db, () => {
      const { user_version: version } = db.prepare('PRAGMA user_version').get();
      if (version === 1) return;
      if (version !== 0) throw new Error('Unsupported SQLite user data version');
      db.exec(schema);
      if (legacy) persist(legacy.read());
      db.exec('PRAGMA user_version = 1');
    }, 'IMMEDIATE');

    let persisted;
    let revision;
    return {
      read() {
        persisted = transaction(db, () => {
          revision = db.prepare('SELECT revision FROM storage_revision WHERE id = 1').get().revision;
          const members = new Map(db.prepare('SELECT id, payload FROM members ORDER BY position').all()
            .map(({ id, payload }) => [id, { id, ...decrypt(payload), organizationIds: [] }]));
          for (const row of db.prepare('SELECT * FROM member_organizations ORDER BY position').iterate()) {
            members.get(row.member_id).organizationIds.push(row.organization_id);
          }
          for (const { member_id, payload } of db.prepare('SELECT * FROM training_results').iterate()) {
            members.get(member_id).quizResult = decrypt(payload);
          }
          const organizations = db.prepare('SELECT id, payload FROM organizations ORDER BY position').all()
            .map(({ id, payload }) => ({ id, ...decrypt(payload) }));
          const records = db.prepare('SELECT id, member_id, payload FROM print_records ORDER BY position').all()
            .map(({ id, member_id, payload }) => ({ id, userId: member_id, ...decrypt(payload) }));
          const faults = db.prepare('SELECT payload FROM printer_faults ORDER BY position').all()
            .map(({ payload }) => decrypt(payload));
          return { version: 1, users: [...members.values()], organizations, records, faults };
        });
        return structuredClone(persisted);
      },
      write(value) {
        if (!persisted) throw new Error('Read the user database before updating it');
        const snapshot = structuredClone(value);
        transaction(db, () => {
          const updated = db.prepare('UPDATE storage_revision SET revision = revision + 1 WHERE id = 1 AND revision = ?')
            .run(revision);
          if (!updated.changes) throw new Error('本机档案已在其他进程中修改，请重新打开工作站后再试。');
          persist(snapshot, persisted);
        }, 'IMMEDIATE');
        persisted = snapshot;
        revision++;
      },
      close: () => db.close(),
    };
  } catch (error) {
    db.close();
    throw error;
  }
}
