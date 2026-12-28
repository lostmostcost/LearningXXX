import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { mkdir, readFile, readdir, rm } from "node:fs/promises";
import { dirname, join } from "node:path";
import { pipeline } from "node:stream/promises";
import { DriveError, type DriveClient, type RemoteFile } from "./drive-api.ts";

/**
 * The app's own records in Drive (`YOLO UNIV/앱 데이터/`), so a wiped or new
 * Mac gets everything back from the student's Drive.
 *
 * The files people read are in the course folders; these are the JSON records
 * behind them, copied one to one. Each record is named here: nothing else is
 * ever uploaded, and never a password, cookie, token, chat or engine file.
 *
 * - `pull` runs before a sync reads the app: a record this Mac lost is put
 *   back, one that changed on both sides is merged, and originals (PDFs, the
 *   student's files) that are missing are downloaded and checked by hash.
 * - `push` runs after it: records that changed here are uploaded.
 *
 * Recordings and transcription lists are held in memory by running services,
 * so those are set aside and put in place at the next start (`prepareRecords`).
 */

export const DATA_FOLDER = "앱 데이터";
export const dataTag = (tag: string) => `${tag}-data`;

const U = "[0-9a-f]{8}-[0-9a-f-]{27}", H = "[0-9a-f]{64}";
type Json = Record<string, unknown>;
type Row = Json;
interface Rule {
  /** The record's path below the data root, with "@" for the school account. */
  path: RegExp;
  /** Read by a running service only once: written at the next start. */
  atStart?: boolean;
  /** Both sides hold something of their own: neither is dropped. */
  merge?: (local: Json, remote: Json) => Json;
  /** Text a person or an AI wrote: the earlier version is kept as a file when both changed. */
  text?: { field: string; time: string };
}

const rows = (value: unknown): Row[] => Array.isArray(value) ? value.filter((x): x is Row => !!x && typeof x === "object") : [];
/** Local rows, then the remote ones it does not have. */
const union = (local: unknown, remote: unknown, id: (row: Row) => unknown): Row[] => {
  const mine = rows(local), have = new Set(mine.map(id));
  return [...mine, ...rows(remote).filter((r) => !have.has(id(r)))];
};
const field = (name: string) => (row: Row) => row[name];
const either = (...names: string[]) => (l: Json, r: Json): Json => ({ ...r, ...l, ...Object.fromEntries(names.map((n) => { const [key, id] = n.split(":") as [string, string]; return [key, union(l[key], r[key], field(id))]; })) });

/** Assignment files: the same file made on both sides keeps Drive's id (its Drive copy is tagged with it) and the later content. */
function mergeAssignments(l: Json, r: Json): Json {
  const files = rows(r.files).map((x) => ({ ...x }));
  for (const mine of rows(l.files)) {
    const same = files.findIndex((x) => x.id === mine.id || (!!mine.sourceKey && x.sourceKey === mine.sourceKey) || (!!mine.lmsAttachmentId && x.lmsAttachmentId === mine.lmsAttachmentId && x.folderId === mine.folderId));
    if (same < 0) files.push(mine);
    else if (String(mine.updatedAt) > String(files[same]!.updatedAt)) files[same] = { ...mine, id: files[same]!.id };
  }
  return { ...r, ...l, folders: union(l.folders, r.folders, field("id")), files };
}

