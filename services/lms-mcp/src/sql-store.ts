import type { MonitorStore, StoredChange } from "./monitor.ts";
import type { Change } from "./snapshot.ts";
import type { CourseSnapshot } from "./snapshot.ts";

/** The part of Durable Object SQLite storage the monitor uses. */
export interface SqlLike {
  exec(query: string, ...bindings: unknown[]): { toArray(): Record<string, unknown>[] };
}

export class SqlStore implements MonitorStore {
  readonly #sql: SqlLike;

  constructor(sql: SqlLike) {
    this.#sql = sql;
    sql.exec("CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    sql.exec("CREATE TABLE IF NOT EXISTS courses (id TEXT PRIMARY KEY, json TEXT NOT NULL)");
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

  lastSeq(): number {
    return Number(this.#sql.exec("SELECT COALESCE(MAX(seq), 0) AS seq FROM changes").toArray()[0]?.seq ?? 0);
  }

  pruneChanges(before: string): void {
    this.#sql.exec("DELETE FROM changes WHERE at < ?", before);
  }
}
