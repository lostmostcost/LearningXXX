import type { MonitorStore, StoredChange } from "./monitor.ts";
import type { Change } from "./snapshot.ts";
import type { CourseSnapshot } from "./snapshot.ts";

/** The part of Durable Object SQLite storage the monitor uses. */
export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

const BLOB_PART = 1_000_000;

export class SqlStore implements MonitorStore {
  readonly #sql: SqlLike;

  constructor(sql: SqlLike) {
    this.#sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, json TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS blobs (key TEXT NOT NULL, part INTEGER NOT NULL, data BLOB NOT NULL, PRIMARY KEY (key, part))");
    sql.exec("CREATE TABLE IF NOT EXISTS changes (seq INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, json TEXT NOT NULL)");
  }

  getValue<T>(key: string): T | undefined {
    const row = this.#sql.exec("SELECT value FROM kv WHERE key = ?", key).toArray()[0];
    return row ? (JSON.parse(String(row.value)) as T) : undefined;
  }

  setValue(key: string, value: unknown): void {
    this.#sql.exec("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, JSON.stringify(value));
  }

  deleteValue(key: string): void {
    this.#sql.exec("DELETE FROM kv WHERE key = ?", key);
  }

  /** Raw bytes in parts of BLOB_PART, under the 2 MB a row may hold. */
  putBytes(key: string, bytes: Uint8Array): void {
    this.deleteBytes(key);
    for (let i = 0, part = 0; i < bytes.byteLength; i += BLOB_PART, part += 1) {
      this.#sql.exec("INSERT INTO blobs (key, part, data) VALUES (?, ?, ?)", key, part, bytes.slice(i, i + BLOB_PART).buffer);
    }
  }

  getBytes(key: string): Uint8Array | undefined {
    const parts = this.#sql.exec("SELECT data FROM blobs WHERE key = ? ORDER BY part", key).toArray().map((r) => new Uint8Array(r.data as ArrayBuffer));
    if (!parts.length) return undefined;
    const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0));
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.byteLength; }
    return out;
  }

  deleteBytes(key: string): void {
    this.#sql.exec("DELETE FROM blobs WHERE key = ?", key);
  }

  courses(): CourseSnapshot[] {
    return this.#sql.exec("SELECT json FROM courses ORDER BY id").toArray().map((r) => JSON.parse(String(r.json)) as CourseSnapshot);
  }

  saveCourses(courses: readonly CourseSnapshot[]): void {
    this.#sql.exec("DELETE FROM courses");
    for (const c of courses) this.#sql.exec("INSERT INTO courses (id, json) VALUES (?, ?)", c.id, JSON.stringify(c));
  }

  addChanges(changes: readonly Change[], at: string): void {
    for (const c of changes) this.#sql.exec("INSERT INTO changes (at, json) VALUES (?, ?)", at, JSON.stringify(c));
  }

  changesSince(seq: number, limit: number): StoredChange[] {
    return this.#sql.exec("SELECT seq, at, json FROM changes WHERE seq > ? ORDER BY seq LIMIT ?", seq, limit).toArray()
      .map((r) => ({ ...(JSON.parse(String(r.json)) as Change), seq: Number(r.seq), at: String(r.at) }));
  }

  latestChanges(limit: number): StoredChange[] {
    return this.#sql.exec("SELECT seq, at, json FROM changes ORDER BY seq DESC LIMIT ?", limit).toArray()
      .reverse()
      .map((r) => ({ ...(JSON.parse(String(r.json)) as Change), seq: Number(r.seq), at: String(r.at) }));
  }

  lastSeq(): number {
    return Number(this.#sql.exec("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").toArray()[0]?.seq ?? 0);
  }

  pruneChanges(before: string): void {
    this.#sql.exec("DELETE FROM changes WHERE at < ?", before);
  }
}
