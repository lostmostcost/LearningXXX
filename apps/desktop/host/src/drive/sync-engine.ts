import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { extname, join } from "node:path";
import type { AssignmentFileRole } from "@learningxxx/contracts";
import { ROLE_FOLDER_NAME, type StoredAssignmentFile } from "../assignment-directory.ts";
import type { ExternalEntry } from "../external-materials.ts";
import { DATA_FOLDER } from "./app-records.ts";
import { DriveError, FOLDER, GOOGLE_DOC, type DriveClient, type RemoteFile } from "./drive-api.ts";
import type { SummaryState } from "./summary-files.ts";
import { ASSIGNMENTS_FOLDER, OUTPUTS_FOLDER, ROOT_FOLDER, type Category, type CourseProjection, type LocalEntry } from "./projection.ts";

/**
 * Two-way Google Drive sync for one LMS account.
 *
 * - App → Drive: every projected file is created, updated, moved or renamed
 *   to match the app; a file the student took off in the app goes to Drive's
 *   trash. One whose record this Mac lost stays (see lost-records.ts).
 * - Drive → app: an edit to a memo or to the student's own file updates it;
 *   a student's assignment file moved to another assignment folder, of the same
 *   course or another one (참고·자료 or AI 초안), is filed there in the app too;
 *   an edit to a read-only file (LMS file, transcript, generated note) comes
 *   in as the student's own copy "(Drive에서 고침)"; a new file in a course
 *   folder becomes the student's own file in that week; a deletion takes the
 *   memo/own file off the course (restorable) or stops uploading the rest.
 * - Both sides changed: the later edit stays, and the other one is kept as the
 *   student's own file "(충돌 사본)".
 *
 * State is saved after every step, so a crash or a lost connection resumes
 * where it stopped.
 */

export interface FileState {
  id: string;
  courseId: string;
  category: Category;
  /** Drive folder the file is in (as last seen). */
  parent: string;
  name: string;
  /** Local fingerprint at the last sync. */
  fp: string;
  md5?: string | undefined;
  modified: string;
  /** A Google Docs file made in Drive: read in as Markdown, never overwritten. */
  native?: boolean | undefined;
}

export interface Removed {
  key: string;
  title: string;
  course: string;
  courseId: string;
  at: string;
  reason: "drive-deleted" | "replaced";
  entry?: ExternalEntry | undefined;
  assignmentEntry?: StoredAssignmentFile | undefined;
  memo?: { weekId?: string | undefined; text: string } | undefined;
}

export interface SyncState {
  version: 1;
  email: string;
  tag: string;
  rootId?: string | undefined;
  pageToken?: string | undefined;
  /** LMS term id → folder label, fixed once given. */
  terms: Record<string, string>;
  /** Folder path below the root ("" is the root) → Drive id. */
  folders: Record<string, string>;
  /** Folders the student made inside ours: id → path. */
  userFolders: Record<string, string>;
  files: Record<string, FileState>;
  /** Keys not uploaded any more (deleted in Drive, or replaced by an edited copy). */
  tombstones: string[];
  /** 안내.md, 할 일.md and the other summaries (summary-files.ts). */
  summary?: SummaryState | undefined;
  removed: Removed[];
  /** Files in Drive the app cannot take in: id → name. */
  ignored: Record<string, string>;
  /** Files kept in Drive because their record on this Mac is missing (see lost-records.ts), at the last sync. */
  lost?: number | undefined;
  lastSyncAt?: string | undefined;
}

export const emptyState = (email: string, tag: string): SyncState => ({ version: 1, email, tag, terms: {}, folders: {}, userFolders: {}, files: {}, tombstones: [], removed: [], ignored: {} });

/** How Drive changes reach the app's own stores. */
export interface Inbound {
  saveMemo(courseId: string, weekId: string | undefined, text: string): Promise<void>;
  /** Empties the memo and returns what it held. */
  clearMemo(courseId: string, weekId: string | undefined): Promise<string>;
  replaceExternal(courseId: string, resourceId: string, path: string): Promise<ExternalEntry>;
  importExternal(input: { courseId: string; weekId?: string | undefined; path: string; name: string; title?: string | undefined }): Promise<ExternalEntry>;
  removeExternal(courseId: string, resourceId: string): Promise<ExternalEntry | undefined>;
  reinstateExternal(courseId: string, entry: ExternalEntry): Promise<void>;
  /** A file of this name can become the student's own file. */
  supported(name: string): boolean;
  /** Optional per-course assignment directory hooks for two-way sync under `과제/<과제명>/{참고·자료, AI 초안, 제출물}/`. */
  supportedAssignment?(name: string): boolean;
  importAssignmentFile?(input: { courseId: string; folderTitle: string; role: AssignmentFileRole; path: string; name: string; title?: string | undefined; origin?: "drive_import" | "drive_edit" | undefined }): Promise<StoredAssignmentFile>;
  replaceAssignmentFile?(courseId: string, fileId: string, path: string, meta?: { htmlDraft?: boolean | undefined; assignmentId?: string | undefined }): Promise<StoredAssignmentFile>;
  copyProtectedAssignmentEdit?(courseId: string, fileId: string, path: string, title: string): Promise<StoredAssignmentFile>;
  removeAssignmentFile?(courseId: string, fileId: string): Promise<StoredAssignmentFile | undefined>;
  /** Files an assignment file under another assignment folder (found by title, or made) with the given role, in `toCourseId` when it moved to another course. */
  moveAssignmentFile?(courseId: string, fileId: string, folderTitle: string, role: AssignmentFileRole, toCourseId?: string): Promise<void>;
  reinstateAssignmentFile?(courseId: string, entry: StoredAssignmentFile): Promise<void>;
}

