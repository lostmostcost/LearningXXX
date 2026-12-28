import { createHash, randomUUID } from "node:crypto";
import { accessSync, constants } from "node:fs";
import { lstat, mkdir, readdir, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { LocalMcp } from "./local-server.ts";

/**
 * The one button that joins the app and the student's Claude Code: it puts the
 * plugin (plugin.ts) into Claude Code's own folder and opens the app's socket.
 * Disconnecting closes the socket first, then takes the plugin out again.
 */
const MARKER = ".yolo-univ.json";
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const missing = (error: unknown) => (error as NodeJS.ErrnoException).code === "ENOENT";

export class ConnectProblem extends Error {}

/** `<Claude Code's folder>/skills/yolo-univ`. Only files the app wrote are ever replaced or removed. */
export class PluginFolder {
  readonly dir: string;
  constructor(dir: string) { this.dir = dir; }

  /** other: something that is not the app's is already there. */
  async state(): Promise<"none" | "ours" | "other"> {
    try {
      if (!(await lstat(this.dir)).isDirectory()) return "other";
      const names = (await readdir(this.dir)).filter((n) => n !== ".DS_Store");
      return names.includes(MARKER) ? "ours" : names.length ? "other" : "none";
    } catch (error) { if (missing(error)) return "none"; throw error; }
  }

  async write(files: ReadonlyMap<string, string>): Promise<void> {
    if (await this.state() === "other") throw new ConnectProblem(`Claude Code 폴더에 이름이 같은 다른 항목이 있어 연결하지 않았습니다. ${this.dir} 을(를) 다른 곳으로 옮긴 뒤 다시 눌러 주세요.`);
    const written = await this.#written();
    await mkdir(this.dir, { recursive: true });
    // Recorded before and after: a write cut short still leaves only files known to be the app's.
    const next = Object.fromEntries([...files].map(([path, text]) => [path, sha(text)]));
    await this.#replace(MARKER, json({ note: "YOLO UNIV 앱이 만든 폴더입니다. 앱의 설정에서 연결을 해제하면 지워집니다.", files: { ...next, ...written } }));
    for (const path of Object.keys(written)) if (!files.has(path)) await this.#take(path, written[path]!);
    for (const [path, text] of files) {
      const now = await this.#hash(path);
      if (now === next[path]) continue;
      if (now !== undefined && now !== written[path]) await this.#setAside(path);
      await this.#replace(path, text);
    }
    await this.#replace(MARKER, json({ note: "YOLO UNIV 앱이 만든 폴더입니다. 앱의 설정에서 연결을 해제하면 지워집니다.", files: next }));
  }

  async remove(): Promise<void> {
    if (await this.state() !== "ours") return;
    const written = await this.#written();
    for (const [path, hash] of Object.entries(written)) await this.#take(path, hash);
    await unlink(join(this.dir, MARKER));
    await rmdir(this.dir).catch(() => undefined);
  }

  /** Path → hash of what the app wrote. */
  async #written(): Promise<Record<string, string>> {
    try {
      const { files } = JSON.parse(await readFile(join(this.dir, MARKER), "utf8")) as { files?: Record<string, unknown> };
      return Object.fromEntries(Object.entries(files ?? {}).filter((e): e is [string, string] => typeof e[1] === "string" && !e[0].startsWith("/") && !e[0].split("/").includes("..")));
    } catch { return {}; }
  }
  async #hash(path: string): Promise<string | undefined> {
    try { return sha(await readFile(join(this.dir, path))); } catch (error) { if (missing(error)) return undefined; throw error; }
  }
  async #replace(path: string, text: string) {
    const file = join(this.dir, path), temp = `${file}.${randomUUID()}.tmp`;
    await mkdir(dirname(file), { recursive: true });
    await writeFile(temp, text, { mode: 0o600 }); await rename(temp, file);
  }
  /** A file the student changed stays beside it under another name, where Claude Code does not read it. */
  async #setAside(path: string) {
    const file = join(this.dir, path);
    for (let n = 1; ; n += 1) {
      const kept = `${file}.내가-고친-것${n === 1 ? "" : `-${n}`}`;
      if (await lstat(kept).then(() => true, () => false)) continue;
      await rename(file, kept); return;
    }
  }
  async #take(path: string, hash: string) {
    const now = await this.#hash(path);
    if (now === undefined) return;
    if (now === hash) await unlink(join(this.dir, path)); else await this.#setAside(path);
    for (let folder = dirname(path); folder !== "."; folder = dirname(folder)) if (!await rmdir(join(this.dir, folder)).then(() => true, () => false)) break;
  }
}
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;

