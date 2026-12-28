import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, lstatSync, mkdirSync, realpathSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, stat, writeFile } from "node:fs/promises";
import { basename, extname, isAbsolute, join, relative } from "node:path";
import { Readable } from "node:stream";
import { z } from "zod";
import {
  AccountKey,
  AppError,
  AssignmentFileOrigin,
  AssignmentFileRole,
  Id,
  UtcTimestamp,
  type AssignmentFileView,
  type AssignmentFolderView,
  type CollectionManifest,
  type IpcRequest,
  type IpcResponse,
} from "@learningxxx/contracts";
import type { AssetStore, CanvasClient } from "@learningxxx/collector";
import { EXTERNAL_TYPES, MAX_FILE_BYTES } from "./external-materials.ts";
import { fileComponent } from "./course-materials.ts";
import { htmlToText } from "./week-notes.ts";

/**
 * Per-course assignment directory (Single Source of Truth for assignment files).
 *
 * Uses the same content-addressed AssetStore (`originals/<aa>/<sha256><ext>`) and
 * per-account/per-course atomic JSON index pattern as ExternalMaterials and transcripts.
 * Each course has LMS assignment folders (matched live from the manifest) plus
 * student-created custom folders (for team projects, presentations, etc.), and every
 * file carries a role: `reference` (참고·자료), `draft` (AI 초안), or `submission` (제출물).
 */

export const ASSIGNMENT_ROOT_FOLDER = "과제";
export const ROLE_FOLDER_NAME: Record<AssignmentFileRole, string> = {
  reference: "참고·자료",
  draft: "AI 초안",
  submission: "제출물",
};
export const ARCHIVED_SUBMISSION_FOLDER = "이전 제출";

/** Extended study + assignment formats: documents, slides, sheets, HWP, images, ZIP, and code/data files. */
export const ASSIGNMENT_FILE_TYPES: Record<string, string> = {
  ...EXTERNAL_TYPES,
  html: "text/html",
  htm: "text/html",
  css: "text/css",
  json: "application/json",
  xml: "application/xml",
  yaml: "text/yaml",
  yml: "text/yaml",
  toml: "text/plain",
  ini: "text/plain",
  conf: "text/plain",
  tsv: "text/tab-separated-values",
  log: "text/plain",
  rtf: "application/rtf",
  svg: "image/svg+xml",
  heic: "image/heic",
  heif: "image/heif",
  avif: "image/avif",
  bmp: "image/bmp",
  tif: "image/tiff",
  tiff: "image/tiff",
  webarchive: "application/x-webarchive",
  tex: "text/x-tex",
  bib: "text/plain",
  py: "text/x-python",
  ipynb: "application/x-ipynb+json",
  sql: "text/x-sql",
  c: "text/x-c",
  h: "text/x-c",
  cpp: "text/x-c++",
  cc: "text/x-c++",
  hpp: "text/x-c++",
  java: "text/x-java",
  js: "text/javascript",
  mjs: "text/javascript",
  cjs: "text/javascript",
  ts: "text/typescript",
  tsx: "text/typescript",
  jsx: "text/javascript",
  go: "text/x-go",
  rs: "text/x-rust",
  kt: "text/x-kotlin",
  swift: "text/x-swift",
  php: "text/x-php",
  rb: "text/x-ruby",
  sh: "text/x-shellscript",
  r: "text/x-r",
  m: "text/plain",
};

export const TEXT_READABLE_EXTS = new Set([
  "txt", "md", "csv", "tsv", "json", "html", "htm", "css", "xml", "yaml", "yml", "toml", "ini", "conf", "log",
  "tex", "bib", "py", "ipynb", "sql", "c", "h", "cpp", "cc", "hpp", "java", "js", "mjs", "cjs", "ts", "tsx", "jsx",
  "go", "rs", "kt", "swift", "php", "rb", "sh", "r", "m", "svg",
]);

export const isSupportedAssignmentFile = (name: string): boolean => {
  const ext = extname(name).slice(1).toLowerCase();
  return ext in ASSIGNMENT_FILE_TYPES;
};

export const assignmentMimeOf = (name: string, fallback = "application/octet-stream"): string => {
  const ext = extname(name).slice(1).toLowerCase();
  return ASSIGNMENT_FILE_TYPES[ext] ?? fallback;
};

const MAX_PICK_FILES = 200;
const MAX_WALK_DEPTH = 6;
const MAX_DOWNLOAD_REDIRECTS = 3;

function fail(
  code: "NOT_FOUND" | "INVALID_REQUEST" | "RUN_ALREADY_ACTIVE" | "AUTH_REQUIRED" | "SCOPE_VIOLATION" | "MEDIA_UNREADABLE",
  message: string,
): never {
  throw Object.assign(new Error(message), { appError: AppError.parse({ code, message, retryable: false }) });
}

const CustomFolderSchema = z.object({
  id: Id,
  title: z.string().min(1).max(300),
  createdAt: UtcTimestamp,
  updatedAt: UtcTimestamp,
});
export type CustomAssignmentFolder = z.infer<typeof CustomFolderSchema>;

