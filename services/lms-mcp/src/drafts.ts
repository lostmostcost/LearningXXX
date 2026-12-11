import { cannotSubmit, cannotSubmitText, lateNote, readAssignment, submitFile, submitText, type CanvasHttp } from "../../../apps/desktop/host/src/assignment-submit.ts";
import type { DriveFile } from "./drive.ts";
import { LmsUnavailable } from "./monitor.ts";
import type { Change, CourseSnapshot } from "./snapshot.ts";
import { seoulTime } from "./server-files.ts";

/**
 * Assignment drafts and confirmed submissions (docs/specs/lms-remote-mcp.md, stage 3).
 *
 * Claude Duet writes a draft for an assignment the server has read and hands it
 * over with `assignment_save_draft`; the server keeps it and shows it in
 * `YOLO UNIV/서버/과제 초안.md`. Only `assignment_submit`, a tool marked
 * destructive so Duet asks the owner first, or a rule the owner registered
 * (rules.ts) sends a draft to the LMS. A draft is sent at most once, and an
 * assignment that already has a submission is not submitted again unless a
 * confirmed call says so.
 */

export const DRAFTS_FILE = "과제 초안.md";
export const SUBMISSIONS_FILE = "제출 기록.md";

/**
 * A file draft is kept as raw bytes in 1 MB parts (a Durable Object SQLite row holds up to 2 MB).
 * 20 MB keeps a base64 tool call under the 32 MiB Durable Object call limit.
 */
export const MAX_FILE_BYTES = 20_000_000;
export const MAX_TEXT = 200_000;
const MAX_DRAFTS = 50;
const MAX_LOG = 200;

export interface DraftInfo {
  id: string;
  courseId: string;
  course: string;
  assignmentId: string;
  assignment: string;
  dueAt?: string | undefined;
  kind: "text" | "file";
  /** For a file draft. */
  fileName?: string | undefined;
  bytes: number;
  note?: string | undefined;
  createdAt: string;
  submitted?: { at: string; attempt: number | null } | undefined;
}

/** `base64` is how drafts saved before the bytes moved to parts kept their file. */
interface DraftBody { text?: string; base64?: string; contentType?: string }

/** A file in the owner's Google Drive, read by the server (DriveSync.download). */
export interface DriveFileContent { name: string; mimeType: string; bytes: Uint8Array }

export interface SubmissionEntry {
  at: string;
  draftId: string;
  course: string;
  assignment: string;
  how: "확인 제출" | "규칙 제출";
  ruleId?: string;
  outcome: "제출함" | "실패" | "건너뜀";
  attempt?: number | null;
  message?: string;
}

/** A refusal or failure the owner should read; the MCP layer shows its message. */
export class DraftError extends Error {}

export interface DraftStore {
  getValue<T>(key: string): T | undefined;
  setValue(key: string, value: unknown): void;
  deleteValue(key: string): void;
  putBytes(key: string, bytes: Uint8Array): void;
  getBytes(key: string): Uint8Array | undefined;
  deleteBytes(key: string): void;
}

export type DraftFileInput =
  | { name: string; base64: string; contentType?: string | undefined }
  | { driveFileId: string; name?: string | undefined };

export interface DraftsOptions {
  store: DraftStore;
  courses: () => CourseSnapshot[];
  withLms: <T>(work: (http: CanvasHttp) => Promise<T>) => Promise<T>;
  record: (change: Change) => void;
  /** Reads a Drive file up to maxBytes; throws with a message the owner can read. */
  driveFile?: (id: string, maxBytes: number) => Promise<DriveFileContent>;
  now?: () => Date;
}

const TYPES: Record<string, string> = { pdf: "application/pdf", hwp: "application/x-hwp", hwpx: "application/hwp+zip", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", zip: "application/zip", txt: "text/plain", md: "text/markdown", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", c: "text/plain", cpp: "text/plain", py: "text/plain", java: "text/plain", sql: "text/plain" };

function decodeBase64(text: string): Uint8Array {
  try {
    const binary = atob(text.replace(/\s+/g, ""));
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new DraftError("file.base64를 읽지 못했습니다(base64가 아닙니다).");
  }
}

