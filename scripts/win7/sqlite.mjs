import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

let SqlDatabase;

export function initializeDatabase(sql) {
  SqlDatabase = sql.Database;
}

function open(path) {
  let db;
  try { db = new SqlDatabase(readFileSync(path)); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    db = new SqlDatabase();
  }
  db.run('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
  return db;
}

export class DatabaseSync {
  constructor(path) {
    this.path = path;
    this.db = open(path);
    this.isTransaction = false;
    this.dirty = false;
  }

  flush() {
    if (!this.dirty || this.isTransaction) return;
    const temporary = `${this.path}.${randomUUID()}.tmp`;
    try {
      writeFileSync(temporary, this.db.export(), { flag: 'wx' });
      renameSync(temporary, this.path);
    } catch (error) {
      this.db.close();
      this.db = open(this.path);
      throw error;
    } finally {
      this.dirty = false;
      this.db.run('PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 3000;');
      rmSync(temporary, { force: true });
    }
  }

  exec(sql) {
    const type = sql.trimStart().split(/\s+|;/, 1)[0].toUpperCase();
    if (type === 'BEGIN' && !this.isTransaction) {
      const snapshot = open(this.path);
      this.db.close();
      this.db = snapshot;
    }
    this.db.exec(sql);
    if (type === 'BEGIN') this.isTransaction = true;
    else if (type === 'COMMIT' || type === 'ROLLBACK') {
      this.isTransaction = false;
      if (type === 'ROLLBACK') this.dirty = false;
    } else if (type !== 'PRAGMA' && type !== 'SELECT') {
      this.dirty = true;
    } else if (/PRAGMA\s+user_version\s*=/i.test(sql)) {
      this.dirty = true;
    }
    this.flush();
  }

  prepare(sql) {
    const write = /^\s*(?:INSERT|UPDATE|DELETE)\b/i.test(sql);
    const run = (params, collect) => {
      const statement = this.db.prepare(sql);
      const rows = [];
      try {
        statement.bind(params);
        while (statement.step()) if (collect) rows.push(statement.getAsObject());
      } finally {
        statement.free();
      }
      const changes = this.db.getRowsModified();
      if (write) this.dirty = true;
      this.flush();
      return { changes, rows };
    };
    return {
      all: (...params) => run(params, true).rows,
      get: (...params) => run(params, true).rows[0],
      iterate: (...params) => run(params, true).rows,
      run: (...params) => ({ changes: run(params, false).changes }),
    };
  }

  close() {
    this.flush();
    this.db.close();
  }
}