export interface LocalView {
  courses: CourseProjection[];
  /** Courses whose every source was read; only their missing files are deleted from Drive. */
  certain: ReadonlySet<string>;
  /** Kinds the student turned off: already-uploaded files stay in Drive. */
  keepRemote: ReadonlySet<Category>;
  /** A file missing here because its record was lost, not because the student took it off: its Drive copy stays. */
  lost?: (key: string, courseId: string) => Promise<boolean>;
}

export interface Progress { done: number; total?: number; current?: string | undefined }

const MAX_IMPORT = 300 * 1024 ** 2;
/**
 * Folders right under YOLO UNIV that the owner's LMS server (services/lms-mcp)
 * writes and the server bridge reads: never the student's own materials.
 */
export const SERVER_FOLDERS: ReadonlySet<string> = new Set(["서버", "받은 녹음"]);
/** Those, and the app's own records: nothing in them is the student's material. */
const RESERVED_FOLDERS: ReadonlySet<string> = new Set([...SERVER_FOLDERS, DATA_FOLDER]);
const MAX_MEMO_BYTES = 1_000_000;
const MAX_REMOVED = 300;
const hex = (s: string) => createHash("sha256").update(s).digest("hex");
export const keyHash = (key: string) => hex(key).slice(0, 32);
export const fpHash = (fp: string) => hex(fp).slice(0, 32);
const pathOf = (segments: readonly string[]) => segments.join("/");
const suffixed = (name: string, suffix: string) => { const ext = extname(name); return `${ext ? name.slice(0, -ext.length) : name} (${suffix})`; };
const editedTitle = (name: string) => suffixed(name, "Drive에서 고침");
const conflictTitle = (name: string) => suffixed(name, "충돌 사본");

/** Korean particle after a name: 받침 decides 은/는, 을/를, 이/가. Names ending in a letter or digit read as 받침-less except for a few sounds. */
export function josa(name: string, withFinal: string, without: string): string {
  const base = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim();
  const last = base.at(-1) ?? "";
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? withFinal : without;
  return /[013678LMNRlmnr]$/.test(last) ? withFinal : without;
}

export class SyncEngine {
  readonly #drive: DriveClient;
  readonly #inbound: Inbound;
  readonly #tmp: string;
  readonly #now: () => Date;
  readonly #notice: (message: string) => void;
  readonly #progress: (p: Progress) => void;
  #done = 0;

  constructor(o: { drive: DriveClient; inbound: Inbound; tmpDir: string; now?: () => Date; notice?: (message: string) => void; progress?: (p: Progress) => void }) {
    this.#drive = o.drive; this.#inbound = o.inbound; this.#tmp = o.tmpDir; this.#now = o.now ?? (() => new Date());
    this.#notice = o.notice ?? (() => undefined); this.#progress = o.progress ?? (() => undefined);
  }

