import { DatabaseSync } from 'node:sqlite'; import type { Store } from '../shared/service.ts';
export function openDb(path: string) { const db = new DatabaseSync(path); db.exec(`PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;
  CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS docs (kind TEXT, id TEXT, e REAL, v TEXT NOT NULL, PRIMARY KEY (kind, id)); CREATE INDEX IF NOT EXISTS docs_e ON docs (kind, e);
  CREATE TABLE IF NOT EXISTS candles (pair TEXT, tf TEXT, t INTEGER, o REAL, h REAL, l REAL, c REAL, v INTEGER, PRIMARY KEY (pair, tf, t)) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS cover (pair TEXT, tf TEXT, a INTEGER, PRIMARY KEY (pair, tf));`); return db; }
export class SqliteStore implements Store {
  db: DatabaseSync; constructor(db: DatabaseSync) { this.db = db; }
  get<T>(k: string) { const r = this.db.prepare('SELECT v FROM kv WHERE k = ?').get(k); return r ? (JSON.parse(r.v as string) as T) : null; }
  set(k: string, v: unknown) { this.db.prepare('INSERT INTO kv VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v').run(k, JSON.stringify(v)); }
  put(kind: string, id: string, e: number, v: unknown) { this.db.prepare('INSERT INTO docs VALUES (?, ?, ?, ?) ON CONFLICT (kind, id) DO UPDATE SET e = excluded.e, v = excluded.v').run(kind, id, e, JSON.stringify(v)); }
  one<T>(kind: string, id: string) { const r = this.db.prepare('SELECT v FROM docs WHERE kind = ? AND id = ?').get(kind, id); return r ? (JSON.parse(r.v as string) as T) : null; }
  list<T>(kind: string, limit = 200) { return this.db.prepare('SELECT v FROM docs WHERE kind = ? ORDER BY e DESC LIMIT ?').all(kind, limit).map((r) => JSON.parse(r.v as string) as T); }
  del(kind: string, id: string) { this.db.prepare('DELETE FROM docs WHERE kind = ? AND id = ?').run(kind, id); }
  wipe(kind: string) { this.db.prepare('DELETE FROM docs WHERE kind = ?').run(kind); }
}
