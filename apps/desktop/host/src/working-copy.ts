import { createHash, randomUUID } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, rmdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { CourseProjection, LocalEntry } from "./drive/projection.ts";

/**
 * `~/YOLO UNIV`: the same readable folders as in Drive, on this Mac, so that
 * Claude Code (and the student) opens a lecture PDF as a file. The app's own
 * stores stay the source; this copy can be deleted and is written again. A
 * file the student changed here is never overwritten or removed.
 * On APFS a copy is a clone, so it takes almost no extra space.
 */
interface Kept { path: string; courseId: string; fingerprint: string; size: number; mtimeMs: number }
interface State { version: 1; files: Record<string, Kept> }
export interface RootFile { name: string; text: string; fingerprint: string }

/** Where the student's version goes when the app has a newer file of that name. */
const EDITED = " (내가 고침)";
const missing = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

export class WorkingCopy {
  readonly root: string;
  readonly #stateFile: string;
  #work: Promise<unknown> = Promise.resolve();

  constructor(options: { root: string; stateFile: string }) { this.root = options.root; this.#stateFile = options.stateFile; }

  /** Brings the folders of these courses up to date. `certain`: everything of the course could be read, so what is gone is gone. */
  sync(courses: readonly CourseProjection[], certain: ReadonlySet<string>, rootFiles: readonly RootFile[] = []): Promise<void> {
    const work = this.#work.catch(() => undefined).then(() => this.#sync(courses, certain, rootFiles));
    this.#work = work;
    return work;
  }

  async #sync(courses: readonly CourseProjection[], certain: ReadonlySet<string>, rootFiles: readonly RootFile[]): Promise<void> {
    const state = await this.#load();
    await mkdir(this.root, { recursive: true });
    const jobs: { key: string; courseId: string; path: string; fingerprint: string; content: LocalEntry["content"] }[] = [
      ...rootFiles.map((f) => ({ key: `root:${f.name}`, courseId: "", path: f.name, fingerprint: f.fingerprint, content: () => ({ kind: "bytes" as const, data: Buffer.from(f.text), mimeType: "text/markdown" }) })),
      ...courses.flatMap((c) => c.entries.map((e) => ({ key: e.key, courseId: e.courseId, path: join(...e.folder, e.name), fingerprint: e.fingerprint, content: e.content }))),
    ];
    try {
      // Gone from the app first, so that their names are free.
      const wanted = new Set(jobs.map((j) => j.key));
      for (const [key, kept] of Object.entries(state.files)) {
        if (wanted.has(key) || !certain.has(kept.courseId)) continue;
        if (await this.#untouched(kept)) { await rm(join(this.root, kept.path), { force: true }); await this.#dropEmpty(dirname(kept.path)); }
        delete state.files[key];
      }
      const owner = new Map(Object.entries(state.files).map(([key, k]) => [k.path, key]));
      for (const job of jobs) {
        const kept = state.files[job.key], here = kept ? await this.#look(kept.path) : undefined;
        const same = kept && here && here.size === kept.size && here.mtimeMs === kept.mtimeMs;
        // Still the app's version, in its place; or the student's edit of it, which stays.
        if (kept && here && kept.path === job.path && kept.fingerprint === job.fingerprint) continue;
        if (kept && same && kept.path !== job.path) { await rm(join(this.root, kept.path), { force: true }); await this.#dropEmpty(dirname(kept.path)); }
        if (kept) { owner.delete(kept.path); delete state.files[job.key]; }
        const content = job.content(), temp = join(this.root, dirname(job.path), `.${randomUUID()}.tmp`);
        await mkdir(dirname(temp), { recursive: true });
        try {
          if (content.kind === "bytes") await writeFile(temp, content.data); else await copyFile(content.path, temp, constants.COPYFILE_FICLONE);
        } catch (error) { await rm(temp, { force: true }); if (content.kind === "file" && missing(error)) continue; throw error; }
        const other = owner.get(job.path);
        // Another of the app's files that is about to move or be renamed: written again when its turn comes.
        if (other && await this.#untouched(state.files[other]!)) { delete state.files[other]; owner.delete(job.path); }
        else if (!(kept && same && kept.path === job.path)) await this.#setAside(job.path, temp);
        await rename(temp, join(this.root, job.path));
        const now = await stat(join(this.root, job.path));
        state.files[job.key] = { path: job.path, courseId: job.courseId, fingerprint: job.fingerprint, size: now.size, mtimeMs: now.mtimeMs };
        owner.set(job.path, job.key);
      }
    } finally { await this.#save(state); }
  }

  /** A real file inside the folder, however it was named; undefined for anything else. */
  async locate(path: string): Promise<{ path: string; relative: string } | undefined> {
    try {
      const root = await realpath(this.root), found = await realpath(isAbsolute(path) ? path : resolve(this.root, path));
      const inside = relative(root, found);
      if (!inside || inside === ".." || inside.startsWith(`..${sep}`) || isAbsolute(inside) || !(await stat(found)).isFile()) return undefined;
      return { path: join(this.root, inside), relative: inside };
    } catch { return undefined; }
  }

  /** Which of the app's files lies at this path, and whether it was changed here since the app wrote it. */
  async owner(path: string): Promise<{ key: string; courseId: string; fingerprint: string; changed: boolean } | undefined> {
    const found = await this.locate(path);
    if (!found) return undefined;
    await this.#work.catch(() => undefined);
    const hit = Object.entries((await this.#load()).files).find(([, k]) => k.path.normalize("NFC") === found.relative.normalize("NFC"));
    return hit && hit[1].courseId ? { key: hit[0], courseId: hit[1].courseId, fingerprint: hit[1].fingerprint, changed: !(await this.#untouched(hit[1])) } : undefined;
  }

  /** The student's change of this file is safe in the app: the file here goes, and the next sync writes the app's version. */
  release(key: string): Promise<void> {
    const work = this.#work.catch(() => undefined).then(async () => {
      const state = await this.#load(), kept = state.files[key];
      if (!kept) return;
      await rm(join(this.root, kept.path), { force: true });
      delete state.files[key];
      await this.#save(state);
    });
    this.#work = work;
    return work;
  }

  async #load(): Promise<State> {
    try { const s = JSON.parse(await readFile(this.#stateFile, "utf8")) as State; if (s.version === 1 && s.files) return s; } catch { /* first time */ }
    return { version: 1, files: {} };
  }
  async #save(state: State) {
    await mkdir(dirname(this.#stateFile), { recursive: true });
    const temp = `${this.#stateFile}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(state), { mode: 0o600 });
    await rename(temp, this.#stateFile);
  }
  async #look(path: string) { try { return await lstat(join(this.root, path)); } catch (e) { if (missing(e)) return undefined; throw e; } }
  async #untouched(kept: Kept) { const now = await this.#look(kept.path); return !!now && now.size === kept.size && now.mtimeMs === kept.mtimeMs; }

  /** A file the app did not write (or the student changed) is in the way: kept under another name, unless it is the same. */
  async #setAside(path: string, incoming: string) {
    const there = await this.#look(path);
    if (!there) return;
    if (there.isFile() && there.size === (await stat(incoming)).size && await hash(join(this.root, path)) === await hash(incoming)) return;
    const ext = extname(path), base = path.slice(0, path.length - ext.length);
    for (let n = 1; ; n += 1) {
      const name = `${base}${EDITED}${n > 1 ? ` ${n}` : ""}${ext}`;
      if (!await this.#look(name)) return rename(join(this.root, path), join(this.root, name));
    }
  }
  async #dropEmpty(folder: string) {
    for (let dir = folder; dir !== "." && dir !== ""; dir = dirname(dir)) {
      const left = await readdir(join(this.root, dir)).catch(() => ["?"]);
      if (left.some((n) => n !== ".DS_Store")) return;
      await rm(join(this.root, dir, ".DS_Store"), { force: true });
      await rmdir(join(this.root, dir)).catch(() => undefined);
    }
  }
}

async function hash(path: string) { const h = createHash("sha256"); for await (const chunk of createReadStream(path)) h.update(chunk as Buffer); return h.digest("hex"); }
