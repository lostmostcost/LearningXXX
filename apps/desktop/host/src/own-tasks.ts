import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { z } from "zod";
import { AccountKey, AppError, OwnTask, type IpcRequest } from "@learningxxx/contracts";

/**
 * 나의 할 일: what the student wrote down themself, and the LMS items they took
 * off the to-do list. One file per school account, kept in Drive with the
 * app's other records, so the app, Claude Code and a new Mac see the same list.
 */

function fail(code: "AUTH_REQUIRED" | "NOT_FOUND" | "INVALID_REQUEST" | "CHECKSUM_MISMATCH", message: string): never {
  throw Object.assign(new Error(message), { appError: AppError.parse({ code, message, retryable: false }) });
}

const MAX_TASKS = 500;
const Stored = z.object({ tasks: z.array(OwnTask), hidden: z.array(z.string()).optional() });
type Stored = z.infer<typeof Stored>;

export interface OwnTasksOptions {
  root: string;
  accountKey: () => string | undefined;
  /** The list changed: open windows read it again. */
  onChange?: () => void;
  now?: () => Date;
}

export class OwnTasks {
  readonly #o: OwnTasksOptions;
  #writes: Promise<unknown> = Promise.resolve();
  constructor(options: OwnTasksOptions) { this.#o = options; }

  #file(account = this.#o.accountKey()): string {
    if (!account) fail("AUTH_REQUIRED", "학교 자료를 먼저 수집해 계정을 확인하세요.");
    return join(this.#o.root, `${AccountKey.parse(account)}.json`);
  }

  async #read(file: string): Promise<Stored> {
    let text: string;
    try { text = await readFile(file, "utf8"); } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return { tasks: [] };
      throw error;
    }
    // Never written over: a list that cannot be read is put back from Drive, not replaced by an empty one.
    try { return Stored.parse(JSON.parse(text)); } catch { return fail("CHECKSUM_MISMATCH", "나의 할 일 기록을 읽지 못했습니다. 구글 드라이브를 연결했다면 앱을 다시 열 때 되살립니다."); }
  }

  #change(file: string, work: (now: Stored) => Stored): Promise<Stored> {
    const next = this.#writes.catch(() => undefined).then(async () => {
      const before = await this.#read(file), after = work(before);
      if (JSON.stringify(after) === JSON.stringify(before)) return before;
      await mkdir(dirname(file), { recursive: true });
      const temp = `${file}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(after), { mode: 0o600 });
      await rename(temp, file);
      this.#o.onChange?.();
      return after;
    });
    this.#writes = next;
    return next;
  }

  /** `hidden` is null until the app has handed over the list it kept before. */
  async list(): Promise<{ tasks: OwnTask[]; hidden: string[] | null }> {
    const { tasks, hidden } = await this.#read(this.#file());
    return { tasks, hidden: hidden ?? null };
  }

  async save(input: IpcRequest<"tasks.save">): Promise<{ tasks: OwnTask[] }> {
    const at = (this.#o.now?.() ?? new Date()).toISOString();
    return this.#change(this.#file(), (now) => {
      if (input.id === undefined) {
        if (!input.text) fail("INVALID_REQUEST", "할 일의 내용을 적어 주세요.");
        if (now.tasks.length >= MAX_TASKS) fail("INVALID_REQUEST", `할 일은 ${MAX_TASKS}개까지 둘 수 있습니다. 끝난 일을 지워 주세요.`);
        return { ...now, tasks: [...now.tasks, { id: randomUUID(), text: input.text, done: input.done ?? false, dueAt: input.dueAt ?? null, updatedAt: at }] };
      }
      if (!now.tasks.some((t) => t.id === input.id)) fail("NOT_FOUND", "그 할 일이 없습니다.");
      const change = Object.fromEntries(Object.entries({ text: input.text, done: input.done, dueAt: input.dueAt }).filter(([, v]) => v !== undefined));
      return { ...now, tasks: now.tasks.map((t) => t.id === input.id ? { ...t, ...change, updatedAt: at } : t) };
    });
  }

  remove(id: string): Promise<{ tasks: OwnTask[] }> {
    return this.#change(this.#file(), (now) => ({ ...now, tasks: now.tasks.filter((t) => t.id !== id) }));
  }

  /** The list the app kept in its window before (once; the same item is never added twice). */
  import(items: IpcRequest<"tasks.import">["tasks"]): Promise<{ tasks: OwnTask[] }> {
    const at = (this.#o.now?.() ?? new Date()).toISOString();
    return this.#change(this.#file(), (now) => ({ ...now, tasks: [...now.tasks, ...items.filter((i) => !now.tasks.some((t) => t.id === i.id)).map((i) => ({ ...i, dueAt: null, updatedAt: at }))].slice(0, MAX_TASKS) }));
  }

  /** The LMS items taken off the to-do list, for one school account. */
  async setHidden(accountKey: string, keys: readonly string[]): Promise<void> {
    await this.#change(this.#file(accountKey), (now) => ({ ...now, hidden: [...new Set(keys)] }));
  }
}