const RULES: Rule[] = [
  { path: new RegExp(`^library/courses/${U}/current\\.json$`) },
  { path: new RegExp(`^memos/@/${U}/(${U}|none)\\.json$`), text: { field: "text", time: "updatedAt" } },
  { path: new RegExp(`^study-notes/@/${U}/[0-9a-z.-]{1,80}\\.json$`), text: { field: "markdown", time: "generatedAt" } },
  { path: new RegExp(`^course-knowledge/@/${U}/(course\\.md|meta\\.json)$`) },
  { path: new RegExp(`^external-materials/@/${U}\\.json$`), merge: either("items:resourceId") },
  { path: new RegExp(`^assignment-files/@/${U}\\.json$`), merge: mergeAssignments },
  { path: /^timetable\/@\.json$/, merge: (l, r) => ({ ...r, ...l, courses: { ...(r.courses as Json | undefined), ...(l.courses as Json | undefined) } }) },
  { path: /^own-tasks\/@\.json$/, merge: (l, r) => ({ ...r, ...l, tasks: union(l.tasks, r.tasks, field("id")), ...(l.hidden || r.hidden ? { hidden: [...new Set([l.hidden, r.hidden].flatMap((x) => Array.isArray(x) ? x : []))] } : {}) }) },
  { path: new RegExp(`^syllabus/@/${U}/syllabus\\.json$`) },
  { path: new RegExp(`^learning-status/@/${U}\\.json$`) },
  { path: /^media\/recordings\.json$/, atStart: true, merge: either("recordings:id", "assets:id") },
  { path: /^media\/accounts\/@\/catalog\.json$/, atStart: true, merge: either("assets:id", "downloads:id", "imports:sha256", "corrections:transcriptId", "mentions:id", "removed:assetId") },
  { path: new RegExp(`^media/accounts/@/corrections/${U}\\.json$`) },
  { path: new RegExp(`^media/accounts/@/imports/${H}/(transcript\\.json|(readable|corrections|transcript_md|live|srt|readable_app)\\.txt)$`) },
  { path: /^media\/accounts\/@\/transcription\/jobs\.json$/, atStart: true, merge: (l, r) => ({ ...r, ...l, entries: union(l.entries, r.entries, (e) => (e.job as Json | undefined)?.id) }) },
  { path: new RegExp(`^media/accounts/@/transcription/transcripts/${U}\\.json$`) },
];
const ruleOf = (path: string) => RULES.find((r) => r.path.test(path));
/** Where records are; only these folders are walked. */
const ROOTS = ["library/courses", "memos/@", "study-notes/@", "course-knowledge/@", "external-materials/@", "assignment-files/@", "timetable", "own-tasks", "syllabus/@", "learning-status/@", "media/accounts/@/corrections", "media/accounts/@/imports", "media/accounts/@/transcription"];
const FILES = ["media/recordings.json", "media/accounts/@/catalog.json"];

/** Kept over a wipe: the names given to semesters, and the files the student deleted in Drive (not uploaded again). */
export interface SyncRecord { terms: Record<string, string>; tombstones: string[] }
const SYNC_RECORD = "sync.json";

const MAX_RECORD = 50 * 1024 ** 2;
const md5 = (data: Uint8Array) => createHash("md5").update(data).digest("hex");
const nameOf = (path: string) => path.replaceAll("/", "~");
const pathOf = (name: string) => name.replaceAll("~", "/");
const parseJson = (data: Buffer): Json | undefined => { try { const v: unknown = JSON.parse(data.toString("utf8")); return v && typeof v === "object" && !Array.isArray(v) ? v as Json : undefined; } catch { return undefined; } };
/** A record that can be used: JSON that parses, or text with something in it. */
const intact = (path: string, data: Buffer) => path.endsWith(".json") ? parseJson(data) !== undefined : data.length > 0;

const STORED = [new RegExp(`^originals/[0-9a-f]{2}/${H}(\\.[a-z0-9]{1,8})?$`), new RegExp(`^media/originals/${H}\\.[a-z0-9]{1,8}$`), new RegExp(`^video-originals/[0-9a-f]{2}/${H}\\.mp4$`)];
/** A record from Drive may have been changed by anyone who can open that Drive: it must not point outside the app's own files. */
function safeRecord(path: string, data: Buffer, account: string): boolean {
  if (!intact(path, data)) return false;
  if (!path.endsWith(".json")) return true;
  const json = parseJson(data)!;
  if (path.startsWith("library/") && (json.course as Json | undefined)?.accountKey !== account) return false;
  const ok = (v: unknown): boolean => Array.isArray(v) ? v.every(ok) : v && typeof v === "object"
    ? Object.entries(v).every(([k, x]) => k === "storageKey" ? typeof x === "string" && STORED.some((r) => r.test(x)) : ok(x)) : true;
  return ok(json);
}