const StoredFileSchema = z.object({
  id: Id,
  folderId: Id,
  role: AssignmentFileRole,
  name: z.string().min(1).max(300),
  title: z.string().min(1).max(300),
  mediaType: z.string().min(1),
  bytes: z.number().int().positive(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  storageKey: z.string().min(1),
  origin: AssignmentFileOrigin,
  attempt: z.number().int().positive().optional(),
  submittedAt: z.string().optional(),
  archived: z.boolean().optional(),
  lmsAttachmentId: z.string().optional(),
  sourceKey: z.string().optional(),
  createdAt: UtcTimestamp,
  updatedAt: UtcTimestamp,
});
export type StoredAssignmentFile = z.infer<typeof StoredFileSchema>;

const IndexSchema = z.object({
  version: z.literal(1).default(1),
  folders: z.array(CustomFolderSchema).default([]),
  files: z.array(StoredFileSchema).default([]),
});
type CourseIndex = z.infer<typeof IndexSchema>;

interface ChosenFile {
  path: string;
  name: string;
  relativePath: string;
  bytes: number;
  ext: string;
}

export interface AssignmentDirectoryOptions {
  /** `<userData>/data/assignment-files` */
  root: string;
  /** `<userData>/data/library` — where AssetStore writes `originals/...`. */
  libraryRoot: string;
  accountKey: () => string | undefined;
  store: AssetStore;
  manifest: (courseId: string) => Promise<CollectionManifest | undefined>;
  courses: () => Promise<Array<{ id: string }>>;
  canvasClient?: () => CanvasClient;
  fetch?: typeof globalThis.fetch;
  choosePaths: (mode: "files" | "folder") => Promise<string[] | undefined>;
  show: (path: string, how: "open" | "reveal") => Promise<void>;
  onChanged?: (courseId: string) => void;
  newId?: () => string;
  now?: () => Date;
}

const utc = (d: Date) => d.toISOString().replace(/\.\d{3}Z$/, "Z");
const inside = (root: string, target: string) => {
  const rel = relative(root, target);
  return rel !== ".." && !rel.startsWith("../") && !isAbsolute(rel);
};
const norm = (s: string) => s.normalize("NFC").trim().toLocaleLowerCase();
const isQuizItem = (item: CollectionManifest["items"][number]) => /^quiz:/i.test(item.resource.sourceId);

/** Raw Canvas submission attachment shape from `assignments?include[]=submission`. */
interface CanvasSubmissionAttachment {
  id: string;
  displayName: string;
  filename: string;
  url: string;
  contentType: string;
  size: number | null;
}
interface CanvasSubmissionRecord {
  assignmentSourceId: string;
  workflowState: string;
  attempt: number | null;
  submittedAt: string | null;
  submissionType: string | null;
  body: string | null;
  url: string | null;
  attachments: CanvasSubmissionAttachment[];
}

function parseCanvasSubmission(rawAssignment: unknown): CanvasSubmissionRecord | undefined {
  if (!rawAssignment || typeof rawAssignment !== "object" || Array.isArray(rawAssignment)) return undefined;
  const a = rawAssignment as Record<string, unknown>;
  const id = a.id !== undefined && a.id !== null ? String(a.id) : "";
  if (!/^\d{1,20}$/.test(id)) return undefined;
  if (Array.isArray(a.submission_types) && a.submission_types.length === 1 && a.submission_types[0] === "online_quiz") return undefined;
  const s = a.submission && typeof a.submission === "object" && !Array.isArray(a.submission)
    ? (a.submission as Record<string, unknown>)
    : undefined;
  if (!s) return undefined;
  const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
  const rawAtts = Array.isArray(s.attachments) ? s.attachments : [];
  const attachments: CanvasSubmissionAttachment[] = [];
  for (const raw of rawAtts) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) continue;
    const f = raw as Record<string, unknown>;
    const attId = f.id !== undefined && f.id !== null ? String(f.id) : "";
    const url = str(f.url);
    const displayName = str(f.display_name) ?? str(f.filename) ?? "제출파일";
    const filename = str(f.filename) ?? displayName;
    if (attId && url) {
      attachments.push({
        id: attId,
        displayName,
        filename,
        url,
        contentType: str(f["content-type"]) ?? str(f.content_type) ?? "application/octet-stream",
        size: typeof f.size === "number" && Number.isFinite(f.size) && f.size > 0 ? f.size : null,
      });
    }
  }
  return {
    assignmentSourceId: id,
    workflowState: str(s.workflow_state) ?? "unsubmitted",
    attempt: typeof s.attempt === "number" && Number.isInteger(s.attempt) && s.attempt > 0 ? s.attempt : null,
    submittedAt: str(s.submitted_at),
    submissionType: str(s.submission_type),
    body: typeof s.body === "string" && s.body.trim() ? s.body : null,
    url: str(s.url),
    attachments,
  };
}

function bytesStream(bytes: Uint8Array): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(bytes);
      controller.close();
    },
  });
}

function sanitizeFileName(name: string, fallbackExt = ""): string {
  const cleaned = basename(name).normalize("NFC").replace(/[/\\:\0]/g, "_").trim().slice(0, 240);
  if (!cleaned || cleaned === "." || cleaned === "..") return `파일${fallbackExt}`;
  return cleaned;
}

export class AssignmentDirectory {
  readonly #o: AssignmentDirectoryOptions;
  #plan: { id: string; files: Map<string, ChosenFile> } | undefined;
  #busy = false;
  #writes: Promise<unknown> = Promise.resolve();
  #syncing = false;

  constructor(options: AssignmentDirectoryOptions) {
    this.#o = options;
    mkdirSync(options.root, { recursive: true, mode: 0o700 });
  }

  #id(): string { return (this.#o.newId ?? randomUUID)(); }
  #now(): Date { return (this.#o.now ?? (() => new Date()))(); }

  #file(courseId: string): { key: string; file: string } {
    const key = this.#o.accountKey();
    if (!key) fail("AUTH_REQUIRED", "학교 자료를 먼저 수집해 계정을 확인하세요.");
    return { key, file: join(this.#o.root, AccountKey.parse(key), `${Id.parse(courseId)}.json`) };
  }

  async #requireManifest(courseId: string): Promise<{ key: string; manifest: CollectionManifest }> {
    const key = this.#o.accountKey();
    if (!key) fail("AUTH_REQUIRED", "학교 자료를 먼저 수집해 계정을 확인하세요.");
    const manifest = await this.#o.manifest(courseId);
    if (!manifest || manifest.course.id !== courseId || manifest.course.accountKey !== key || this.#o.accountKey() !== key) {
      fail("SCOPE_VIOLATION", "현재 계정의 과목 자료를 먼저 수집하세요.");
    }
    return { key, manifest };
  }

