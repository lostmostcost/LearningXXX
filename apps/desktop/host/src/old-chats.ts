import { chmod, lstat, readdir, readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { Id, type ChatOutput, type OldChat, type OldChatMessage } from "@learningxxx/contracts";
import { z } from "zod";
import { ChatOutputs } from "./chat-outputs.ts";

/**
 * Conversations held in the app before the student's own Claude Code took over:
 * their text and the files they made, read only. Nothing here starts, resumes
 * or changes a conversation, and the records on disk are left as they are.
 */

/** Only what is read from `app-state.json`; every other field of an old record is ignored. */
const StoredSession = z.object({
  appSessionId: z.string().uuid(), engine: z.literal("chat"), courseId: Id.optional(),
  title: z.string().min(1).max(200), lastUsedAt: z.string(),
});
const StoredMessage = z.object({
  id: z.string(), role: z.enum(["user", "assistant", "system"]), text: z.string(),
  tools: z.array(z.object({ name: z.string(), input: z.string() })).catch([]),
});
type StoredMessage = z.infer<typeof StoredMessage>;

const readable = <T>(schema: z.ZodType<T>, values: unknown): T[] =>
  Array.isArray(values) ? values.flatMap((value) => { const parsed = schema.safeParse(value); return parsed.success ? [parsed.data] : []; }) : [];
const json = async (path: string): Promise<Record<string, unknown> | undefined> => {
  try { return JSON.parse(await readFile(path, "utf8")) as Record<string, unknown>; } catch { return undefined; }
};

export interface OldChatsOptions {
  dataRoot: string;
  courseTitle: (courseId: string) => Promise<string | undefined>;
  openPath: (path: string) => Promise<string>;
  reveal: (path: string) => void;
}

export class OldChats {
  readonly #o: OldChatsOptions;
  readonly #outputs: ChatOutputs;
  constructor(options: OldChatsOptions) {
    this.#o = options;
    this.#outputs = new ChatOutputs({ workspace: (id) => this.#workspace(id), openPath: options.openPath, reveal: options.reveal });
  }

  /** Newest first. A conversation in which nothing was said or made is left out. */
  async list(): Promise<{ chats: OldChat[] }> {
    const chats: OldChat[] = [];
    for (const session of await this.#sessions()) {
      const { messages } = await this.#workspace(session.appSessionId);
      if (!messages.some((m) => m.text) && !(await this.#outputs.list(session.appSessionId)).files.length) continue;
      const courseTitle = session.courseId ? await this.#o.courseTitle(session.courseId) : undefined;
      chats.push({ id: session.appSessionId, title: session.title, lastUsedAt: session.lastUsedAt, ...(courseTitle ? { courseTitle } : {}) });
    }
    return { chats: chats.toSorted((a, b) => b.lastUsedAt.localeCompare(a.lastUsedAt)) };
  }

  async read(id: string): Promise<{ messages: OldChatMessage[]; files: ChatOutput[]; folder: string }> {
    const { messages } = await this.#workspace(id);
    return { messages: messages.filter((m) => m.text && m.role !== "system").map(({ role, text }) => ({ role: role === "user" ? "user" : "assistant", text })), ...await this.#outputs.list(id) };
  }

  readFile(id: string, fileId: string) { return this.#outputs.read(id, fileId); }
  showFile(id: string, fileId: string, how: "open" | "reveal") { return this.#outputs.show(id, fileId, how); }

  async #sessions() { return readable(StoredSession, (await json(join(this.#o.dataRoot, "app-state.json")))?.sessions); }

  /** The conversation's own folder. The id has to be one of the listed conversations, never a path. */
  async #workspace(id: string): Promise<{ cwd: string; messages: StoredMessage[] }> {
    if (!(await this.#sessions()).some((s) => s.appSessionId === id))
      throw Object.assign(new Error("대화를 찾을 수 없습니다."), { appError: { code: "NOT_FOUND", message: "대화를 찾을 수 없습니다.", retryable: false } });
    const cwd = join(this.#o.dataRoot, "native-sessions", id);
    return { cwd, messages: readable(StoredMessage, (await json(join(cwd, ".chat-ui.json")))?.messages) };
  }
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Each course conversation had its own read-only copy of the course's material
 * (`course-workspaces/<conversation>/`). Nothing reads them now and they can
 * take gigabytes, so the student can delete them; the material itself, the
 * conversations and the files they made are kept elsewhere.
 */
export class ChatMaterialCopies {
  readonly #root: string;
  constructor(root: string) { this.#root = root; }

  /** Only folders this app named; a link or anything else put there is left alone. */
  async #folders(): Promise<string[]> {
    if (!(await lstat(this.#root).catch(() => undefined))?.isDirectory()) return [];
    return (await readdir(this.#root, { withFileTypes: true })).filter((e) => e.isDirectory() && UUID.test(e.name)).map((e) => join(this.#root, e.name));
  }

  async #walk(folder: string, visit: (path: string, directory: boolean, bytes: number) => Promise<void> | void): Promise<void> {
    await visit(folder, true, 0);
    for (const entry of await readdir(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) await this.#walk(path, visit);
      else if (entry.isFile()) await visit(path, false, (await lstat(path)).size);
    }
  }

  async size(): Promise<{ bytes: number }> {
    let bytes = 0;
    for (const folder of await this.#folders()) await this.#walk(folder, (_path, _directory, size) => { bytes += size; });
    return { bytes };
  }

  async remove(): Promise<{ freedBytes: number }> {
    let freedBytes = 0;
    for (const folder of await this.#folders()) {
      let size = 0;
      // The copies were made read-only; a folder has to be writable before what is in it can go.
      await this.#walk(folder, async (path, directory, bytes) => { size += bytes; if (directory) await chmod(path, 0o700); });
      await rm(folder, { recursive: true });
      freedBytes += size;
    }
    return { freedBytes };
  }
}