/**
 * An app still inside the opened DMG, or one macOS runs from a hidden copy
 * because it was never moved, has an address that is gone after a restart.
 */
export function notInstalled(execPath: string, readOnly = isReadOnly): string | undefined {
  const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1];
  return bundle && (bundle.includes("/AppTranslocation/") || readOnly(dirname(bundle)))
    ? "앱이 아직 설치되지 않았습니다. YOLO UNIV를 응용 프로그램 폴더로 옮기고, 거기서 다시 연 뒤 연결해 주세요." : undefined;
}
function isReadOnly(dir: string): boolean {
  try { accessSync(dir, constants.W_OK); return false; } catch (error) { return (error as NodeJS.ErrnoException).code === "EROFS"; }
}

export interface ConnectionOptions {
  mcp: Pick<LocalMcp, "status" | "setEnabled" | "resume">;
  folder: PluginFolder;
  files: () => Promise<ReadonlyMap<string, string>>;
  /** Why this app cannot be connected now, in words for the student. */
  blocked?: () => string | undefined;
}

export class ClaudeConnection {
  readonly #o: ConnectionOptions;
  #problem: string | undefined;
  #last: Promise<unknown> = Promise.resolve();
  constructor(options: ConnectionOptions) { this.#o = options; }

  async status() {
    const mcp = this.#o.mcp.status(), problem = this.#problem ?? mcp.problem;
    return { ...mcp, installed: await this.#o.folder.state().catch(() => "other") === "ours", folder: this.#o.folder.dir, ...(problem ? { problem } : {}) };
  }

  connect = () => this.#one(async () => {
    const blocked = this.#o.blocked?.();
    if (blocked) throw new ConnectProblem(blocked);
    await this.#o.folder.write(await this.#o.files());
    await this.#o.mcp.setEnabled(true);
  }, "Claude Code 폴더에 연결 파일을 쓰지 못했습니다. 디스크 공간과 폴더 권한을 확인한 뒤 다시 눌러 주세요.");

  disconnect = () => this.#one(async () => {
    await this.#o.mcp.setEnabled(false);
    await this.#o.folder.remove();
  }, `연결은 끊었습니다. 다만 연결 파일을 지우지 못했습니다. 이 폴더를 직접 지워도 됩니다: `, true);

  /** At app start. An app that was updated or moved writes its new address; a folder the student deleted stays deleted. */
  resume = () => this.#one(async () => {
    await this.#o.mcp.resume();
    if (this.#o.mcp.status().enabled && !this.#o.blocked?.() && await this.#o.folder.state() === "ours") await this.#o.folder.write(await this.#o.files());
  }, "Claude Code 연결 파일을 새로 고치지 못했습니다. 설정에서 연결을 해제했다가 다시 연결해 주세요.");

  #one(work: () => Promise<void>, otherwise: string, withFolder = false): Promise<void> {
    const run = this.#last.then(async () => {
      this.#problem = undefined;
      try { await work(); } catch (error) { this.#problem = error instanceof ConnectProblem ? error.message : `${otherwise}${withFolder ? this.#o.folder.dir : ""}`; }
    });
    this.#last = run;
    return run;
  }
}