/** A Drive file id, also from a pasted drive.google.com link. */
function driveId(input: string): string {
  const text = input.trim();
  const id = text.match(/\/d\/([\w-]{10,})/)?.[1] ?? text.match(/[?&]id=([\w-]{10,})/)?.[1] ?? text;
  if (!/^[\w-]{10,200}$/.test(id)) throw new DraftError("file.driveFileId에 드라이브 파일 ID나 drive.google.com 링크를 주세요.");
  return id;
}

function safeName(name: string): string {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 120);
  if (!base || base === "." || base === ".." || !/\.[a-z0-9]{1,8}$/i.test(base)) throw new DraftError("file.name에 확장자가 있는 파일 이름을 주세요(예: 보고서.pdf).");
  return base;
}

const message = (error: unknown) =>
  error instanceof DraftError ? error.message
    : (error as { appError?: { message?: string } }).appError?.message ?? (error instanceof LmsUnavailable ? error.message : undefined);

export class Drafts {
  readonly #o: DraftsOptions;

  constructor(options: DraftsOptions) {
    this.#o = options;
  }

  #now(): Date {
    return this.#o.now?.() ?? new Date();
  }

  list(courseId?: string): DraftInfo[] {
    const all = this.#o.store.getValue<DraftInfo[]>("drafts") ?? [];
    return courseId ? all.filter((d) => d.courseId === courseId) : all;
  }

  log(): SubmissionEntry[] {
    return this.#o.store.getValue<SubmissionEntry[]>("submissions") ?? [];
  }

  #saveList(list: DraftInfo[]): void {
    this.#o.store.setValue("drafts", list);
  }

  async save(input: { courseId: string; assignmentId: string; text?: string | undefined; file?: DraftFileInput | undefined; note?: string | undefined }): Promise<DraftInfo> {
    const course = this.#o.courses().find((c) => c.id === input.courseId);
    const item = course?.items.find((i) => i.sourceRef === `assignment:${input.assignmentId}`);
    if (!course || !item) throw new DraftError("서버가 읽은 과제 중에 없습니다. lms_overview·lms_get의 courseId와 assignment:번호의 번호를 그대로 넣으세요(새 과제면 lms_collect_now 뒤에).");
    if ((input.text === undefined) === (input.file === undefined)) throw new DraftError("text와 file 중 하나만 주세요.");
    let body: DraftBody;
    let info: Pick<DraftInfo, "kind" | "fileName" | "bytes">;
    let fileBytes: Uint8Array | undefined;
    if (input.text !== undefined) {
      if (!input.text.trim()) throw new DraftError("text가 비어 있습니다.");
      if (input.text.length > MAX_TEXT) throw new DraftError(`text는 ${MAX_TEXT.toLocaleString()}자까지입니다.`);
      body = { text: input.text };
      info = { kind: "text", bytes: new TextEncoder().encode(input.text).byteLength };
    } else {
      const file = input.file!;
      let name: string;
      let bytes: Uint8Array;
      let contentType: string | undefined;
      if ("driveFileId" in file) {
        if (!this.#o.driveFile) throw new DraftError("서버에 구글 드라이브가 연결되어 있지 않습니다. 서버 주소 뒤에 /drive/connect로 연결하세요.");
        const id = driveId(file.driveFileId);
        let got: DriveFileContent;
        try { got = await this.#o.driveFile(id, MAX_FILE_BYTES); }
        catch (error) { throw new DraftError(error instanceof Error && error.message ? error.message : "드라이브 파일을 읽지 못했습니다."); }
        name = safeName(file.name?.trim() || got.name);
        bytes = got.bytes;
        contentType = got.mimeType;
      } else {
        name = safeName(file.name);
        bytes = decodeBase64(file.base64);
        contentType = file.contentType;
      }
      if (!bytes.byteLength) throw new DraftError("파일이 비어 있습니다.");
      if (bytes.byteLength > MAX_FILE_BYTES) throw new DraftError(`서버에 둘 수 있는 초안 파일은 ${MAX_FILE_BYTES / 1_000_000}MB까지입니다. 더 큰 파일은 Mac 앱에서 제출하세요.`);
      const ext = name.split(".").pop()!.toLowerCase();
      body = { contentType: contentType?.slice(0, 100) || TYPES[ext] || "application/octet-stream" };
      fileBytes = bytes;
      info = { kind: "file", fileName: name, bytes: bytes.byteLength };
    }
    const draft: DraftInfo = {
      id: crypto.randomUUID(),
      courseId: course.id,
      course: course.name,
      assignmentId: input.assignmentId,
      assignment: item.title,
      ...(item.dueAt ? { dueAt: item.dueAt } : {}),
      ...info,
      ...(input.note?.trim() ? { note: input.note.trim().slice(0, 1000) } : {}),
      createdAt: this.#now().toISOString(),
    };
    const list = [draft, ...this.list()];
    // Over the limit, the oldest drafts already handed in go first, then the oldest of all.
    while (list.length > MAX_DRAFTS) {
      const drop = [...list].reverse().find((d) => d.submitted) ?? list.at(-1)!;
      list.splice(list.indexOf(drop), 1);
      this.#o.store.deleteValue(`draft:${drop.id}`);
      this.#o.store.deleteBytes(`draft:${drop.id}`);
    }
    if (fileBytes) this.#o.store.putBytes(`draft:${draft.id}`, fileBytes);
    this.#o.store.setValue(`draft:${draft.id}`, body);
    this.#saveList(list);
    return draft;
  }

  /** The draft's text, for reading it back; a file draft gives its name only. */
  get(id: string): (DraftInfo & { text?: string }) | undefined {
    const draft = this.list().find((d) => d.id === id);
    if (!draft) return undefined;
    const body = this.#o.store.getValue<DraftBody>(`draft:${id}`);
    return { ...draft, ...(body?.text !== undefined ? { text: body.text } : {}) };
  }

  /** A line in 제출 기록 that submit() did not write itself (a rule that skipped a draft). */
  note(entry: Omit<SubmissionEntry, "at">): void {
    this.#o.store.setValue("submissions", [{ at: this.#now().toISOString(), ...entry }, ...this.log()].slice(0, MAX_LOG));
  }

  #fileBytes(id: string, body: DraftBody): Uint8Array {
    const bytes = body.base64 !== undefined ? decodeBase64(body.base64) : this.#o.store.getBytes(`draft:${id}`);
    if (!bytes?.byteLength) throw new DraftError("초안 파일을 서버에서 찾지 못했습니다. 초안을 다시 맡기세요.");
    return bytes;
  }

  async submit(id: string, options: { resubmit?: boolean; ruleId?: string } = {}): Promise<{ draft: DraftInfo; attempt: number | null; submittedAt: string | null; note?: string }> {
    const resubmit = options.resubmit === true;
    const how = options.ruleId ? "규칙 제출" as const : "확인 제출" as const;
    const draft = this.list().find((d) => d.id === id);
    const body = this.#o.store.getValue<DraftBody>(`draft:${id}`);
    if (!draft || !body) throw new DraftError("없는 초안입니다. assignment_drafts로 draftId를 확인하세요.");
    if (draft.submitted) throw new DraftError(`이 초안은 ${seoulTime(draft.submitted.at)}에 이미 제출했습니다. 다시 내려면 새 초안을 저장하세요.`);
    const now = this.#now();
    const entry = (outcome: SubmissionEntry["outcome"], extra: Partial<SubmissionEntry>) => {
      this.note({ draftId: id, course: draft.course, assignment: draft.assignment, how, ...(options.ruleId ? { ruleId: options.ruleId } : {}), outcome, ...extra });
    };
    try {
      const result = await this.#o.withLms(async (http) => {
        // Re-check inside the exclusive LMS lock so two concurrent submits of the same draft never both send.
        const currentDraft = this.list().find((d) => d.id === id);
        if (!currentDraft) throw new DraftError("없는 초안입니다. assignment_drafts로 draftId를 확인하세요.");
        if (currentDraft.submitted) throw new DraftError(`이 초안은 ${seoulTime(currentDraft.submitted.at)}에 이미 제출했습니다. 다시 내려면 새 초안을 저장하세요.`);
        const before = await readAssignment(http, currentDraft.courseId, currentDraft.assignmentId);
        const previous = before.submission.attempt ?? 0;
        if (previous > 0 && !resubmit) {
          throw new DraftError(`LMS에 이미 제출이 있습니다(${previous}번째${before.submission.submittedAt ? `, ${seoulTime(before.submission.submittedAt)}` : ""}). 다시 내야 한다면 소유자에게 확인받고 resubmit=true로 부르세요.`);
        }
        const problem = currentDraft.kind === "text" ? cannotSubmitText(before, now) : cannotSubmit(before, currentDraft.fileName!, now);
        if (problem) throw new DraftError(problem);
        const late = lateNote(before, now);
        const done = currentDraft.kind === "text"
          ? await submitText(http, { courseId: currentDraft.courseId, assignmentId: currentDraft.assignmentId, text: body.text ?? "", before, now })
          : await submitFile(http, { courseId: currentDraft.courseId, assignmentId: currentDraft.assignmentId, file: { name: currentDraft.fileName!, bytes: this.#fileBytes(id, body), contentType: body.contentType ?? "application/octet-stream" }, before, now });
        const submitted = { at: done.submittedAt ?? this.#now().toISOString(), attempt: done.attempt };
        this.#saveList(this.list().map((d) => (d.id === id ? { ...d, submitted } : d)));
        return { ...done, late, submitted };
      });
      entry("제출함", { attempt: result.attempt });
      this.#o.record({ courseId: draft.courseId, courseName: draft.course, kind: "submitted", ref: `assignment:${draft.assignmentId}`, title: draft.assignment, detail: `서버가 초안을 ${how === "규칙 제출" ? "자동 제출 규칙으로 " : ""}제출함${result.attempt ? ` (${result.attempt}번째)` : ""}` });
      return { draft: { ...draft, submitted: result.submitted }, attempt: result.attempt, submittedAt: result.submittedAt, ...(result.late ? { note: result.late } : {}) };
    } catch (error) {
      const why = message(error);
      // A refusal before anything was sent is not a failed submission.
      if (!(error instanceof DraftError) && !(error instanceof LmsUnavailable)) entry("실패", { message: why ?? "알 수 없는 오류" });
      throw new DraftError(why ?? "제출하지 못했습니다. 일부가 LMS에 갔을 수 있으니 lms_collect_now 뒤 lms_get으로 제출 상태를 확인하세요.");
    }
  }
}

const one = (s: string) => s.replace(/\s+/g, " ").trim();

/** `서버/과제 초안.md` and `서버/제출 기록.md`, for the owner and the Mac app. */
export function draftFiles(drafts: Drafts): DriveFile[] {
  const list = drafts.list();
  const out = [
    "# 과제 초안",
    "",
    "Claude가 서버에 맡긴 과제 초안입니다. 제출은 Claude에게 확인 제출(assignment_submit)을 부탁하거나, 등록한 자동 제출 규칙에 맞을 때만 합니다. 이 파일을 고쳐도 초안은 바뀌지 않습니다.",
    "",
  ];
  if (!list.length) out.push("아직 초안이 없습니다.");
  for (const d of list) {
    const full = drafts.get(d.id);
    out.push(`## ${one(d.course)} · ${one(d.assignment)}`, "");
    out.push(`- 상태: ${d.submitted ? `제출함 (${seoulTime(d.submitted.at)}${d.submitted.attempt ? `, ${d.submitted.attempt}번째` : ""})` : "제출 전"}`);
    if (d.dueAt) out.push(`- 마감: ${seoulTime(d.dueAt)}`);
    out.push(`- 맡긴 때: ${seoulTime(d.createdAt)} · 초안 번호 \`${d.id}\``);
    if (d.note) out.push(`- 메모: ${one(d.note)}`);
    if (d.kind === "file") out.push(`- 파일: ${d.fileName} (${Math.ceil(d.bytes / 1024)}KB)`, "");
    else out.push("", ...(full?.text ?? "").split("\n").map((l) => `> ${l}`), "");
  }
  const log = drafts.log();
  const record = ["# 제출 기록", "", "서버가 LMS에 낸 제출과 실패를 최근 것부터 적습니다.", ""];
  if (!log.length) record.push("아직 없습니다.");
  for (const e of log) record.push(`- ${seoulTime(e.at)} · ${e.how} · ${one(e.course)} · ${one(e.assignment)} · ${e.outcome}${e.attempt ? ` (${e.attempt}번째)` : ""}${e.message ? ` — ${one(e.message)}` : ""}`);
  return [
    { name: DRAFTS_FILE, mimeType: "text/markdown", text: `${out.join("\n").trimEnd()}\n` },
    { name: SUBMISSIONS_FILE, mimeType: "text/markdown", text: `${record.join("\n")}\n` },
  ];
}
