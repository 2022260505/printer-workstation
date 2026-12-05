import { DatabaseSync } from 'node:sqlite';

function attachmentPreviews(items) {
  if (!Array.isArray(items)) return undefined;
  const previews = items.slice(0, 5).flatMap((item) => {
    if (!item || typeof item.name !== 'string' || !['image', 'document'].includes(item.kind)) return [];
    const { kind, name, preview } = item;
    return [{ kind, name: name.slice(0, 180), ...(kind === 'image' && typeof preview === 'string' && preview.length < 65000 &&
      /^data:image\/jpeg;base64,[\da-z+/]+={0,2}$/i.test(preview) && { preview }) }];
  });
  return previews.length ? previews : undefined;
}

export function openAssistantHistory(file, encryption) {
  if (!encryption.isEncryptionAvailable() ||
      (process.platform === 'linux' && encryption.getSelectedStorageBackend() === 'basic_text')) {
    throw new Error('系统加密不可用。');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA busy_timeout = 3000; PRAGMA foreign_keys = ON;');
  db.exec(`
    CREATE TABLE IF NOT EXISTS conversations (
      owner TEXT NOT NULL, id TEXT NOT NULL, title BLOB NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY (owner, id)
    ) STRICT;
    CREATE TABLE IF NOT EXISTS messages (
      sequence INTEGER PRIMARY KEY, owner TEXT NOT NULL, conversation TEXT NOT NULL, payload BLOB NOT NULL,
      FOREIGN KEY (owner, conversation) REFERENCES conversations (owner, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS conversations_recent ON conversations (owner, updated DESC);
    CREATE INDEX IF NOT EXISTS messages_ordered ON messages (owner, conversation, sequence);
  `);
  const list = db.prepare('SELECT id, title, updated FROM conversations WHERE owner = ? ORDER BY updated DESC, rowid DESC');
  const read = db.prepare('SELECT payload FROM messages WHERE owner = ? AND conversation = ? ORDER BY sequence');
  const thread = db.prepare(`INSERT INTO conversations VALUES (?, ?, ?, ?)
    ON CONFLICT (owner, id) DO UPDATE SET updated = excluded.updated RETURNING id, title, updated`);
  const insert = db.prepare('INSERT INTO messages (owner, conversation, payload) VALUES (?, ?, ?)');
  const seal = (data) => encryption.encryptString(JSON.stringify(data));
  const unseal = (payload) => JSON.parse(encryption.decryptString(Buffer.from(payload)));
  const summary = ({ id, title, updated }) => ({ id, title: unseal(title), updated });

  return {
    list: (owner) => list.all(owner).map(summary),
    read: (owner, id) => read.all(owner, id).map(({ payload }) => unseal(payload)),
    append(owner, id, messages) {
      if (!Array.isArray(messages) || !messages.length || messages.length > 2 ||
          messages.some((m) => !['user', 'assistant'].includes(m?.role) ||
            typeof m.content !== 'string' || !m.content.trim() || m.content.length > 4000)) {
        throw new Error('会话消息格式无效。');
      }
      const title = messages[0].role === 'user' ? messages[0].content.trim().replace(/\s+/g, ' ').slice(0, 48) : '工作站对话';
      db.exec('BEGIN IMMEDIATE');
      try {
        const result = summary(thread.get(owner, id, seal(title), Date.now()));
        for (const { role, content, localOnly, attachments } of messages) {
          const previews = attachmentPreviews(attachments);
          insert.run(owner, id, seal({ role, content, ...(localOnly === true && { localOnly }), ...(previews && { attachments: previews }) }));
        }
        db.exec('COMMIT');
        return result;
      } catch (error) {
        db.exec('ROLLBACK');
        throw error;
      }
    },
    close: () => db.close(),
  };
}
