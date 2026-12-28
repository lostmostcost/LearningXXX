import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountKey, AppError, Id, type CollectionManifest, type Memo } from "@learningxxx/contracts";
import type { WeekNote } from "./week-notes.ts";

/**
 * WBS-086: the student's own notes, one per course and week (or "주차 없음").
 * Kept on this Mac per school account. Earlier versions of the app could put
 * a tidied copy next to a memo; one still there can be used or put away, and
 * the text before a replacement is kept for one undo.
 */

export const MAX_MEMO = 200_000;
const NONE = "none";

function fail(code: "INVALID_REQUEST" | "AUTH_REQUIRED" | "SCOPE_VIOLATION" | "NOT_FOUND", message: string, retryable = false): never {
  throw Object.assign(new Error(message), { appError: AppError.parse({ code, message, retryable }) });
}

const Stored = z.object({
  text: z.string().max(MAX_MEMO), updatedAt: z.string(),
  cleaned: z.object({ text: z.string(), at: z.string() }).optional(),
  previous: z.string().max(MAX_MEMO).optional(),
});
type Stored = z.infer<typeof Stored>;

export interface MemoOptions {
  root: string;
  accountKey: () => string | undefined;
  manifest: (courseId: string) => Promise<CollectionManifest | undefined>;
  now?: () => Date;
}

export class MemoService {
  readonly #o: MemoOptions;
  #writes: Promise<unknown> = Promise.resolve();
  constructor(options: MemoOptions) { this.#o = options; }

  #now(): string { return (this.#o.now?.() ?? new Date()).toISOString(); }

  #dir(courseId: string): { key: string; dir: string } {
    const key = this.#o.accountKey();
    if (!key) fail("AUTH_REQUIRED", "학교 자료를 먼저 수집해 계정을 확인하세요.");
    return { key, dir: join(this.#o.root, AccountKey.parse(key), Id.parse(courseId)) };
  }

  async #weekLabel(courseId: string, weekId: string | undefined): Promise<string> {
    if (weekId === undefined) return "주차 없음";
    const week = (await this.#o.manifest(courseId))?.weeks.find((w) => w.id === weekId);
    return week?.label ?? fail("INVALID_REQUEST", "이 과목에 없는 주차입니다.");
  }

  async #read(dir: string, weekId: string | undefined): Promise<Stored | undefined> {
    try { return Stored.parse(JSON.parse(await readFile(join(dir, `${weekId ?? NONE}.json`), "utf8"))); } catch { return undefined; }
  }

  async #write(key: string, dir: string, weekId: string | undefined, value: Stored): Promise<void> {
    if (this.#o.accountKey() !== key) fail("SCOPE_VIOLATION", "계정이 바뀌었습니다. 메모를 저장하지 않았습니다.");
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${weekId ?? NONE}.json`), temp = `${file}.${process.pid}.${Date.now()}.tmp`;
    await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
    await rename(temp, file);
  }

  /** Writes one at a time, so two quick saves never interleave. */
  #serial<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#writes.catch(() => undefined).then(work);
    this.#writes = next;
    return next;
  }

  #view(s: Stored | undefined): Memo {
    return { text: s?.text ?? "", updatedAt: s?.updatedAt ?? null, ...(s?.cleaned ? { cleaned: s.cleaned } : {}), canUndo: s?.previous !== undefined };
  }

  async get(courseId: string, weekId: string | undefined): Promise<Memo> {
    const { dir } = this.#dir(courseId);
    if (weekId !== undefined) await this.#weekLabel(courseId, weekId);
    return this.#view(await this.#read(dir, weekId));
  }

  /** Saves the text; refused when it was changed elsewhere since `base` (the time the editor loaded). */
  save(courseId: string, weekId: string | undefined, text: string, base: string | null): Promise<Memo> {
    return this.#serial(async () => {
      const { key, dir } = this.#dir(courseId);
      if (weekId !== undefined) await this.#weekLabel(courseId, weekId);
      if (text.length > MAX_MEMO) fail("INVALID_REQUEST", "메모가 너무 깁니다(20만 자까지).");
      const current = await this.#read(dir, weekId);
      if ((current?.updatedAt ?? null) !== base) fail("INVALID_REQUEST", "다른 곳에서 메모가 바뀌었습니다. 다시 불러온 뒤 고치세요.", true);
      const next: Stored = { ...current, text, updatedAt: this.#now() };
      await this.#write(key, dir, weekId, next);
      return this.#view(next);
    });
  }

  /** Uses a tidied copy an earlier version of the app made as the memo (keeping the old text for one undo), or undoes that. */
  apply(courseId: string, weekId: string | undefined, action: "use_cleaned" | "undo" | "discard_cleaned"): Promise<Memo> {
    return this.#serial(async () => {
      const { key, dir } = this.#dir(courseId);
      const current = await this.#read(dir, weekId) ?? fail("NOT_FOUND", "메모가 없습니다.");
      let next: Stored;
      if (action === "use_cleaned") {
        if (!current.cleaned) fail("NOT_FOUND", "정리본이 없습니다.");
        next = { text: current.cleaned.text, updatedAt: this.#now(), previous: current.text };
      } else if (action === "undo") {
        if (current.previous === undefined) fail("NOT_FOUND", "되돌릴 메모가 없습니다.");
        next = { text: current.previous, updatedAt: this.#now(), ...(current.cleaned ? { cleaned: current.cleaned } : {}) };
      } else {
        const { cleaned: _drop, ...rest } = current;
        next = rest;
      }
      await this.#write(key, dir, weekId, next);
      return this.#view(next);
    });
  }

  /** Every memo of a course, for the course's week folders in Drive. */
  async notes(courseId: string): Promise<WeekNote[]> {
    let dir: string;
    try { dir = this.#dir(courseId).dir; } catch { return []; }
    const manifest = await this.#o.manifest(courseId);
    const out: WeekNote[] = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const m = /^(.+)\.json$/.exec(name);
      if (!m) continue;
      const weekId = m[1] === NONE ? undefined : m[1];
      if (weekId !== undefined && !manifest?.weeks.some((w) => w.id === weekId)) continue;
      const memo = await this.#read(dir, weekId);
      if (memo?.text.trim()) out.push({ weekId, kind: "memo", key: `memo:${weekId ?? `none:${courseId}`}`, ...(memo.updatedAt ? { modifiedAt: memo.updatedAt } : {}), title: "내 메모", text: memo.text });
    }
    return out;
  }
}