  async run(state: SyncState, local: LocalView, save: () => Promise<void>, signal?: AbortSignal): Promise<void> {
    this.#done = 0;
    let total: number | undefined;
    const step = async (current?: string) => { this.#done++; this.#progress({ done: this.#done, current, ...(total ? { total: Math.max(total, this.#done) } : {}) }); await save(); signal?.throwIfAborted(); };
    await mkdir(this.#tmp, { recursive: true, mode: 0o700 });

    // 1. The root folder, found again after a reinstall or on a second Mac.
    let adopt = new Map<string, RemoteFile>();
    let firstToken: string | undefined;
    if (!state.rootId || !state.pageToken) {
      firstToken = await this.#drive.startPageToken();
      const found = await this.#drive.findFolder(ROOT_FOLDER, "root");
      state.rootId = found?.id ?? (await this.#drive.createFolder(ROOT_FOLDER, "root")).id;
      state.folders = { "": state.rootId };
      if (found) adopt = await this.#tagged(state.tag);
      await save();
    }

    // 2. What changed in Drive since the last sync.
    const known = () => { const m = new Map<string, string>(Object.entries(state.folders).map(([p, id]) => [id, p])); for (const [id, p] of Object.entries(state.userFolders)) if (!m.has(id)) m.set(id, p); return m; };
    const byId = new Map(Object.entries(state.files).map(([key, f]) => [f.id, key]));
    const deleted = new Set<string>(), edited = new Map<string, RemoteFile>(), fresh: RemoteFile[] = [];
    /** Known files the student moved to another folder inside YOLO UNIV. */
    const moved = new Set<string>();
    let nextToken = firstToken;
    if (!firstToken) {
      // A file can be reported more than once; only its latest state counts.
      const latest = new Map<string, RemoteFile | undefined>();
      let token: string | undefined = state.pageToken;
      while (token) {
        const page = await this.#drive.changes(token);
        for (const c of page.changes) { latest.delete(c.fileId); latest.set(c.fileId, c.file && !c.removed ? c.file : undefined); }
        if (page.newStartPageToken) nextToken = page.newStartPageToken;
        token = page.next;
      }
      const all = [...latest.values()].filter((f): f is RemoteFile => f !== undefined);
      const gone = [...latest].filter(([, f]) => f === undefined).map(([id]) => id);
      // Folders first, parents before children, whatever order Drive reported them in.
      // A trashed folder takes its files with it; a renamed or moved one does not (its files are put back in place).
      const trashedFolders = new Set<string>(), detachedFolders = new Set<string>();
      const subtree = (path: string) => [
        ...Object.entries(state.folders).filter(([p]) => p === path || p.startsWith(`${path}/`)).map(([p, id]) => [id, p] as const),
        ...Object.entries(state.userFolders).filter(([, p]) => p === path || p.startsWith(`${path}/`)),
      ];
      const unmap = (path: string) => {
        for (const [p] of Object.entries(state.folders)) if (p === path || p.startsWith(`${path}/`)) delete state.folders[p];
        for (const [id, p] of Object.entries(state.userFolders)) if (p === path || p.startsWith(`${path}/`)) delete state.userFolders[id];
      };
      const rootId = state.rootId!;
      if (gone.includes(rootId) || all.some((f) => f.id === rootId && f.trashed)) {
        // The whole YOLO UNIV folder was deleted: start over with a new one instead of emptying the app.
        Object.assign(state, emptyState(state.email, state.tag), { rootId: undefined, pageToken: undefined, lastSyncAt: undefined, terms: state.terms, removed: state.removed, tombstones: state.tombstones, summary: undefined });
        this.#notice(`드라이브의 '${ROOT_FOLDER}' 폴더가 지워져 새 폴더에 다시 올립니다. 앱의 자료는 그대로입니다.`);
        await save();
        return this.run(state, local, save, signal);
      }
      for (const id of gone) { const path = known().get(id); if (path) { for (const [fid] of subtree(path)) trashedFolders.add(fid); unmap(path); } }
      for (let changed = true, pass = 0; changed && pass < 50; pass++) {
        changed = false;
        const map = known();
        for (const f of all) {
          if (f.mimeType !== FOLDER || f.id === rootId) continue;
          const path = map.get(f.id);
          const parentPath = f.parents.map((p) => map.get(p)).find((p) => p !== undefined);
          const now = parentPath === undefined ? undefined : parentPath === "" ? f.name : `${parentPath}/${f.name}`;
          if (path !== undefined) {
            if (!f.trashed && now === path) continue;
            const inner = subtree(path);
            if (f.trashed) for (const [id] of inner) trashedFolders.add(id);
            else if (now === undefined) for (const [id] of inner) detachedFolders.add(id);
            unmap(path);
            if (!f.trashed && now !== undefined) for (const [id, p] of inner) state.userFolders[id] = now + p.slice(path.length);
            changed = true;
            continue;
          }
          if (f.trashed || now === undefined || trashedFolders.has(f.id)) continue;
          if (state.folders[now] === undefined) state.folders[now] = f.id; else state.userFolders[f.id] = now;
          changed = true;
        }
      }
      const map = known();
      for (const id of gone) { const key = byId.get(id); if (key) deleted.add(key); }
      const detached = new Set<string>();
      for (const f of all) {
        if (f.mimeType === FOLDER) continue;
        const key = byId.get(f.id);
        const inside = f.parents.some((p) => map.has(p));
        if (key) {
          const s = state.files[key]!;
          if (f.trashed) { deleted.add(key); continue; }
          if (!inside) { detached.add(key); continue; }
          if (s.native ? f.modifiedTime !== s.modified : f.md5 !== undefined && f.md5 !== s.md5) edited.set(key, f);
          const parent = f.parents.find((p) => map.has(p))!;
          if (parent !== s.parent) moved.add(key);
          s.parent = parent; s.name = f.name;
          continue;
        }
        if (f.trashed || !inside) continue;
        // The app's own records (앱 데이터) and the summary files are written on their own.
        if (f.appProperties.ya?.startsWith(`${state.tag}-`)) continue;
        if (f.appProperties.ya === state.tag && f.appProperties.yk) { adopt.set(f.appProperties.yk, f); continue; }
        if (state.ignored[f.id] === undefined) fresh.push(f);
      }
      for (const [key, s] of Object.entries(state.files)) {
        if (trashedFolders.has(s.parent)) deleted.add(key);
        else if (detachedFolders.has(s.parent)) detached.add(key);
      }
      // Moved out of YOLO UNIV: left where the student put it, and the app's copy is uploaded again in place. Nothing in the app changes.
      for (const key of detached) if (!deleted.has(key)) delete state.files[key];
      if (detached.size) { this.#notice(`드라이브에서 '${ROOT_FOLDER}' 밖으로 옮긴 파일 ${detached.size}개는 그대로 두고, 앱의 자료를 제자리에 다시 올립니다.`); await save(); }
    }

    // 3. Each file sync already knows.
    const entries = new Map<string, LocalEntry>();
    for (const course of local.courses) for (const e of course.entries) if (!state.tombstones.includes(e.key)) entries.set(e.key, e);
    const courseName = (courseId: string) => local.courses.find((c) => c.courseId === courseId)?.folder.at(-1) ?? "과목";
    // How much is left, so the student sees "120 / 591" rather than a count with no end.
    const folderPaths = known();
    const inServerFolder = (f: RemoteFile) => {
      const path = f.parents.map((p) => folderPaths.get(p)).find((p) => p !== undefined);
      return !!path && RESERVED_FOLDERS.has(path.split("/")[0]!);
    };
    total = fresh.filter((f) => !inServerFolder(f)).length + [...entries.keys()].filter((k) => !state.files[k] || entries.get(k)!.fingerprint !== state.files[k]!.fp || edited.has(k)).length
      + Object.keys(state.files).filter((k) => deleted.has(k) || (!entries.has(k) && local.certain.has(state.files[k]!.courseId) && !local.keepRemote.has(state.files[k]!.category))).length;
    if (total) this.#progress({ done: 0, total });
    let kept = 0;
    for (const key of Object.keys(state.files)) {
      const s = state.files[key]!, entry = entries.get(key);
      if (deleted.has(key)) {
        // Changed in the app since (uploaded again below), or already gone from the app: nothing to take off.
        if (!entry || entry.fingerprint !== s.fp) { delete state.files[key]; await save(); continue; }
        await this.#removedInDrive(state, key, s, entry, courseName(s.courseId));
        delete state.files[key]; entries.delete(key);
        await step(entry?.name);
        continue;
      }
      if (!entry) {
        if (!local.certain.has(s.courseId) || local.keepRemote.has(s.category)) continue;
        if (!state.tombstones.includes(key) && await local.lost?.(key, s.courseId)) { kept++; continue; }
        // Edited in Drive after it was taken off here: the edit comes back as the student's own file (step 5).
        const changed = edited.get(key);
        if (changed) { fresh.push(changed); delete state.files[key]; await save(); continue; }
        await this.#drive.update(s.id, { trashed: true }).catch((e: unknown) => { if (!(e instanceof DriveError && e.kind === "missing")) throw e; });
        delete state.files[key];
        await step(s.name);
        continue;
      }
      const remote = edited.get(key);
      const localChanged = entry.fingerprint !== s.fp;
      // Moved in Drive: an assignment file the app may move is filed in its new folder; anything else goes back below.
      // A change in the app since the last sync wins over the move.
      const relocated = moved.has(key) && !localChanged && await this.#relocate(state, entry, local);
      if (moved.has(key) && !relocated && !localChanged && entry.category === "assignment") this.#notice(`드라이브에서 옮긴 '${entry.name}'${josa(entry.name, "은", "는")} 그 자리로 옮길 수 없어 앱의 과제 폴더로 되돌렸습니다. 다른 과제 폴더(참고·자료나 AI 초안) 안으로는 과목이 달라도 옮길 수 있습니다.`);
      if (remote && localChanged) {
        if (await this.#sameContent(remote, entry)) {
          Object.assign(s, { fp: entry.fingerprint, md5: remote.md5, modified: remote.modifiedTime });
        } else {
          const localAt = entry.modifiedAt ? Date.parse(entry.modifiedAt) : this.#now().getTime();
          const driveWins = s.native === true || Date.parse(remote.modifiedTime) > localAt;
          const copy = driveWins ? await this.#keepAppVersion(entry) : await this.#keepDriveVersion(entry, remote);
          this.#notice(`앱과 드라이브에서 모두 바뀐 '${entry.name}': 나중에 고친 ${driveWins ? "드라이브" : "앱"} 판을 남겼습니다.${copy ? ` 다른 판은 '${copy}'에 보관했습니다.` : driveWins ? "" : " 이전 판은 드라이브 판 기록에 있습니다."}`);
          if (driveWins) { await this.#editedInDrive(state, key, s, entry, remote); await step(entry.name); continue; }
          await this.#upload(state, key, s, entry);
        }
        await step(entry.name);
      } else if (remote) {
        await this.#editedInDrive(state, key, s, entry, remote); await step(entry.name); continue;
      } else if (localChanged) {
        if (s.native) s.fp = entry.fingerprint; else await this.#upload(state, key, s, entry);
        await step(entry.name);
      }
      if (relocated) { await save(); continue; } // The app follows the move; the next sync's projection already matches.
      await this.#place(state, key, entry);
    }

    // Said once, not at every sync while the record is still missing.
    if (kept && kept !== state.lost) this.#notice(`이 Mac에서 기록을 찾지 못한 파일 ${kept}개는 드라이브에 그대로 두었습니다.`);
    state.lost = kept || undefined;

    // 4. Files new to Drive (or found again after a reinstall).
    for (const [key, entry] of entries) {
      if (state.files[key] || state.tombstones.includes(key)) continue; // Replaced just now by the student's edited copy: not uploaded again.
      const parent = await this.#folder(state, entry.folder);
      const found = adopt.get(keyHash(key));
      if (found) {
        state.files[key] = { id: found.id, courseId: entry.courseId, category: entry.category, parent: found.parents[0] ?? parent, name: found.name, fp: found.appProperties.yf === fpHash(entry.fingerprint) ? entry.fingerprint : "", md5: found.md5, modified: found.modifiedTime };
        if (!state.files[key]!.fp) await this.#upload(state, key, state.files[key]!, entry);
        // Same version by its tag but other bytes: edited in Drive while this Mac knew nothing of it. (Course documents carry the time they were read.)
        else if (found.md5 && entry.category !== "course" && !(await this.#sameContent(found, entry))) { await this.#editedInDrive(state, key, state.files[key]!, entry, found); await step(entry.name); continue; }
        await this.#place(state, key, entry);
      } else {
        const f = await this.#drive.create(entry.name, parent, entry.content(), this.#tags(state, key, entry.fingerprint));
        state.files[key] = { id: f.id, courseId: entry.courseId, category: entry.category, parent, name: entry.name, fp: entry.fingerprint, md5: f.md5, modified: f.modifiedTime };
      }
      await step(entry.name);
    }

    // 5. Files the student (or a cloud AI) put into a course folder.
    const folderMap = known();
    for (const f of fresh) {
      const path = f.parents.map((p) => folderMap.get(p)).find((p) => p !== undefined) ?? "";
      const segments = path ? path.split("/") : [];
      if (segments.length && RESERVED_FOLDERS.has(segments[0]!)) continue;
      const course = local.courses.find((c) => c.folder.length <= segments.length && c.folder.every((s, i) => segments[i] === s));
      if (!course) { state.ignored[f.id] = f.name; this.#notice(`드라이브의 '${f.name}'${josa(f.name, "은", "는")} 과목 폴더 밖에 있어 가져오지 않았습니다.`); await save(); continue; }
      const native = f.mimeType === GOOGLE_DOC;
      const name = native ? `${f.name}.md` : f.name;
      if (f.mimeType.startsWith("application/vnd.google-apps.") && !native) { state.ignored[f.id] = f.name; this.#notice(`'${f.name}'${josa(f.name, "은", "는")} 구글 문서가 아닌 구글 파일이라 가져오지 않았습니다.`); await save(); continue; }
      const subDir = segments[course.folder.length] ?? "";
      const isAssignmentPath = (subDir === ASSIGNMENTS_FOLDER || subDir === OUTPUTS_FOLDER) && !!this.#inbound.importAssignmentFile;
      if (isAssignmentPath) {
        const canAccept = (this.#inbound.supportedAssignment ?? this.#inbound.supported)(name);
        if (!canAccept || (f.size ?? 0) > MAX_IMPORT) { state.ignored[f.id] = f.name; this.#notice(`'${f.name}'${josa(f.name, "은", "는")} 과제 디렉토리가 받는 형식(300MB까지)이 아니라 드라이브에만 둡니다.`); await save(); continue; }
        const folderTitle = segments[course.folder.length + 1] || "기타 과제";
        const roleSeg = segments[course.folder.length + 2];
        const role: AssignmentFileRole = roleSeg === ROLE_FOLDER_NAME.draft ? "draft" : roleSeg === ROLE_FOLDER_NAME.submission ? "submission" : "reference";
        const imported = await this.#download(f, async (file) => this.#inbound.importAssignmentFile!({ courseId: course.courseId, folderTitle, role, path: file, name, origin: "drive_import" }));
        const key = `assignment:${imported.id}`;
        state.files[key] = { id: f.id, courseId: course.courseId, category: "assignment", parent: f.parents[0]!, name: f.name, fp: imported.sha256, md5: f.md5, modified: f.modifiedTime, ...(native ? { native: true } : {}) };
        const tagged = await this.#drive.update(f.id, { appProperties: this.#tags(state, key, imported.sha256) }).catch(() => undefined);
        if (tagged) state.files[key]!.modified = tagged.modifiedTime;
        this.#notice(`드라이브에 새로 넣은 '${f.name}'${josa(f.name, "을", "를")} ${course.folder.at(-1)} › ${folderTitle} (${ROLE_FOLDER_NAME[role]})로 가져왔습니다.`);
        await step(f.name);
        continue;
      }
      if (!this.#inbound.supported(name) || (f.size ?? 0) > MAX_IMPORT) { state.ignored[f.id] = f.name; this.#notice(`'${f.name}'${josa(f.name, "은", "는")} 앱이 받는 형식(PDF·문서·표·한글·이미지·텍스트, 300MB까지)이 아니라 드라이브에만 둡니다.`); await save(); continue; }
      const weekId = course.weeks.get(subDir);
      const own = await this.#download(f, async (file) => this.#inbound.importExternal({ courseId: course.courseId, weekId, path: file, name }));
      const key = `external:${own.resourceId}`;
      state.files[key] = { id: f.id, courseId: course.courseId, category: "external", parent: f.parents[0]!, name: f.name, fp: own.sha256, md5: f.md5, modified: f.modifiedTime, ...(native ? { native: true } : {}) };
      const tagged = await this.#drive.update(f.id, { appProperties: this.#tags(state, key, own.sha256) }).catch(() => undefined);
      if (tagged) state.files[key]!.modified = tagged.modifiedTime;
      this.#notice(`드라이브에 새로 넣은 '${f.name}'${josa(f.name, "을", "를")} ${course.folder.at(-1)}의 직접 추가한 자료로 가져왔습니다.`);
      await step(f.name);
    }

    if (nextToken) state.pageToken = nextToken;
    state.lastSyncAt = this.#now().toISOString();
    await save();
  }

  /** Puts back what was taken off in Drive; the next sync uploads it again. */
  async restore(state: SyncState, key: string): Promise<boolean> {
    const i = state.removed.findIndex((r) => r.key === key);
    if (i < 0) return false;
    const r = state.removed[i]!;
    if (r.entry) await this.#inbound.reinstateExternal(r.courseId, r.entry);
    if (r.assignmentEntry && this.#inbound.reinstateAssignmentFile) await this.#inbound.reinstateAssignmentFile(r.courseId, r.assignmentEntry);
    if (r.memo) await this.#inbound.saveMemo(r.courseId, r.memo.weekId, r.memo.text);
    state.removed.splice(i, 1);
    state.tombstones = state.tombstones.filter((k) => k !== key);
    return true;
  }

  #tags(state: SyncState, key: string, fp: string) { return { ya: state.tag, yk: keyHash(key), yf: fpHash(fp) }; }

  async #tagged(tag: string): Promise<Map<string, RemoteFile>> {
    const out = new Map<string, RemoteFile>();
    let token: string | undefined;
    do { const page = await this.#drive.tagged(tag, token); for (const f of page.files) if (f.appProperties.yk) out.set(f.appProperties.yk, f); token = page.next; } while (token);
    return out;
  }

  async #folder(state: SyncState, segments: readonly string[]): Promise<string> {
    const path = pathOf(segments);
    const existing = state.folders[path];
    if (existing) return existing;
    const parent = await this.#folder(state, segments.slice(0, -1));
    const name = segments.at(-1)!;
    const id = (await this.#drive.findFolder(name, parent))?.id ?? (await this.#drive.createFolder(name, parent)).id;
    state.folders[path] = id;
    return id;
  }

  async #upload(state: SyncState, key: string, s: FileState, entry: LocalEntry) {
    let f: RemoteFile;
    try { f = await this.#drive.update(s.id, { content: entry.content(), appProperties: this.#tags(state, key, entry.fingerprint) }); }
    catch (e) {
      if (!(e instanceof DriveError && e.kind === "missing")) throw e;
      f = await this.#drive.create(entry.name, await this.#folder(state, entry.folder), entry.content(), this.#tags(state, key, entry.fingerprint)); // gone for good in Drive: made again
      s.id = f.id; s.parent = f.parents[0] ?? s.parent; s.name = f.name;
    }
    Object.assign(s, { fp: entry.fingerprint, md5: f.md5, modified: f.modifiedTime, category: entry.category });
  }

  async #place(state: SyncState, key: string, entry: LocalEntry) {
    const s = state.files[key];
    if (!s) return;
    const parent = await this.#folder(state, entry.folder);
    const name = s.native ? s.name : entry.name;
    if (parent === s.parent && name === s.name) return;
    const f = await this.#drive.update(s.id, { ...(name !== s.name ? { name } : {}), ...(parent !== s.parent ? { addParent: parent, removeParent: s.parent } : {}) });
    s.parent = parent; s.name = name; s.modified = f.modifiedTime;
  }

  /**
   * A student's own assignment file (참고·자료 or AI 초안) moved in Drive to
   * `과제/<과제명>/` or `과제/<과제명>/{참고·자료, AI 초안}/` of its course or another course.
   * Submissions, AI drafts kept by the app and other places are not followed.
   */
  async #relocate(state: SyncState, entry: LocalEntry, local: LocalView): Promise<boolean> {
    const s = state.files[entry.key];
    const edit = entry.edit;
    if (!s || !this.#inbound.moveAssignmentFile || !entry.key.startsWith("assignment:")) return false;
    if (edit.type !== "assignment_ref" && edit.type !== "assignment_draft") return false;
    const fileId = edit.fileId;
    const path = Object.entries(state.folders).find(([, id]) => id === s.parent)?.[0] ?? state.userFolders[s.parent];
    if (!fileId || path === undefined) return false;
    const segments = path ? path.split("/") : [];
    const to = local.courses.find((c) => c.folder.length + 2 <= segments.length && c.folder.every((x, i) => segments[i] === x) && segments[c.folder.length] === ASSIGNMENTS_FOLDER);
    if (!to || !local.courses.some((c) => c.courseId === entry.courseId)) return false;
    const course = to.folder, n = course.length;
    if (segments.length > n + 3) return false;
    const folderTitle = segments[n + 1]!;
    const roleSeg = segments[n + 2];
    const role: AssignmentFileRole | undefined = roleSeg === undefined || roleSeg === ROLE_FOLDER_NAME.reference ? "reference" : roleSeg === ROLE_FOLDER_NAME.draft ? "draft" : undefined;
    if (!role) return false;
    try {
      if (to.courseId === entry.courseId) await this.#inbound.moveAssignmentFile(entry.courseId, fileId, folderTitle, role);
      else await this.#inbound.moveAssignmentFile(entry.courseId, fileId, folderTitle, role, to.courseId);
    } catch { return false; }
    s.courseId = to.courseId;
    this.#notice(`드라이브에서 옮긴 '${entry.name}'${josa(entry.name, "을", "를")} 앱에서도 ${course.at(-1)} › ${folderTitle} (${ROLE_FOLDER_NAME[role]})로 옮겼습니다.`);
    return true;
  }

  async #download<T>(f: RemoteFile, use: (path: string) => Promise<T>): Promise<T> {
    const path = join(this.#tmp, `${randomUUID()}${extname(f.name) || ".md"}`);
    try {
      await this.#drive.download(f.id, path, f.mimeType === GOOGLE_DOC ? "text/markdown" : undefined);
      return await use(path);
    } finally { await rm(path, { force: true }); }
  }

  /** The same bytes on both sides, by Drive's own checksum. */
  async #sameContent(remote: RemoteFile, entry: LocalEntry): Promise<boolean> {
    if (!remote.md5) return false;
    const content = entry.content(), hash = createHash("md5");
    if (content.kind === "bytes") hash.update(content.data);
    else for await (const chunk of createReadStream(content.path)) hash.update(chunk as Buffer);
    return hash.digest("hex") === remote.md5;
  }

  /** The app's version, about to be replaced by the one from Drive. Read-only files are not replaced, so they need no copy. */
  async #keepAppVersion(entry: LocalEntry): Promise<string | undefined> {
    const edit = entry.edit;
    if (edit.type === "copy" || edit.type === "assignment_submission" || (edit.type === "assignment_draft" && !edit.fileId)) return undefined;
    const content = entry.content();
    if (content.kind === "file") return this.#keepCopy(entry, content.path);
    if (!content.data.byteLength) return undefined;
    const path = join(this.#tmp, `${randomUUID()}${extname(entry.name) || ".md"}`);
    try { await writeFile(path, content.data, { mode: 0o600 }); return await this.#keepCopy(entry, path); }
    finally { await rm(path, { force: true }); }
  }

  /** The Drive version, about to be replaced by the app's. */
  async #keepDriveVersion(entry: LocalEntry, remote: RemoteFile): Promise<string | undefined> {
    if (!remote.size || remote.size > MAX_IMPORT) return undefined;
    return this.#download(remote, (path) => this.#keepCopy(entry, path));
  }

  /** One version of a file as the student's own "(충돌 사본)", next to the original. Undefined when the app cannot take the kind in. */
  async #keepCopy(entry: LocalEntry, path: string): Promise<string | undefined> {
    const title = conflictTitle(entry.name), edit = entry.edit;
    const fileId = edit.type === "assignment_ref" || edit.type === "assignment_draft" || edit.type === "assignment_submission" ? edit.fileId : undefined;
    if (fileId && this.#inbound.copyProtectedAssignmentEdit) {
      if (!(this.#inbound.supportedAssignment ?? this.#inbound.supported)(entry.name)) return undefined;
      return (await this.#inbound.copyProtectedAssignmentEdit(entry.courseId, fileId, path, title)).title;
    }
    if (!this.#inbound.supported(entry.name)) return undefined;
    return (await this.#inbound.importExternal({ courseId: entry.courseId, weekId: entry.weekId, path, name: entry.name, title })).title;
  }

  async #editedInDrive(state: SyncState, key: string, s: FileState, entry: LocalEntry, remote: RemoteFile) {
    const accept = () => Object.assign(s, { md5: remote.md5, modified: remote.modifiedTime });
    if (entry.edit.type === "memo") {
      const memo = entry.edit;
      if ((remote.size ?? 0) > MAX_MEMO_BYTES) { accept(); this.#notice(`드라이브에서 고친 메모 '${entry.name}'${josa(entry.name, "이", "가")} 너무 길어 앱에 반영하지 않았습니다.`); return; }
      const text = await this.#download(remote, async (path) => (await readFile(path, "utf8")).replace(/\r\n/g, "\n"));
      await this.#inbound.saveMemo(entry.courseId, memo.weekId, text);
      Object.assign(s, { fp: hex(text) }); accept();
      return;
    }
    if (entry.edit.type === "external") {
      const resourceId = entry.edit.resourceId;
      const own = await this.#download(remote, (path) => this.#inbound.replaceExternal(entry.courseId, resourceId, path));
      Object.assign(s, { fp: own.sha256 }); accept();
      return;
    }
    if (entry.edit.type === "assignment_ref" && this.#inbound.replaceAssignmentFile) {
      if ((remote.size ?? 0) > MAX_IMPORT) { accept(); this.#notice(`드라이브에서 고친 '${entry.name}'${josa(entry.name, "이", "가")} 300MB를 넘어 앱에 반영하지 않았습니다.`); return; }
      const fileId = entry.edit.fileId;
      const updated = await this.#download(remote, (path) => this.#inbound.replaceAssignmentFile!(entry.courseId, fileId, path));
      Object.assign(s, { fp: updated.sha256 }); accept();
      return;
    }
    if (entry.edit.type === "assignment_draft") {
      const canAccept = (this.#inbound.supportedAssignment ?? this.#inbound.supported)(entry.name);
      if (!canAccept || (remote.size ?? 0) > MAX_IMPORT) { accept(); this.#notice(`드라이브에서 고친 '${entry.name}'${josa(entry.name, "은", "는")} 앱이 받는 형식이 아니라 드라이브 판을 그대로 둡니다.`); return; }
      if (entry.edit.fileId && this.#inbound.replaceAssignmentFile) {
        const edit = entry.edit;
        const updated = await this.#download(remote, (path) => this.#inbound.replaceAssignmentFile!(entry.courseId, edit.fileId!, path, { htmlDraft: edit.htmlDraft, assignmentId: edit.assignmentId }));
        Object.assign(s, { fp: updated.sha256 }); accept();
        this.#notice(`드라이브에서 고친 초안 '${entry.name}'${josa(entry.name, "을", "를")} 앱 초안에 반영했습니다.`);
        return;
      }
      if (this.#inbound.importAssignmentFile) {
        const edit = entry.edit;
        const imported = await this.#download(remote, (path) => this.#inbound.importAssignmentFile!({ courseId: entry.courseId, folderTitle: edit.folderTitle, role: "draft", path, name: entry.name, title: editedTitle(entry.name), origin: "drive_edit" }));
        const next = `assignment:${imported.id}`;
        delete state.files[key];
        state.files[next] = { ...s, category: "assignment", fp: imported.sha256, md5: remote.md5, modified: remote.modifiedTime };
        await this.#drive.update(s.id, { appProperties: this.#tags(state, next, imported.sha256) }).catch(() => undefined);
        if (!state.tombstones.includes(key)) state.tombstones.push(key);
        this.#remember(state, { key, title: entry.title, course: entry.folder[1] ?? "", courseId: entry.courseId, at: this.#now().toISOString(), reason: "replaced" });
        this.#notice(`드라이브에서 고친 초안 '${entry.name}'${josa(entry.name, "을", "를")} 새 판본 '${imported.title}'로 가져왔습니다.`);
        return;
      }
    }
    if (entry.edit.type === "assignment_submission" && this.#inbound.copyProtectedAssignmentEdit) {
      const canAccept = (this.#inbound.supportedAssignment ?? this.#inbound.supported)(entry.name);
      if (!canAccept || (remote.size ?? 0) > MAX_IMPORT) { accept(); this.#notice(`드라이브에서 고친 제출물 '${entry.name}'${josa(entry.name, "은", "는")} 앱이 받는 형식이 아니라 드라이브 판을 그대로 둡니다.`); return; }
      // Protect the LMS/app submission original: keep original untouched and bring the Drive edit into `참고·자료/`.
      const edit = entry.edit;
      const copy = await this.#download(remote, (path) => this.#inbound.copyProtectedAssignmentEdit!(entry.courseId, edit.fileId, path, editedTitle(entry.name)));
      const next = `assignment:${copy.id}`;
      delete state.files[key];
      state.files[next] = { ...s, category: "assignment", fp: copy.sha256, md5: remote.md5, modified: remote.modifiedTime };
      await this.#drive.update(s.id, { appProperties: this.#tags(state, next, copy.sha256) }).catch(() => undefined);
      this.#notice(`드라이브에서 고친 제출물 '${entry.name}'${josa(entry.name, "은", "는")} 원본을 보호해 참고·자료에 '${copy.title}'(으)로 따로 가져왔습니다.`);
      return;
    }
    if (!this.#inbound.supported(entry.name) || (remote.size ?? 0) > MAX_IMPORT) { accept(); this.#notice(`드라이브에서 고친 '${entry.name}'${josa(entry.name, "은", "는")} 앱이 받는 형식이 아니라 드라이브 판을 그대로 둡니다.`); return; }
    // A read-only app file: the edited version becomes the student's own copy, in the same week.
    const own = await this.#download(remote, (path) => this.#inbound.importExternal({ courseId: entry.courseId, weekId: entry.weekId, path, name: entry.name, title: editedTitle(entry.name) }));
    const next = `external:${own.resourceId}`;
    delete state.files[key];
    state.files[next] = { ...s, category: "external", fp: own.sha256, md5: remote.md5, modified: remote.modifiedTime };
    await this.#drive.update(s.id, { appProperties: this.#tags(state, next, own.sha256) }).catch(() => undefined);
    if (!state.tombstones.includes(key)) state.tombstones.push(key);
    this.#remember(state, { key, title: entry.title, course: entry.folder[1] ?? "", courseId: entry.courseId, at: this.#now().toISOString(), reason: "replaced" });
    this.#notice(`드라이브에서 고친 '${entry.name}'${josa(entry.name, "을", "를")} 직접 추가한 자료 '${own.title}'로 가져왔습니다. 앱의 원래 자료도 그대로 있습니다.`);
  }

  async #removedInDrive(state: SyncState, key: string, s: FileState, entry: LocalEntry | undefined, course: string) {
    const at = this.#now().toISOString(), title = entry?.title ?? s.name;
    const edit = entry?.edit;
    if (edit?.type === "memo") {
      const text = await this.#inbound.clearMemo(s.courseId, edit.weekId);
      this.#remember(state, { key, title, course, courseId: s.courseId, at, reason: "drive-deleted", memo: { weekId: edit.weekId, text } });
    } else if (edit?.type === "external") {
      const removed = await this.#inbound.removeExternal(s.courseId, edit.resourceId);
      this.#remember(state, { key, title, course, courseId: s.courseId, at, reason: "drive-deleted", ...(removed ? { entry: removed } : {}) });
    } else if (edit?.type === "assignment_ref" && this.#inbound.removeAssignmentFile) {
      const removed = await this.#inbound.removeAssignmentFile(s.courseId, edit.fileId);
      this.#remember(state, { key, title, course, courseId: s.courseId, at, reason: "drive-deleted", ...(removed ? { assignmentEntry: removed } : {}) });
    } else if (edit?.type === "assignment_submission") {
      if (!state.tombstones.includes(key)) state.tombstones.push(key);
      this.#remember(state, { key, title, course, courseId: s.courseId, at, reason: "drive-deleted" });
      this.#notice(`드라이브에서 지운 제출물 '${title}'${josa(title, "은", "는")} 앱의 제출 원본을 보존하고 드라이브에 다시 올리지 않습니다. 설정 › 구글 드라이브에서 되살릴 수 있습니다.`);
      return;
    } else {
      if (!state.tombstones.includes(key)) state.tombstones.push(key);
      this.#remember(state, { key, title, course, courseId: s.courseId, at, reason: "drive-deleted" });
    }
    this.#notice(`드라이브에서 지운 '${title}'${josa(title, "을", "를")} 앱에서도 뺐습니다. 설정 › 구글 드라이브에서 되살릴 수 있습니다.`);
  }

  /** Past the list's length a tombstone stays (the file is not uploaded again) but can no longer be restored from the list. */
  #remember(state: SyncState, removed: Removed) {
    state.removed = [removed, ...state.removed.filter((r) => r.key !== removed.key)].slice(0, MAX_REMOVED);
  }
}