  async #read(file: string): Promise<CourseIndex> {
    try {
      const raw = JSON.parse(await readFile(file, "utf8")) as unknown;
      return IndexSchema.parse(raw);
    } catch (error) {
      if ((error as NodeJS.ErrnoException)?.code === "ENOENT") return { version: 1, folders: [], files: [] };
      fail("INVALID_REQUEST", "과제 디렉토리 기록을 읽지 못했습니다. 기존 파일을 보존했습니다.");
    }
  }

  #update(courseId: string, change: (index: CourseIndex) => Promise<CourseIndex> | CourseIndex): Promise<CourseIndex> {
    const work = this.#writes.catch(() => undefined).then(async () => {
      const { key, file } = this.#file(courseId);
      const next = await change(await this.#read(file));
      if (this.#o.accountKey() !== key) fail("SCOPE_VIOLATION", "계정이 바뀌었습니다. 저장하지 않았습니다.");
      await mkdir(join(file, ".."), { recursive: true, mode: 0o700 });
      const temp = `${file}.${process.pid}.${randomUUID()}.tmp`;
      await writeFile(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
      await rename(temp, file);
      return next;
    });
    this.#writes = work;
    return work;
  }

  #lmsFolders(manifest: CollectionManifest): Map<string, { id: string; title: string; dueAt: string | null; updatedAt: string }> {
    const map = new Map<string, { id: string; title: string; dueAt: string | null; updatedAt: string }>();
    for (const item of manifest.items) {
      if (item.resource.kind !== "assignment" || isQuizItem(item)) continue;
      map.set(item.resource.id, {
        id: item.resource.id,
        title: item.resource.title,
        dueAt: item.assignment?.dueAt ?? null,
        updatedAt: item.resource.updatedAt,
      });
    }
    return map;
  }

  #buildViews(courseId: string, manifest: CollectionManifest, index: CourseIndex): { folders: AssignmentFolderView[]; files: AssignmentFileView[] } {
    const lms = this.#lmsFolders(manifest);
    const counts = new Map<string, { total: number; reference: number; draft: number; submission: number }>();
    const bump = (folderId: string, role: AssignmentFileRole) => {
      const c = counts.get(folderId) ?? { total: 0, reference: 0, draft: 0, submission: 0 };
      c.total += 1;
      c[role] += 1;
      counts.set(folderId, c);
    };
    for (const f of index.files) bump(f.folderId, f.role);

    const folders: AssignmentFolderView[] = [];
    for (const item of lms.values()) {
      const c = counts.get(item.id) ?? { total: 0, reference: 0, draft: 0, submission: 0 };
      folders.push({
        id: item.id, courseId, kind: "lms", title: item.title, dueAt: item.dueAt,
        fileCount: c.total, referenceCount: c.reference, draftCount: c.draft, submissionCount: c.submission,
        createdAt: item.updatedAt, updatedAt: item.updatedAt,
      });
    }
    for (const custom of index.folders) {
      const c = counts.get(custom.id) ?? { total: 0, reference: 0, draft: 0, submission: 0 };
      folders.push({
        id: custom.id, courseId, kind: "custom", title: custom.title, dueAt: null,
        fileCount: c.total, referenceCount: c.reference, draftCount: c.draft, submissionCount: c.submission,
        createdAt: custom.createdAt, updatedAt: custom.updatedAt,
      });
    }
    const validFolderIds = new Set(folders.map((f) => f.id));
    const files: AssignmentFileView[] = index.files
      .filter((f) => validFolderIds.has(f.folderId))
      .map(({ storageKey: _k, lmsAttachmentId: _a, sourceKey: _s, ...view }) => ({ ...view, courseId }));
    return { folders, files };
  }

  async list(courseId: string): Promise<IpcResponse<"assignment.files">> {
    const { manifest } = await this.#requireManifest(courseId);
    const index = await this.#read(this.#file(courseId).file);
    return this.#buildViews(courseId, manifest, index);
  }

  /** Host-internal snapshot for Drive projection, CourseWorkspace, and AssignmentSources. */
  async raw(courseId: string): Promise<{ folders: Map<string, { id: string; kind: "lms" | "custom"; title: string }>; files: StoredAssignmentFile[] }> {
    const { manifest } = await this.#requireManifest(courseId);
    const index = await this.#read(this.#file(courseId).file);
    const folders = new Map<string, { id: string; kind: "lms" | "custom"; title: string }>();
    for (const l of this.#lmsFolders(manifest).values()) folders.set(l.id, { id: l.id, kind: "lms", title: l.title });
    for (const c of index.folders) if (!folders.has(c.id)) folders.set(c.id, { id: c.id, kind: "custom", title: c.title });
    return { folders, files: index.files.filter((f) => folders.has(f.folderId)) };
  }

  async createFolder(courseId: string, rawTitle: string): Promise<IpcResponse<"assignment.createFolder">> {
    const title = rawTitle.normalize("NFC").trim().slice(0, 200);
    if (!title) fail("INVALID_REQUEST", "과제 폴더 이름을 입력해 주세요.");
    const { manifest } = await this.#requireManifest(courseId);
    const lms = this.#lmsFolders(manifest);
    const now = utc(this.#now());
    let created: CustomAssignmentFolder | undefined;
    await this.#update(courseId, (index) => {
      const targetKey = norm(fileComponent(title));
      for (const l of lms.values()) if (norm(fileComponent(l.title)) === targetKey) fail("INVALID_REQUEST", "같은 이름의 LMS 과제가 이미 있습니다.");
      for (const c of index.folders) if (norm(fileComponent(c.title)) === targetKey) fail("INVALID_REQUEST", "같은 이름의 과제 폴더가 이미 있습니다.");
      created = { id: this.#id(), title, createdAt: now, updatedAt: now };
      return { ...index, folders: [...index.folders, created] };
    });
    this.#o.onChanged?.(courseId);
    return {
      folder: {
        id: created!.id, courseId, kind: "custom", title: created!.title, dueAt: null,
        fileCount: 0, referenceCount: 0, draftCount: 0, submissionCount: 0,
        createdAt: created!.createdAt, updatedAt: created!.updatedAt,
      },
    };
  }

  async renameFolder(courseId: string, folderId: string, rawTitle: string): Promise<IpcResponse<"assignment.renameFolder">> {
    const title = rawTitle.normalize("NFC").trim().slice(0, 200);
    if (!title) fail("INVALID_REQUEST", "새 폴더 이름을 입력해 주세요.");
    const { manifest } = await this.#requireManifest(courseId);
    const lms = this.#lmsFolders(manifest);
    if (lms.has(folderId)) fail("INVALID_REQUEST", "LMS 과제 폴더 이름은 변경할 수 없습니다.");
    const now = utc(this.#now());
    let updated: CustomAssignmentFolder | undefined;
    const nextIndex = await this.#update(courseId, (index) => {
      const existing = index.folders.find((f) => f.id === folderId);
      if (!existing) fail("NOT_FOUND", "직접 만든 과제 폴더를 찾지 못했습니다.");
      const targetKey = norm(fileComponent(title));
      for (const l of lms.values()) if (norm(fileComponent(l.title)) === targetKey) fail("INVALID_REQUEST", "같은 이름의 LMS 과제가 이미 있습니다.");
      for (const c of index.folders) if (c.id !== folderId && norm(fileComponent(c.title)) === targetKey) fail("INVALID_REQUEST", "같은 이름의 과제 폴더가 이미 있습니다.");
      updated = { ...existing, title, updatedAt: now };
      return { ...index, folders: index.folders.map((f) => (f.id === folderId ? updated! : f)) };
    });
    this.#o.onChanged?.(courseId);
    const view = this.#buildViews(courseId, manifest, nextIndex).folders.find((f) => f.id === folderId)!;
    return { folder: view };
  }

  async deleteFolder(courseId: string, folderId: string): Promise<IpcResponse<"assignment.deleteFolder">> {
    const { manifest } = await this.#requireManifest(courseId);
    if (this.#lmsFolders(manifest).has(folderId)) fail("INVALID_REQUEST", "LMS 과제 폴더는 삭제할 수 없습니다.");
    let found = false;
    await this.#update(courseId, (index) => {
      if (!index.folders.some((f) => f.id === folderId)) return index;
      found = true;
      return {
        ...index,
        folders: index.folders.filter((f) => f.id !== folderId),
        files: index.files.filter((f) => f.folderId !== folderId),
      };
    });
    if (!found) fail("NOT_FOUND", "삭제할 과제 폴더를 찾지 못했습니다.");
    this.#o.onChanged?.(courseId);
    return {};
  }

  /** Picks individual files or recursively scans a chosen folder; originals are only read. */
  async choose(mode: "files" | "folder"): Promise<IpcResponse<"assignment.chooseFiles">> {
    if (this.#busy) fail("RUN_ALREADY_ACTIVE", "과제 파일을 선택하는 중입니다.");
    this.#busy = true;
    try {
      const picked = await this.#o.choosePaths(mode);
      if (!picked?.length) return { files: [] };
      const discovered: Array<{ fullPath: string; relativePath: string }> = [];
      const walk = async (dir: string, base: string, depth: number) => {
        if (depth > MAX_WALK_DEPTH || discovered.length >= MAX_PICK_FILES) return;
        const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
        entries.sort((a, b) => a.name.localeCompare(b.name, "ko"));
        for (const entry of entries) {
          if (discovered.length >= MAX_PICK_FILES) break;
          if (entry.name.startsWith(".") || entry.name === "node_modules" || entry.name === "__pycache__") continue;
          const full = join(dir, entry.name);
          const rel = base ? `${base}/${entry.name}` : entry.name;
          if (entry.isSymbolicLink()) continue;
          if (entry.isDirectory()) await walk(full, rel, depth + 1);
          else if (entry.isFile()) discovered.push({ fullPath: full, relativePath: rel });
        }
      };
      for (const p of picked) {
        if (discovered.length >= MAX_PICK_FILES) break;
        const st = await lstat(p).catch(() => undefined);
        if (!st || st.isSymbolicLink()) continue;
        if (st.isDirectory()) await walk(p, basename(p), 0);
        else if (st.isFile()) discovered.push({ fullPath: p, relativePath: basename(p) });
      }
      if (!discovered.length) return { files: [] };

      const files = new Map<string, ChosenFile>();
      const out: IpcResponse<"assignment.chooseFiles">["files"] = [];
      for (const item of discovered.slice(0, MAX_PICK_FILES)) {
        const id = this.#id();
        const name = sanitizeFileName(basename(item.fullPath));
        const ext = extname(name).slice(1).toLowerCase();
        const st = await lstat(item.fullPath).catch(() => undefined);
        const problem = !st?.isFile()
          ? "일반 파일이 아닙니다"
          : !(ext in ASSIGNMENT_FILE_TYPES)
            ? "지원하지 않는 형식입니다(PDF·문서·표·한글·이미지·코드 등)"
            : st.size === 0
              ? "빈 파일입니다"
              : st.size > MAX_FILE_BYTES
                ? "300MB보다 큰 파일입니다"
                : undefined;
        out.push({ id, name, relativePath: item.relativePath.normalize("NFC"), bytes: st?.size ?? 0, ...(problem ? { problem } : {}) });
        if (!problem && st) files.set(id, { path: await realpath(item.fullPath), name, relativePath: item.relativePath, bytes: st.size, ext });
      }
      const planId = files.size ? this.#id() : undefined;
      this.#plan = planId ? { id: planId, files } : undefined;
      return { ...(planId ? { planId } : {}), files: out };
    } finally {
      this.#busy = false;
    }
  }

  /** Copies files from the active choose plan into the course's assignment directory. */
  async importChosen(request: IpcRequest<"assignment.importFiles">): Promise<IpcResponse<"assignment.importFiles">> {
    const plan = this.#plan;
    if (!plan || plan.id !== request.planId) fail("NOT_FOUND", "파일을 다시 골라 주세요.");
    const { key, manifest } = await this.#requireManifest(request.courseId);
    const lms = this.#lmsFolders(manifest);
    const existingIndex = await this.#read(this.#file(request.courseId).file);
    const validFolders = new Set([...lms.keys(), ...existingIndex.folders.map((f) => f.id)]);
    for (const item of request.items) {
      if (!validFolders.has(item.folderId)) fail("INVALID_REQUEST", "이 과목에 없는 과제 폴더입니다.");
    }
    this.#plan = undefined;
    const now = utc(this.#now());
    const added: StoredAssignmentFile[] = [];
    let skipped = 0;
    const failed: Array<{ id: string; message: string }> = [];

    for (const item of request.items) {
      const chosen = plan.files.get(item.id);
      if (!chosen) { failed.push({ id: item.id, message: "선택 목록에 없는 파일입니다." }); continue; }
      try {
        const st = await lstat(chosen.path);
        if (!st.isFile() || st.size !== chosen.bytes) throw new Error("파일이 바뀌어 가져오지 않았습니다.");
        const stored = await this.#o.store.put(
          Readable.toWeb(createReadStream(chosen.path)) as ReadableStream<Uint8Array>,
          { expectedBytes: chosen.bytes, extension: chosen.ext },
        );
        if (this.#o.accountKey() !== key) fail("SCOPE_VIOLATION", "계정이 바뀌었습니다.");
        const dup = existingIndex.files.some((f) => f.folderId === item.folderId && f.role === item.role && f.sha256 === stored.sha256)
          || added.some((f) => f.folderId === item.folderId && f.role === item.role && f.sha256 === stored.sha256);
        if (dup) { skipped += 1; continue; }
        added.push({
          id: this.#id(),
          folderId: item.folderId,
          role: item.role,
          name: chosen.name,
          title: (item.title?.trim() || chosen.name).slice(0, 300),
          mediaType: ASSIGNMENT_FILE_TYPES[chosen.ext] ?? "application/octet-stream",
          bytes: stored.bytes,
          sha256: stored.sha256,
          storageKey: stored.storageKey,
          origin: "student",
          createdAt: now,
          updatedAt: now,
        });
      } catch (error) {
        failed.push({ id: item.id, message: (error as Error).message || "파일을 읽지 못했습니다." });
      }
    }
    if (added.length) {
      await this.#update(request.courseId, (index) => ({ ...index, files: [...index.files, ...added] }));
      this.#o.onChanged?.(request.courseId);
    }
    return { added: added.length, skipped, failed };
  }

  /** Direct import from a verified local host path (used by CLI/migrations/Drive/tests). */
  async importLocalFile(input: {
    courseId: string;
    folderId: string;
    role: AssignmentFileRole;
    path: string;
    name?: string | undefined;
    title?: string | undefined;
    origin?: AssignmentFileOrigin | undefined;
  }): Promise<{ entry: StoredAssignmentFile; duplicate: boolean }> {
    const { key, manifest } = await this.#requireManifest(input.courseId);
    const st = await lstat(input.path);
    if (!st.isFile() || st.isSymbolicLink() || st.size === 0 || st.size > MAX_FILE_BYTES) {
      fail("INVALID_REQUEST", "비어 있거나 300MB보다 큰 파일입니다.");
    }
    const name = sanitizeFileName(input.name ?? basename(input.path));
    const ext = extname(name).slice(1).toLowerCase();
    if (!(ext in ASSIGNMENT_FILE_TYPES)) fail("INVALID_REQUEST", "지원하지 않는 형식입니다.");
    const current = await this.#read(this.#file(input.courseId).file);
    const lms = this.#lmsFolders(manifest);
    if (!lms.has(input.folderId) && !current.folders.some((f) => f.id === input.folderId)) {
      fail("NOT_FOUND", "과제 폴더를 찾지 못했습니다.");
    }
    const stored = await this.#o.store.put(
      Readable.toWeb(createReadStream(input.path)) as ReadableStream<Uint8Array>,
      { expectedBytes: st.size, extension: ext },
    );
    if (this.#o.accountKey() !== key) fail("SCOPE_VIOLATION", "계정이 바뀌었습니다.");
    const existing = current.files.find((f) => f.folderId === input.folderId && f.role === input.role && f.sha256 === stored.sha256);
    if (existing) return { entry: existing, duplicate: true };
    const now = utc(this.#now());
    const entry: StoredAssignmentFile = {
      id: this.#id(),
      folderId: input.folderId,
      role: input.role,
      name,
      title: (input.title?.trim() || name).slice(0, 300),
      mediaType: ASSIGNMENT_FILE_TYPES[ext] ?? "application/octet-stream",
      bytes: stored.bytes,
      sha256: stored.sha256,
      storageKey: stored.storageKey,
      origin: input.origin ?? "student",
      createdAt: now,
      updatedAt: now,
    };
    await this.#update(input.courseId, (index) => ({ ...index, files: [...index.files, entry] }));
    this.#o.onChanged?.(input.courseId);
    return { entry, duplicate: false };
  }

  async changeFile(request: IpcRequest<"assignment.changeFile">): Promise<IpcResponse<"assignment.changeFile">> {
    const { manifest } = await this.#requireManifest(request.courseId);
    const lms = this.#lmsFolders(manifest);
    let found = false;
    await this.#update(request.courseId, (index) => {
      const target = index.files.find((f) => f.id === request.fileId);
      if (!target) return index;
      found = true;
      if (request.remove) return { ...index, files: index.files.filter((f) => f.id !== request.fileId) };
      if (request.folderId && !lms.has(request.folderId) && !index.folders.some((f) => f.id === request.folderId)) {
        fail("INVALID_REQUEST", "이 과목에 없는 과제 폴더입니다.");
      }
      const ext = extname(target.name);
      const renamed = request.name === undefined ? target.name : sanitizeFileName(request.name.toLowerCase().endsWith(ext.toLowerCase()) ? request.name : `${request.name}${ext}`);
      const title = (request.title ?? (request.name === undefined ? target.title : renamed)).normalize("NFC").trim().slice(0, 300);
      if (!title) fail("INVALID_REQUEST", "파일 이름을 입력해 주세요.");
      const next: StoredAssignmentFile = {
        ...target,
        name: renamed,
        folderId: request.folderId ?? target.folderId,
        role: request.role ?? target.role,
        title,
        updatedAt: utc(this.#now()),
      };
      return { ...index, files: index.files.map((f) => (f.id === request.fileId ? next : f)) };
    });
    if (!found) fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
    this.#o.onChanged?.(request.courseId);
    return {};
  }

  /** Resolves and integrity-verifies one stored file for reading or opening. */
  async resolveStoredFile(courseId: string, fileId: string): Promise<{ entry: StoredAssignmentFile; path: string }> {
    await this.#requireManifest(courseId);
    const index = await this.#read(this.#file(courseId).file);
    const entry = index.files.find((f) => f.id === fileId);
    if (!entry) fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
    const full = join(this.#o.libraryRoot, entry.storageKey);
    if (!existsSync(full) || lstatSync(full).isSymbolicLink() || !inside(realpathSync(this.#o.libraryRoot), realpathSync(full))) {
      fail("MEDIA_UNREADABLE", "저장된 원본 파일을 찾을 수 없습니다.");
    }
    if (!(await this.#o.store.verify(entry.storageKey, entry.sha256))) {
      fail("MEDIA_UNREADABLE", "저장된 원본 파일이 손상되었습니다.");
    }
    return { entry, path: full };
  }

  async readFileBytes(courseId: string, fileId: string): Promise<IpcResponse<"assignment.readFile">> {
    const { entry, path } = await this.resolveStoredFile(courseId, fileId);
    const bytes = new Uint8Array(await readFile(path));
    return { mediaType: entry.mediaType, bytes };
  }

  async openFile(courseId: string, fileId: string, how: "open" | "reveal"): Promise<IpcResponse<"assignment.openFile">> {
    const { entry, path } = await this.resolveStoredFile(courseId, fileId);
    const cacheDir = join(this.#o.root, "open-cache", entry.id);
    await mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const readablePath = join(cacheDir, sanitizeFileName(entry.name));
    let needsCopy = true;
    try {
      const st = await lstat(readablePath);
      if (st.isFile() && !st.isSymbolicLink() && st.size === entry.bytes) {
        const currentHash = createHash("sha256").update(await readFile(readablePath)).digest("hex");
        if (currentHash === entry.sha256) needsCopy = false;
      }
    } catch { /* create fresh copy */ }
    if (needsCopy) {
      const tmp = `${readablePath}.${randomUUID()}.tmp`;
      await copyFile(path, tmp);
      await rename(tmp, readablePath);
    }
    if (!inside(realpathSync(this.#o.root), realpathSync(readablePath))) fail("SCOPE_VIOLATION", "열기 경로 경계가 바뀌었습니다.");
    await this.#o.show(readablePath, how);
    return {};
  }

  /**
   * Upserts a generated AI draft (HTML/PDF) or slide deck (PPTX/PDF) into `AI 초안/`.
   * Keeps one live entry per `sourceKey` while preserving previous drafts in AssignmentWorkspaces.
   */
  async upsertGenerated(input: {
    courseId: string;
    folderId: string;
    sourceKey: string;
    name: string;
    title: string;
    mediaType: string;
    origin: "ai_draft" | "ai_slides";
    path?: string | undefined;
    bytes?: Uint8Array | undefined;
    createdAt?: string | undefined;
  }): Promise<StoredAssignmentFile | undefined> {
    const { key, manifest } = await this.#requireManifest(input.courseId);
    const lms = this.#lmsFolders(manifest);
    const current = await this.#read(this.#file(input.courseId).file);
    if (!lms.has(input.folderId) && !current.folders.some((f) => f.id === input.folderId)) return undefined;
    const name = sanitizeFileName(input.name);
    const ext = extname(name).slice(1).toLowerCase();
    let stored;
    if (input.bytes) {
      if (!input.bytes.byteLength || input.bytes.byteLength > MAX_FILE_BYTES) return undefined;
      stored = await this.#o.store.put(bytesStream(input.bytes), { expectedBytes: input.bytes.byteLength, extension: ext });
    } else if (input.path) {
      const st = await stat(input.path).catch(() => undefined);
      if (!st?.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) return undefined;
      stored = await this.#o.store.put(
        Readable.toWeb(createReadStream(input.path)) as ReadableStream<Uint8Array>,
        { expectedBytes: st.size, extension: ext },
      );
    } else return undefined;
    if (this.#o.accountKey() !== key) return undefined;
    const now = input.createdAt ?? utc(this.#now());
    let saved: StoredAssignmentFile | undefined;
    let changed = false;
    await this.#update(input.courseId, (index) => {
      const existing = index.files.find((f) => f.sourceKey === input.sourceKey && f.folderId === input.folderId);
      if (existing && existing.sha256 === stored.sha256 && existing.name === name && existing.title === input.title) {
        saved = existing;
        return index;
      }
      changed = true;
      if (existing) {
        saved = {
          ...existing,
          name,
          title: input.title.slice(0, 300),
          mediaType: input.mediaType,
          bytes: stored.bytes,
          sha256: stored.sha256,
          storageKey: stored.storageKey,
          origin: input.origin,
          updatedAt: now,
        };
        return { ...index, files: index.files.map((f) => (f.id === existing.id ? saved! : f)) };
      }
      saved = {
        id: this.#id(),
        folderId: input.folderId,
        role: "draft",
        name,
        title: input.title.slice(0, 300),
        mediaType: input.mediaType,
        bytes: stored.bytes,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        origin: input.origin,
        sourceKey: input.sourceKey,
        createdAt: now,
        updatedAt: now,
      };
      return { ...index, files: [...index.files, saved] };
    });
    if (changed) this.#o.onChanged?.(input.courseId);
    return saved;
  }

  /** Records a file submitted directly from the app into `제출물/`, archiving earlier attempts. */
  async recordAppSubmission(input: {
    courseId: string;
    assignmentResourceId: string;
    fileName: string;
    mediaType: string;
    bytes: Uint8Array;
    attempt?: number | null | undefined;
    submittedAt?: string | null | undefined;
  }): Promise<StoredAssignmentFile | undefined> {
    const { key, manifest } = await this.#requireManifest(input.courseId);
    if (!this.#lmsFolders(manifest).has(input.assignmentResourceId)) return undefined;
    if (!input.bytes.byteLength || input.bytes.byteLength > MAX_FILE_BYTES) return undefined;
    const name = sanitizeFileName(input.fileName);
    const ext = extname(name).slice(1).toLowerCase();
    const stored = await this.#o.store.put(bytesStream(input.bytes), { expectedBytes: input.bytes.byteLength, extension: ext });
    if (this.#o.accountKey() !== key) return undefined;
    const now = utc(this.#now());
    const attempt = input.attempt ?? undefined;
    const submittedAt = input.submittedAt ?? now;
    const sourceKey = `app:${input.assignmentResourceId}:a${attempt ?? 0}:${stored.sha256.slice(0, 16)}`;
    let saved: StoredAssignmentFile | undefined;
    await this.#update(input.courseId, (index) => {
      const dup = index.files.find((f) => f.folderId === input.assignmentResourceId && f.role === "submission" && f.sha256 === stored.sha256 && (!attempt || f.attempt === attempt));
      if (dup) { saved = dup; return index; }
      const archived = index.files.map((f) => (
        f.folderId === input.assignmentResourceId && f.role === "submission" && !f.archived && (attempt === undefined || f.attempt !== attempt)
          ? { ...f, archived: true }
          : f
      ));
      saved = {
        id: this.#id(),
        folderId: input.assignmentResourceId,
        role: "submission",
        name,
        title: name,
        mediaType: input.mediaType || assignmentMimeOf(name),
        bytes: stored.bytes,
        sha256: stored.sha256,
        storageKey: stored.storageKey,
        origin: "app_submission",
        ...(attempt ? { attempt } : {}),
        submittedAt,
        archived: false,
        sourceKey,
        createdAt: now,
        updatedAt: now,
      };
      return { ...index, files: [...archived, saved] };
    });
    this.#o.onChanged?.(input.courseId);
    return saved;
  }

  /**
   * Downloads and archives the student's final LMS submissions (attachments + online text/URL)
   * across one course or every collected course. Never overwrites previous archived attempts.
   */
  async syncSubmissions(courseId?: string): Promise<IpcResponse<"assignment.syncSubmissions">> {
    if (this.#syncing) return { checked: 0, downloaded: 0, skipped: 0, errors: ["제출물 동기화가 이미 진행 중입니다."] };
    if (!this.#o.canvasClient) return { checked: 0, downloaded: 0, skipped: 0, errors: [] };
    const key = this.#o.accountKey();
    if (!key) fail("AUTH_REQUIRED", "학교 자료를 먼저 수집해 계정을 확인하세요.");
    this.#syncing = true;
    const result = { checked: 0, downloaded: 0, skipped: 0, errors: [] as string[] };
    try {
      const client = this.#o.canvasClient();
      const targetCourses = courseId ? [{ id: courseId }] : await this.#o.courses();
      for (const course of targetCourses) {
        if (this.#o.accountKey() !== key) break;
        const manifest = await this.#o.manifest(course.id).catch(() => undefined);
        if (!manifest || manifest.course.accountKey !== key) continue;
        const bySourceId = new Map<string, { resourceId: string; title: string }>();
        for (const item of manifest.items) {
          if (item.resource.kind !== "assignment" || isQuizItem(item)) continue;
          if (/^\d{1,20}$/.test(item.resource.sourceId)) {
            bySourceId.set(item.resource.sourceId, { resourceId: item.resource.id, title: item.resource.title });
          }
        }
        if (!bySourceId.size) continue;

        let rawAssignments: unknown[];
        try {
          rawAssignments = await client.getList(`/api/v1/courses/${manifest.course.sourceCourseId}/assignments?include[]=submission&per_page=100`);
        } catch (error) {
          result.errors.push(`${manifest.course.title}: ${(error as Error).message || "과제 제출 정보를 읽지 못했습니다."}`);
          continue;
        }
        if (this.#o.accountKey() !== key) break;

        let courseChanged = false;
        for (const raw of rawAssignments) {
          const rec = parseCanvasSubmission(raw);
          if (!rec) continue;
          const target = bySourceId.get(rec.assignmentSourceId);
          if (!target) continue;
          result.checked += 1;
          const hasSubmission = rec.attempt !== null || (rec.workflowState !== "unsubmitted" && (rec.attachments.length > 0 || !!rec.body || !!rec.url));
          if (!hasSubmission) { result.skipped += 1; continue; }

          const attempt = rec.attempt ?? 1;
          const submittedAt = rec.submittedAt ?? utc(this.#now());
          const index = await this.#read(this.#file(course.id).file);
          const newEntries: StoredAssignmentFile[] = [];
          const now = utc(this.#now());

          // 1. File upload attachments.
          for (const att of rec.attachments) {
            const sourceKey = `lms:${rec.assignmentSourceId}:att:${att.id}:a${attempt}`;
            const already = index.files.some((f) =>
              f.folderId === target.resourceId && f.role === "submission"
              && (f.sourceKey === sourceKey || (f.lmsAttachmentId === att.id && (f.attempt ?? 1) === attempt)));
            if (already) { result.skipped += 1; continue; }
            try {
              const downloaded = await this.#downloadAttachment(client, att);
              if (this.#o.accountKey() !== key) break;
              // If already recorded right after app submission with identical content & attempt, link lmsAttachmentId instead of duplicating.
              const sameContent = index.files.find((f) =>
                f.folderId === target.resourceId && f.role === "submission" && f.sha256 === downloaded.sha256 && (f.attempt ?? attempt) === attempt);
              if (sameContent) {
                await this.#update(course.id, (idx) => ({
                  ...idx,
                  files: idx.files.map((f) => (f.id === sameContent.id ? { ...f, lmsAttachmentId: att.id, sourceKey, submittedAt } : f)),
                }));
                result.skipped += 1;
                continue;
              }
              const name = sanitizeFileName(att.displayName || att.filename);
              newEntries.push({
                id: this.#id(),
                folderId: target.resourceId,
                role: "submission",
                name,
                title: name,
                mediaType: att.contentType || assignmentMimeOf(name),
                bytes: downloaded.bytes,
                sha256: downloaded.sha256,
                storageKey: downloaded.storageKey,
                origin: "lms_submission",
                attempt,
                submittedAt,
                archived: false,
                lmsAttachmentId: att.id,
                sourceKey,
                createdAt: now,
                updatedAt: now,
              });
              result.downloaded += 1;
            } catch (error) {
              result.errors.push(`${target.title} (${att.displayName}): ${(error as Error).message || "제출 파일을 받지 못했습니다."}`);
            }
          }

          // 2. Online text entry or URL submission (saved as Markdown).
          if (!rec.attachments.length && (rec.submissionType === "online_text_entry" || rec.submissionType === "online_url")) {
            const isUrl = rec.submissionType === "online_url";
            const contentText = isUrl ? (rec.url ?? "") : htmlToText(rec.body ?? "");
            if (contentText.trim()) {
              const sourceKey = `lms:${rec.assignmentSourceId}:${isUrl ? "url" : "text"}:a${attempt}`;
              const already = index.files.some((f) => f.folderId === target.resourceId && f.role === "submission" && f.sourceKey === sourceKey);
              if (already) {
                result.skipped += 1;
              } else {
                const md = [
                  `# ${target.title} — ${isUrl ? "제출 링크" : "제출 내용"}`,
                  "",
                  `- 제출 회차: ${attempt}회`,
                  `- 제출 시각: ${submittedAt}`,
                  `- 제출 형식: ${isUrl ? "URL 제출" : "온라인 텍스트"}`,
                  "",
                  contentText.trim(),
                  "",
                ].join("\n");
                const bytes = Buffer.from(md, "utf8");
                const stored = await this.#o.store.put(bytesStream(bytes), { expectedBytes: bytes.byteLength, extension: "md" });
                const fileName = isUrl ? "제출 링크.md" : "제출 내용.md";
                newEntries.push({
                  id: this.#id(),
                  folderId: target.resourceId,
                  role: "submission",
                  name: fileName,
                  title: fileName,
                  mediaType: "text/markdown",
                  bytes: stored.bytes,
                  sha256: stored.sha256,
                  storageKey: stored.storageKey,
                  origin: "lms_submission",
                  attempt,
                  submittedAt,
                  archived: false,
                  sourceKey,
                  createdAt: now,
                  updatedAt: now,
                });
                result.downloaded += 1;
              }
            }
          }

          if (newEntries.length) {
            await this.#update(course.id, (idx) => {
              // Archive older active submission files from earlier attempts so history is preserved.
              const existing = idx.files.map((f) => (
                f.folderId === target.resourceId && f.role === "submission" && !f.archived && (f.attempt ?? 0) < attempt
                  ? { ...f, archived: true }
                  : f
              ));
              return { ...idx, files: [...existing, ...newEntries] };
            });
            courseChanged = true;
          }
        }
        if (courseChanged) this.#o.onChanged?.(course.id);
      }
      return result;
    } finally {
      this.#syncing = false;
    }
  }

  async #downloadAttachment(client: CanvasClient, att: CanvasSubmissionAttachment) {
    let url: URL;
    try { url = new URL(att.url); } catch { throw new Error("잘못된 제출 파일 주소입니다."); }
    if (url.protocol !== "https:") throw new Error("안전하지 않은 파일 주소입니다.");
    const ext = extname(att.displayName || att.filename).slice(1).toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 8);
    if (url.origin === client.origin) {
      const { body } = await client.download(`${url.pathname}${url.search}`);
      return this.#o.store.put(body, { expectedBytes: att.size ?? undefined, extension: ext });
    }
    // Cross-origin pre-signed URL: never carry LMS credentials, enforce HTTPS hops only.
    const fetcher = this.#o.fetch ?? globalThis.fetch;
    let current = url;
    for (let hop = 0; hop <= MAX_DOWNLOAD_REDIRECTS; hop += 1) {
      if (current.protocol !== "https:") throw new Error("안전하지 않은 파일 주소입니다.");
      const response = await fetcher(current, { method: "GET", redirect: "manual" });
      const loc = response.headers.get("location");
      if (response.status >= 300 && response.status < 400 && loc) {
        await response.body?.cancel();
        current = new URL(loc, current);
        continue;
      }
      if (response.status === 200 && response.body) {
        return this.#o.store.put(response.body as ReadableStream<Uint8Array>, { expectedBytes: att.size ?? undefined, extension: ext });
      }
      await response.body?.cancel().catch(() => undefined);
      throw new Error(`파일을 받지 못했습니다(HTTP ${response.status}).`);
    }
    throw new Error("파일 주소 이동이 너무 많습니다.");
  }

  // --- Google Drive inbound sync helpers ---

  /** Finds an existing LMS or custom folder matching `folderName` (normalized), or creates a custom folder. */
  async ensureFolderForDrive(courseId: string, folderName: string): Promise<string> {
    const clean = folderName.normalize("NFC").trim().slice(0, 200) || "기타 과제";
    const { manifest } = await this.#requireManifest(courseId);
    const targetKey = norm(fileComponent(clean));
    for (const l of this.#lmsFolders(manifest).values()) {
      if (norm(fileComponent(l.title)) === targetKey) return l.id;
    }
    const current = await this.#read(this.#file(courseId).file);
    for (const c of current.folders) {
      if (norm(fileComponent(c.title)) === targetKey) return c.id;
    }
    const created = await this.createFolder(courseId, clean);
    return created.folder.id;
  }

  async importFromDrive(input: {
    courseId: string;
    folderTitle: string;
    role: AssignmentFileRole;
    path: string;
    name: string;
    title?: string | undefined;
    origin?: "drive_import" | "drive_edit" | undefined;
  }): Promise<StoredAssignmentFile> {
    const folderId = await this.ensureFolderForDrive(input.courseId, input.folderTitle);
    const { entry } = await this.importLocalFile({
      courseId: input.courseId,
      folderId,
      role: input.role,
      path: input.path,
      name: input.name,
      title: input.title,
      origin: input.origin ?? "drive_import",
    });
    return entry;
  }

  /** A file the student moved in Drive to another assignment folder, in this course or another: files it there with the role of its new subfolder. Submissions stay where they are. */
  async moveFromDrive(courseId: string, fileId: string, folderTitle: string, role: AssignmentFileRole, toCourseId: string = courseId): Promise<void> {
    await this.#requireManifest(courseId);
    const current = await this.#read(this.#file(courseId).file);
    const target = current.files.find((f) => f.id === fileId);
    if (!target) fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
    if (target.role === "submission" || role === "submission") fail("INVALID_REQUEST", "제출물은 드라이브에서 옮겨도 앱에서 옮기지 않습니다.");
    if (toCourseId !== courseId) return this.#moveToCourse(courseId, target, toCourseId, folderTitle, role);
    const folderId = await this.ensureFolderForDrive(courseId, folderTitle);
    if (folderId === target.folderId && role === target.role) return;
    await this.changeFile({ courseId, fileId, folderId, role });
  }

  /**
   * The same file moved in Drive to another course's assignment folder: the record goes to that course.
   * Stored bytes are shared by the account, so only the two course records change.
   * Files the app keeps in step with the LMS or an AI workspace (sourceKey, LMS attachment) stay in their course.
   */
  async #moveToCourse(courseId: string, file: StoredAssignmentFile, toCourseId: string, folderTitle: string, role: AssignmentFileRole): Promise<void> {
    if (file.sourceKey || file.lmsAttachmentId) fail("INVALID_REQUEST", "LMS나 AI 작업과 이어진 파일은 다른 과목으로 옮기지 않습니다.");
    await this.#requireManifest(toCourseId);
    const folderId = await this.ensureFolderForDrive(toCourseId, folderTitle);
    const moved: StoredAssignmentFile = { ...file, folderId, role, updatedAt: utc(this.#now()) };
    // Added to the new course first: a crash in between leaves two records, never none.
    await this.#update(toCourseId, (index) => (
      index.files.some((f) => f.id === file.id) ? index : { ...index, files: [...index.files, moved] }
    ));
    await this.#update(courseId, (index) => ({ ...index, files: index.files.filter((f) => f.id !== file.id) }));
    this.#o.onChanged?.(toCourseId);
    this.#o.onChanged?.(courseId);
  }

  async replaceFromDrive(courseId: string, fileId: string, path: string): Promise<StoredAssignmentFile> {
    const { key } = await this.#requireManifest(courseId);
    const st = await lstat(path);
    if (!st.isFile() || st.size === 0 || st.size > MAX_FILE_BYTES) fail("INVALID_REQUEST", "비어 있거나 300MB보다 큰 파일입니다.");
    const current = await this.#read(this.#file(courseId).file);
    const target = current.files.find((f) => f.id === fileId);
    if (!target) fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
    const ext = extname(target.name).slice(1).toLowerCase();
    const stored = await this.#o.store.put(
      Readable.toWeb(createReadStream(path)) as ReadableStream<Uint8Array>,
      { expectedBytes: st.size, extension: ext },
    );
    if (this.#o.accountKey() !== key) fail("SCOPE_VIOLATION", "계정이 바뀌었습니다.");
    let updated: StoredAssignmentFile | undefined;
    await this.#update(courseId, (index) => ({
      ...index,
      files: index.files.map((f) => {
        if (f.id !== fileId) return f;
        updated = {
          ...f,
          bytes: stored.bytes,
          sha256: stored.sha256,
          storageKey: stored.storageKey,
          origin: f.role === "draft" ? "drive_edit" : f.origin,
          updatedAt: utc(this.#now()),
        };
        return updated;
      }),
    }));
    this.#o.onChanged?.(courseId);
    return updated ?? fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
  }

  /** Protected edit (e.g., submission edited in Drive): keeps original untouched and imports a copy into `참고·자료/`. */
  async copyProtectedEditFromDrive(courseId: string, fileId: string, path: string, title: string): Promise<StoredAssignmentFile> {
    const { manifest } = await this.#requireManifest(courseId);
    const current = await this.#read(this.#file(courseId).file);
    const original = current.files.find((f) => f.id === fileId);
    if (!original) fail("NOT_FOUND", "과제 파일을 찾지 못했습니다.");
    const folderTitle = this.#lmsFolders(manifest).get(original.folderId)?.title
      ?? current.folders.find((f) => f.id === original.folderId)?.title
      ?? "과제";
    const ext = extname(original.name);
    const copyName = title.toLowerCase().endsWith(ext.toLowerCase()) ? title : `${title}${ext}`;
    return this.importFromDrive({
      courseId,
      folderTitle,
      role: "reference",
      path,
      name: copyName,
      title,
      origin: "drive_edit",
    });
  }

  async removeFromDrive(courseId: string, fileId: string): Promise<StoredAssignmentFile | undefined> {
    await this.#requireManifest(courseId);
    let removed: StoredAssignmentFile | undefined;
    await this.#update(courseId, (index) => {
      removed = index.files.find((f) => f.id === fileId);
      if (!removed) return index;
      return { ...index, files: index.files.filter((f) => f.id !== fileId) };
    });
    if (removed) this.#o.onChanged?.(courseId);
    return removed;
  }

  async reinstateFromDrive(courseId: string, entry: StoredAssignmentFile): Promise<void> {
    await this.#requireManifest(courseId);
    const parsed = StoredFileSchema.parse(entry);
    await this.#update(courseId, (index) => (
      index.files.some((f) => f.id === parsed.id) ? index : { ...index, files: [...index.files, parsed] }
    ));
    this.#o.onChanged?.(courseId);
  }

  /** Returns readable layout entries for CourseWorkspace snapshots (`course/과제/<과제명>/<역할>/<파일>`). */
  async workspaceEntries(courseId: string): Promise<Array<{
    id: string;
    folderId: string;
    folderTitle: string;
    role: AssignmentFileRole;
    archived: boolean;
    relativePath: string;
    name: string;
    title: string;
    mediaType: string;
    storageKey: string;
    sha256: string;
  }>> {
    const { folders, files } = await this.raw(courseId);
    const taken = new Set<string>();
    const out: Array<{
      id: string;
      folderId: string;
      folderTitle: string;
      role: AssignmentFileRole;
      archived: boolean;
      relativePath: string;
      name: string;
      title: string;
      mediaType: string;
      storageKey: string;
      sha256: string;
    }> = [];
    for (const f of files) {
      const folder = folders.get(f.folderId);
      if (!folder) continue;
      const folderDir = fileComponent(folder.title);
      const roleSegments = f.role === "submission" && f.archived
        ? [ROLE_FOLDER_NAME.submission, ARCHIVED_SUBMISSION_FOLDER]
        : [ROLE_FOLDER_NAME[f.role]];
      const dir = [ASSIGNMENT_ROOT_FOLDER, folderDir, ...roleSegments].join("/");
      const ext = extname(f.name);
      const base = fileComponent(ext ? f.name.slice(0, -ext.length) : f.name);
      let name = `${base}${ext}`;
      for (let n = 2; taken.has(`${dir}/${name}`.normalize("NFC").toLowerCase()); n += 1) name = `${base} (${n})${ext}`;
      taken.add(`${dir}/${name}`.normalize("NFC").toLowerCase());
      out.push({
        id: f.id,
        folderId: f.folderId,
        folderTitle: folder.title,
        role: f.role,
        archived: !!f.archived,
        relativePath: `${dir}/${name}`,
        name,
        title: f.title,
        mediaType: f.mediaType,
        storageKey: f.storageKey,
        sha256: f.sha256,
      });
    }
    return out;
  }
}
