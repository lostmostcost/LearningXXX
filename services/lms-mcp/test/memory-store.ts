import type { MonitorStore, StoredChange } from "../src/monitor.ts";
import type { Change, CourseSnapshot } from "../src/snapshot.ts";

export class MemoryStore implements MonitorStore {
  values = new Map<string, string>();
  #courses: CourseSnapshot[] = [];
  #changes: StoredChange[] = [];
  #seq = 0;
  getValue<T>(key: string): T | undefined { const v = this.values.get(key); return v === undefined ? undefined : JSON.parse(v) as T; }
  setValue(key: string, value: unknown): void { this.values.set(key, JSON.stringify(value)); }
  deleteValue(key: string): void { this.values.delete(key); }
  blobs = new Map<string, Uint8Array>();
  putBytes(key: string, bytes: Uint8Array): void { this.blobs.set(key, bytes.slice()); }
  getBytes(key: string): Uint8Array | undefined { return this.blobs.get(key)?.slice(); }
  deleteBytes(key: string): void { this.blobs.delete(key); }
  courses(): CourseSnapshot[] { return structuredClone(this.#courses); }
  saveCourses(courses: readonly CourseSnapshot[]): void { this.#courses = structuredClone([...courses]); }
  addChanges(changes: readonly Change[], at: string): void { for (const c of changes) this.#changes.push({ ...c, seq: ++this.#seq, at }); }
  changesSince(seq: number, limit: number): StoredChange[] { return this.#changes.filter((c) => c.seq > seq).slice(0, limit); }
  latestChanges(limit: number): StoredChange[] { return this.#changes.slice(-limit); }
  lastSeq(): number { return this.#seq; }
  pruneChanges(before: string): void { this.#changes = this.#changes.filter((c) => c.at >= before); }
}