interface Known { id: string; md5: string }
interface Saved { version: 1; email: string; files: Record<string, Known>; missing: string[] }
/** Set aside for the next start: `base` is the record it was made from. */
interface Pending { path: string; base?: string | undefined; data: string }

const writeAtomic = (file: string, data: string | Uint8Array) => {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, file);
};
const accountHash = (account: string) => createHash("sha256").update(account).digest("hex").slice(0, 24);
const syncRoot = (dataRoot: string) => join(dataRoot, "drive-sync");
const savedFile = (dataRoot: string, hash: string) => join(syncRoot(dataRoot), `records-${hash}.json`);
const pendingFile = (dataRoot: string, hash: string) => join(syncRoot(dataRoot), `pending-${hash}.json`);
const readJsonFile = <T,>(file: string): T | undefined => { try { return JSON.parse(readFileSync(file, "utf8")) as T; } catch { return undefined; } };

/**
 * Run at start, before any service reads its records: puts the ones set aside
 * in place, and notes which records are gone since the last sync. Without the
 * note, a service would make an empty record again and the loss would look
 * like the student's own change.
 */
export function prepareRecords(dataRoot: string): void {
  let names: string[];
  try { names = readdirSync(syncRoot(dataRoot)); } catch { return; }
  for (const name of names) {
    const hash = /^(?:records|pending)-([0-9a-f]{24})\.json$/.exec(name)?.[1];
    if (!hash) continue;
    if (name.startsWith("pending-")) {
      const pending = readJsonFile<{ account: string; items: Pending[] }>(join(syncRoot(dataRoot), name));
      for (const item of pending?.items ?? []) {
        const rule = ruleOf(item.path);
        if (!rule?.atStart || !pending) continue;
        const file = join(dataRoot, item.path.replace("@", pending.account));
        const local = existsSync(file) ? readFileSync(file) : undefined;
        const mine = local && parseJson(local), theirs = parseJson(Buffer.from(item.data, "utf8"));
        if (!theirs) continue;
        if (local && !mine) renameSync(file, `${file}.corrupt-${Date.now()}`);
        // Changed here since it was set aside: both are kept.
        writeAtomic(file, mine && md5(local) !== item.base ? JSON.stringify(rule.merge!(mine, theirs)) : item.data);
      }
      rmSync(join(syncRoot(dataRoot), name), { force: true });
    }
  }
  for (const name of names.filter((n) => n.startsWith("records-") && n.endsWith(".json"))) {
    const file = join(syncRoot(dataRoot), name), saved = readJsonFile<Saved & { account: string }>(file);
    if (!saved?.account) continue;
    const missing = new Set(saved.missing);
    for (const path of Object.keys(saved.files)) {
      const at = join(dataRoot, path.replace("@", saved.account));
      let data: Buffer | undefined;
      try { data = readFileSync(at); } catch { missing.add(path); continue; }
      if (!intact(path, data)) { renameSync(at, `${at}.corrupt-${Date.now()}`); missing.add(path); }
    }
    if (missing.size !== saved.missing.length) writeAtomic(file, JSON.stringify({ ...saved, missing: [...missing] }));
  }
}

export interface AppRecordsOptions {
  dataRoot: string;
  account: string;
  email: string;
  tag: string;
  drive: DriveClient;
  /** Keeps an earlier version of a written text as the student's own file. */
  keepCopy: (input: { courseId: string; weekId?: string | undefined; name: string; title: string; text: string }) => Promise<void>;
  notice: (message: string) => void;
  progress?: (p: { done: number; total?: number; current?: string }) => void;
  signal?: AbortSignal;
}

export class AppRecords {
  readonly #o: AppRecordsOptions;
  readonly #saved: Saved;
  readonly #hash: string;
  #remote = new Map<string, RemoteFile>();
  #syncFile: RemoteFile | undefined;
  /** Lists written by `pull`: what each must still be when `push` reads it. */
  readonly #written = new Map<string, string>();

  constructor(options: AppRecordsOptions) {
    this.#o = options;
    this.#hash = accountHash(options.account);
    const saved = readJsonFile<Saved>(savedFile(options.dataRoot, this.#hash));
    this.#saved = saved?.version === 1 && saved.email === options.email ? saved : { version: 1, email: options.email, files: {}, missing: [] };
  }

  #save() { writeAtomic(savedFile(this.#o.dataRoot, this.#hash), JSON.stringify({ ...this.#saved, account: this.#o.account })); }
  #file(path: string) { return join(this.#o.dataRoot, path.replace("@", this.#o.account)); }

  #waiting(): Pending[] { return readJsonFile<{ items: Pending[] }>(pendingFile(this.#o.dataRoot, this.#hash))?.items ?? []; }

  /** Something waits for the next start; until then the app does not list everything it has. */
  get pending(): boolean { return existsSync(pendingFile(this.#o.dataRoot, this.#hash)); }

  /** A record as it is uploaded. The recordings list is one file for every school account on this Mac: only this account's part. */
  async #local(path: string): Promise<Buffer | undefined> {
    let data: Buffer;
    try { data = await readFile(this.#file(path)); } catch { return undefined; }
    if (!intact(path, data)) return undefined;
    if (path.startsWith("library/") && (parseJson(data)?.course as Json | undefined)?.accountKey !== this.#o.account) return undefined;
    if (path !== "media/recordings.json") return data;
    return await this.#recordings(data, false) ?? data;
  }

  /** The recordings list's rows of this school account, or of the others; undefined when there are no others. */
  async #recordings(data: Buffer, theirs: boolean): Promise<Buffer | undefined> {
    const others = await this.#otherCourses(), json = parseJson(data)!, keep = (x: Row) => others.has(String(x.courseId)) === theirs;
    if (![...rows(json.recordings), ...rows(json.assets)].some((x) => others.has(String(x.courseId)))) return undefined;
    return Buffer.from(JSON.stringify({ ...json, recordings: rows(json.recordings).filter(keep), assets: rows(json.assets).filter(keep) }));
  }

  /** What goes into the file itself: for the recordings list, the other school accounts' rows stay in it. */
  async #whole(path: string, rule: Rule, next: Buffer, raw: Buffer | undefined): Promise<Buffer> {
    const others = path === "media/recordings.json" && raw && intact(path, raw) ? await this.#recordings(raw, true) : undefined;
    return others ? Buffer.from(JSON.stringify(rule.merge!(parseJson(others)!, parseJson(next)!))) : next;
  }

  async #otherCourses(): Promise<Set<string>> {
    const out = new Set<string>(), root = join(this.#o.dataRoot, "library", "courses");
    for (const id of await readdir(root).catch(() => [] as string[])) {
      const key = (readJsonFile<Json>(join(root, id, "current.json"))?.course as Json | undefined)?.accountKey;
      if (key && key !== this.#o.account) out.add(id);
    }
    return out;
  }

  /** Every record of this account on this Mac. */
  async #list(): Promise<string[]> {
    const out = FILES.filter((p) => existsSync(this.#file(p)));
    for (const root of ROOTS) {
      const names = await readdir(this.#file(root), { recursive: true }).catch(() => [] as string[]);
      for (const name of names) {
        const path = name === `${this.#o.account}.json` ? `${root}/@.json` : `${root}/${name}`;
        if (ruleOf(path)) out.push(path);
      }
    }
    return out;
  }

  async #fetch(file: RemoteFile): Promise<Buffer> {
    const temp = join(syncRoot(this.#o.dataRoot), "tmp", `${randomUUID()}.record`);
    await mkdir(dirname(temp), { recursive: true, mode: 0o700 });
    try { await this.#o.drive.download(file.id, temp); return await readFile(temp); } finally { await rm(temp, { force: true }); }
  }

  /** What the student decided about the Drive folder, for a sync that starts over. Read after `pull`. */
  async syncRecord(): Promise<SyncRecord | undefined> {
    if (!this.#syncFile || (this.#syncFile.size ?? 0) > MAX_RECORD) return undefined;
    const json = parseJson(await this.#fetch(this.#syncFile));
    const terms = json?.terms, tombstones = json?.tombstones;
    if (!terms || typeof terms !== "object" || !Array.isArray(tombstones)) return undefined;
    return { terms: Object.fromEntries(Object.entries(terms).filter((e): e is [string, string] => typeof e[1] === "string" && e[1].length > 0 && e[1].length < 60)), tombstones: tombstones.filter((t): t is string => typeof t === "string") };
  }

  /** Before the app is read for a sync. */
  async pull(): Promise<void> {
    this.#remote.clear(); this.#syncFile = undefined;
    let token: string | undefined;
    do {
      const page = await this.#o.drive.tagged(dataTag(this.#o.tag), token);
      for (const f of page.files) {
        const path = pathOf(f.name);
        if (path === SYNC_RECORD) { if (!this.#syncFile || this.#syncFile.modifiedTime < f.modifiedTime) this.#syncFile = f; continue; }
        if (!ruleOf(path) || !f.md5 || (f.size ?? 0) > MAX_RECORD) continue;
        const other = this.#remote.get(path);
        if (!other || other.modifiedTime < f.modifiedTime) this.#remote.set(path, f);
      }
      token = page.next;
    } while (token);

    let restored = 0;
    const waiting: Pending[] = [], waitingKnown: Record<string, Known> = {};
    const missing = new Set(this.#saved.missing);
    // Courses first: the other records belong to them.
    const paths = [...this.#remote.keys()].sort((a, b) => Number(b.startsWith("library/")) - Number(a.startsWith("library/")) || a.localeCompare(b));
    for (const [i, path] of paths.entries()) {
      this.#o.signal?.throwIfAborted();
      const file = this.#remote.get(path)!, known = this.#saved.files[path], rule = ruleOf(path)!;
      const local = await this.#local(path), here = local && md5(local);
      const lost = missing.has(path);
      if (here === file.md5) { this.#saved.files[path] = { id: file.id, md5: file.md5! }; missing.delete(path); continue; }
      // Drive holds what was last synced and this Mac still has its record: at most changed here, `push` sends it.
      if (local && known && file.md5 === known.md5 && !lost) { known.id = file.id; continue; }
      this.#o.progress?.({ done: i, total: paths.length, current: "앱 기록 되살리기" });
      const data = await this.#fetch(file);
      if (!safeRecord(path, data, this.#o.account)) { this.#o.notice(`드라이브의 앱 데이터 '${file.name}'을 읽을 수 없어 쓰지 않았습니다. 이 Mac의 기록은 그대로입니다.`); this.#saved.files[path] = { id: file.id, md5: file.md5! }; continue; }
      const next = !local || (known && here === known.md5 && !lost) ? data : await this.#combine(path, rule, local, data);
      if (!local || lost) restored++;
      if (rule.atStart) {
        const raw = await readFile(this.#file(path)).catch(() => undefined);
        if (md5(next) !== here) waiting.push({ path, ...(raw ? { base: md5(raw) } : {}), data: (await this.#whole(path, rule, next, raw)).toString("utf8") });
        // Known only once it is set aside: a sync cut off before that starts this record over.
        waitingKnown[path] = { id: file.id, md5: file.md5! };
        continue;
      }
      if (md5(next) !== here) {
        // A service may have saved in the meantime: then this record waits for the next sync.
        const now = await this.#local(path);
        if ((now && md5(now)) !== here) continue;
        if (!local && existsSync(this.#file(path))) renameSync(this.#file(path), `${this.#file(path)}.corrupt-${Date.now()}`);
        writeAtomic(this.#file(path), next);
        if (rule.merge) this.#written.set(path, md5(next));
      }
      missing.delete(path);
      this.#saved.files[path] = { id: file.id, md5: file.md5! };
      // A conflict copy was made: said and done once, also when the rest of this sync is cut off.
      if (rule.text && local) { this.#saved.missing = [...missing]; this.#save(); }
    }
    if (waiting.length) {
      // Others set aside earlier and not yet in place still wait too.
      const earlier = this.#waiting().filter((e) => !waiting.some((w) => w.path === e.path));
      writeAtomic(pendingFile(this.#o.dataRoot, this.#hash), JSON.stringify({ account: this.#o.account, items: [...earlier, ...waiting] }));
    }
    for (const [path, known] of Object.entries(waitingKnown)) { this.#saved.files[path] = known; missing.delete(path); }
    // Not in Drive either: there is nothing to put back, and what is here now is the record.
    this.#saved.missing = [...missing].filter((p) => this.#remote.has(p));
    this.#save();
    if (restored) this.#o.notice(`이 Mac에 없던 앱 기록 ${restored}개를 드라이브에서 되살렸습니다.${waiting.length ? " 앱을 다시 열면 녹음과 전사 목록도 돌아옵니다." : ""}`);
  }

  /** Both sides have their own version and no common one is known. */
  async #combine(path: string, rule: Rule, local: Buffer, remote: Buffer): Promise<Buffer> {
    if (rule.merge) {
      const mine = parseJson(local)!, merged = JSON.stringify(rule.merge(mine, parseJson(remote)!));
      return merged === JSON.stringify(mine) ? local : Buffer.from(merged);
    }
    if (!rule.text) return local; // Read again from the LMS, or made again by the app: this Mac's is the current one.
    const mine = parseJson(local)!, theirs = parseJson(remote)!;
    const { field: key, time } = rule.text;
    const localWins = String(mine[time] ?? "") >= String(theirs[time] ?? "");
    const [winner, loser] = localWins ? [mine, theirs] : [theirs, mine];
    const text = typeof loser[key] === "string" ? loser[key] : "";
    if (text.trim() && text !== winner[key]) {
      const [store, , courseId, file] = path.split("/") as [string, string, string, string];
      const label = store === "memos" ? "내 메모" : "노트", week = new RegExp(`^${U}`).exec(file)?.[0];
      await this.#o.keepCopy({ courseId, weekId: week, name: `${label}.md`, title: `${label} (충돌 사본)`, text });
      this.#o.notice(`이 Mac과 드라이브의 ${label} 내용이 달라, 나중 것을 두고 다른 것은 '${label} (충돌 사본)'으로 보관했습니다.`);
    }
    return localWins ? local : remote;
  }

  /**
   * Course files (PDFs, the student's own and assignment files) named by the
   * records but not on this Mac: found in the course folders by the hash they
   * were uploaded with, and kept only when the bytes match.
   */
  async pullOriginals(fingerprint: (sha256: string) => string): Promise<void> {
    const need = new Map<string, { sha256: string; key: string }>();
    const paths = (await this.#list()).filter((p) => /^(library|external-materials|assignment-files)\//.test(p));
    for (const path of paths) {
      const data = await this.#local(path);
      const visit = (v: unknown): void => {
        if (Array.isArray(v)) { for (const x of v) visit(x); return; }
        if (!v || typeof v !== "object") return;
        const { storageKey, sha256 } = v as Json;
        if (typeof storageKey === "string" && typeof sha256 === "string" && STORED[0]!.test(storageKey) && storageKey.includes(sha256)) need.set(storageKey, { sha256, key: storageKey });
        for (const x of Object.values(v)) visit(x);
      };
      if (data) visit(parseJson(data));
    }
    const library = join(this.#o.dataRoot, "library");
    const gone = [...need.values()].filter((n) => !existsSync(join(library, n.key)));
    if (!gone.length) return;
    const found = new Map<string, RemoteFile>();
    let token: string | undefined;
    do { const page = await this.#o.drive.tagged(this.#o.tag, token); for (const f of page.files) if (f.appProperties.yf) found.set(f.appProperties.yf, f); token = page.next; } while (token);
    const get = gone.flatMap((n) => { const f = found.get(fingerprint(n.sha256)); return f ? [{ ...n, file: f }] : []; });
    let done = 0, back = 0;
    for (const { key, sha256, file } of get) {
      this.#o.signal?.throwIfAborted();
      this.#o.progress?.({ done: done++, total: get.length, current: file.name });
      const target = join(library, key), temp = join(library, "tmp", `${randomUUID()}.part`);
      await mkdir(dirname(temp), { recursive: true });
      try {
        await this.#o.drive.download(file.id, temp);
        const hash = createHash("sha256");
        await pipeline(createReadStream(temp), hash);
        if (hash.digest("hex") !== sha256) continue; // Edited in Drive since: that edit comes in on its own.
        mkdirSync(dirname(target), { recursive: true });
        renameSync(temp, target);
        back++;
      } finally { await rm(temp, { force: true }); }
    }
    if (back) this.#o.notice(`이 Mac에 없던 자료 원본 ${back}개를 드라이브에서 되받았습니다.`);
  }

  /** After the sync: records that changed on this Mac, into `앱 데이터/`. */
  async push(rootId: string, sync: SyncRecord): Promise<void> {
    const waiting = new Set(this.#waiting().map((i) => i.path));
    const send: { path: string; data: Buffer; hash: string }[] = [];
    for (const path of await this.#list()) {
      if (waiting.has(path)) continue;
      const data = await this.#local(path);
      if (!data || data.length > MAX_RECORD) continue;
      const hash = md5(data), written = this.#written.get(path), known = this.#saved.files[path];
      // A service saved the list between the merge and now, perhaps from what it had read before: joined with Drive's again at the next sync.
      if (written && written !== hash) { delete this.#saved.files[path]; continue; }
      if (known && known.md5 === hash && this.#remote.has(path)) continue;
      send.push({ path, data, hash });
    }
    const data = Buffer.from(JSON.stringify(sync)), hash = md5(data);
    if (this.#syncFile?.md5 !== hash) send.push({ path: SYNC_RECORD, data, hash });
    if (!send.length) { this.#save(); return; }
    const folder = (await this.#o.drive.findFolder(DATA_FOLDER, rootId))?.id ?? (await this.#o.drive.createFolder(DATA_FOLDER, rootId)).id;
    let done = 0;
    const work = async () => {
      for (let item = send.shift(); item; item = send.shift()) {
        this.#o.signal?.throwIfAborted();
        const { path, data, hash } = item, content = { kind: "bytes" as const, data, mimeType: path.endsWith(".json") ? "application/json" : "text/plain" };
        const create = () => this.#o.drive.create(nameOf(path), folder, content, { ya: dataTag(this.#o.tag) });
        const there = path === SYNC_RECORD ? this.#syncFile : this.#remote.get(path);
        const f = there
          ? await this.#o.drive.update(there.id, { content }).catch((e: unknown) => { if (e instanceof DriveError && e.kind === "missing") return create(); throw e; })
          : await create();
        if (path === SYNC_RECORD) this.#syncFile = f; else this.#saved.files[path] = { id: f.id, md5: f.md5 ?? hash };
        this.#o.progress?.({ done: ++done, current: "앱 기록 올리기" });
        if (done % 20 === 0) this.#save();
      }
    };
    const total = await Promise.allSettled(Array.from({ length: 4 }, work));
    this.#save();
    const failed = total.find((r) => r.status === "rejected");
    if (failed) throw (failed as PromiseRejectedResult).reason;
  }
}
