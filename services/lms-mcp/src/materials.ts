import { KHU_CANVAS_BASE_URL } from "@learningxxx/collector/canvas-client";
import { qualifiedCourseTitle } from "@learningxxx/contracts";
import { AuthExpiredError } from "./lms.ts";
import { QueryError } from "./queries.ts";
import type { Change, CourseSnapshot, MaterialRef } from "./snapshot.ts";

/**
 * Lecture files, triggered on demand by `lms_sync_materials` (docs/decisions/lms-remote-mcp.md).
 *
 * For each pending LearningX lecture file the Worker opens the original through
 * the official Commons viewer path, as the app's collector does. Then:
 * - when the app has not put it in Drive yet, it adds it to the course's week
 *   folder, tagged exactly as the app tags its own (`ya`/`yk`/`yf`), so the app
 *   takes the file over instead of uploading a second copy;
 * - when it is a PDF material the LMS still counts as not viewed, it sends the
 *   report the LMS document viewer sends on opening it (`progress/forceSubmit`).
 *   Videos are never touched here.
 * A few files per call (free plan: 50 subrequests), three tries each.
 */

/** Default files per tool call (each file takes ~8 requests: Commons 4, Drive 3, report 1). */
export const MATERIALS_PER_RUN = 2;
export const MAX_MATERIALS_PER_RUN = 5;
const MAX_TRIES = 3;
const NO_WEEK_FOLDER = "00 주차 없음";

export interface MaterialRunItem {
  courseId: string;
  course: string;
  contentId: string;
  title: string;
  saved: boolean;
  viewed: boolean;
  error?: string | undefined;
}

export interface MaterialRunResult {
  tried: number;
  more: boolean;
  remaining: number;
  results: MaterialRunItem[];
  summary: ReturnType<Materials["summary"]>;
}

export interface MaterialState {
  savedAt?: string | undefined;
  viewedAt?: string | undefined;
  tries?: number | undefined;
  error?: string | undefined;
}

export interface MaterialStore {
  getValue<T>(key: string): T | undefined;
  setValue(key: string, value: unknown): void;
}

/** What materials.ts needs of the signed-in LMS session (lms.ts LmsSession). */
export interface MaterialSession {
  profile(): Promise<{ id: string; login: string | undefined }>;
  materials(): { download(contentId: string, extension: string): Promise<{ bytes: Uint8Array; extension: string }> };
  reportViewed(r: { courseId: string; componentId: string; userId: string; login: string; contentId: string; contentType: string }): Promise<number>;
}

/** What materials.ts needs of Drive (drive.ts DriveSync). */
export interface MaterialDrive {
  usable(): boolean;
  taggedKeys(tag: string): Promise<Set<string>>;
  addFile(segments: readonly string[], file: { name: string; mimeType: string; bytes: Uint8Array; appProperties: Record<string, string> }): Promise<string>;
}

export interface MaterialsOptions {
  store: MaterialStore;
  courses: () => CourseSnapshot[];
  withSession: <T>(work: (session: MaterialSession) => Promise<T>) => Promise<T>;
  drive: MaterialDrive;
  record: (change: Change) => void;
  now?: () => Date;
}

interface Task { course: CourseSnapshot; material: MaterialRef; save: boolean; view: boolean; key: string }

const TYPES: Record<string, string> = { pdf: "application/pdf", hwp: "application/x-hwp", hwpx: "application/hwp+zip", doc: "application/msword", docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", ppt: "application/vnd.ms-powerpoint", pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation", xls: "application/vnd.ms-excel", xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", zip: "application/zip", png: "image/png", jpg: "image/jpeg", jpeg: "image/jpeg", gif: "image/gif" };

async function sha256(data: string | Uint8Array): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : data;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** The collector's stableId (packages/collector/src/discovery.ts), on Web Crypto. */
export async function stableId(...parts: string[]): Promise<string> {
  const hex = await sha256(JSON.stringify(parts));
  const variant = ((Number.parseInt(hex.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

/** The app's names for one account and one lecture file (library-service.ts, discovery.ts, resources.ts, drive-sync.ts, sync-engine.ts). */
export async function appKeys(canvasUserId: string, termId: string, sourceCourseId: string, contentId: string): Promise<{ accountKey: string; tag: string; key: string; yk: string }> {
  const accountKey = `acct_${(await sha256(`${new URL(KHU_CANVAS_BASE_URL).origin}|${canvasUserId}`)).slice(0, 24)}`;
  const tag = (await sha256(`drive|${accountKey}`)).slice(0, 16);
  const courseId = await stableId("course", accountKey, termId, sourceCourseId);
  const resourceId = await stableId("resource", courseId, "file", `commons:${contentId}`);
  const key = `asset:${await stableId("asset", resourceId, contentId)}`;
  return { accountKey, tag, key, yk: (await sha256(key)).slice(0, 32) };
}

/** Names people recognise, safe as one path component (the app's course-materials.ts component). */
function component(name: string, max = 100): string {
  const cleaned = name.replace(/[\u0000-\u001f/\\:]/g, " ").replace(/\s+/g, " ").trim().replace(/^\.+/, "");
  return (cleaned || "자료").slice(0, max).trim();
}

/** "2026-2학기" for a date (the app's termLabel: March–August first, September–February second). */
export function termLabel(at: Date): string {
  const seoul = new Date(at.getTime() + 9 * 3600_000);
  const year = seoul.getUTCFullYear(), month = seoul.getUTCMonth() + 1;
  if (month >= 3 && month <= 8) return `${year}-1학기`;
  return month >= 9 ? `${year}-2학기` : `${year - 1}-2학기`;
}

const message = (error: unknown) =>
  (error as { appError?: { message?: string } }).appError?.message ?? (error instanceof Error && error.message ? error.message : "알 수 없는 오류");

export class Materials {
  readonly #o: MaterialsOptions;
  readonly #now: () => Date;

  constructor(o: MaterialsOptions) {
    this.#o = o;
    this.#now = o.now ?? (() => new Date());
  }

  state(): Record<string, MaterialState> {
    return this.#o.store.getValue<Record<string, MaterialState>>("materialState") ?? {};
  }

  /** Counts for lms_status. */
  summary(): { listed: number; saved: number; viewed: number; failed: number; lastCheck?: { at: string; inDrive?: number; error?: string } } {
    const lastCheck = this.#o.store.getValue<{ at: string; inDrive?: number; error?: string }>("materialsChecked");
    const state = this.state();
    const listed = this.#o.courses().reduce((n, c) => n + (c.materials?.length ?? 0), 0);
    const all = Object.values(state);
    return { listed, saved: all.filter((s) => s.savedAt).length, viewed: all.filter((s) => s.viewedAt).length, failed: all.filter((s) => (s.tries ?? 0) >= MAX_TRIES).length, ...(lastCheck ? { lastCheck } : {}) };
  }

  /** Whether any lecture file still needs saving or viewing. */
  async pending(courseId?: string): Promise<boolean> {
    return (await this.#tasks(courseId)).length > 0;
  }

  async #tasks(courseId?: string): Promise<Task[]> {
    const courses = this.#o.courses();
    const wanted = courseId?.trim() || undefined;
    const chosen = wanted ? courses.filter((c) => c.id === wanted) : courses;
    if (wanted && !chosen.length) throw new QueryError("수강 과목 목록에 없는 과목입니다. lms_briefing으로 과목 ID를 확인하세요.");
    const profile = this.#o.store.getValue<{ id: string; login?: string }>("lmsProfile");
    const known = new Set(this.#o.store.getValue<string[]>("driveTagged") ?? []);
    const driveOk = this.#o.drive.usable();
    const state = this.state();
    const now = this.#now().getTime();
    const tasks: Task[] = [];
    for (const course of chosen) {
      for (const m of course.materials ?? []) {
        const s = state[m.contentId] ?? {};
        if ((s.tries ?? 0) >= MAX_TRIES) continue;
        const item = m.moduleItemId ? course.items.find((i) => i.moduleItemId === m.moduleItemId) : undefined;
        const view = !s.viewedAt && m.type === "pdf" && item?.kind === "material" && item.completed === false && item.period !== "not_open"
          && !(item.lockAt && Date.parse(item.lockAt) <= now);
        // Without the profile the keys are unknown: the first run reads it and the tagged list.
        const key = profile && course.termId ? await appKeys(profile.id, course.termId, course.id, m.contentId) : undefined;
        const save = driveOk && !s.savedAt && !!course.termId && (!key || !known.has(key.yk));
        if (view || save) tasks.push({ course, material: m, view, save, key: key?.key ?? "" });
      }
    }
    return tasks;
  }

  /** Handles up to `limit` files on demand. Returns per-file outcomes, whether more remain, and the updated summary. */
  async runSome(options?: number | { courseId?: string | undefined; max?: number | undefined }): Promise<MaterialRunResult> {
    const courseId = typeof options === "object" ? options.courseId : undefined;
    const rawMax = typeof options === "number" ? options : options?.max;
    const max = typeof rawMax === "number" && Number.isFinite(rawMax)
      ? Math.min(MAX_MATERIALS_PER_RUN, Math.max(1, Math.floor(rawMax)))
      : MATERIALS_PER_RUN;
    if (!(await this.pending(courseId))) return { tried: 0, more: false, remaining: 0, results: [], summary: this.summary() };
    const checked = (extra: { inDrive?: number; error?: string }) => this.#o.store.setValue("materialsChecked", { at: this.#now().toISOString(), ...extra });
    let inDrive: number | undefined;
    try {
      return await this.#o.withSession(async (session) => {
        let profile = this.#o.store.getValue<{ id: string; login?: string }>("lmsProfile");
        if (!profile) {
          const p = await session.profile();
          profile = { id: p.id, ...(p.login ? { login: p.login } : {}) };
          this.#o.store.setValue("lmsProfile", profile);
        }
        if (this.#o.drive.usable()) {
          const account = await appKeys(profile.id, "-", "-", "-");
          const tagged = [...await this.#o.drive.taggedKeys(account.tag)];
          inDrive = tagged.length;
          this.#o.store.setValue("driveTagged", tagged);
        }
        const tasks = await this.#tasks(courseId);
        const results: MaterialRunItem[] = [];
        for (const task of tasks.slice(0, max)) {
          results.push(await this.#one(session, profile, task));
        }
        checked(inDrive !== undefined ? { inDrive } : {});
        const remaining = Math.max(0, tasks.length - results.length);
        return { tried: results.length, more: remaining > 0, remaining, results, summary: this.summary() };
      });
    } catch (error) {
      checked({ ...(inDrive !== undefined ? { inDrive } : {}), error: message(error).slice(0, 300) });
      throw error;
    }
  }

  async #one(session: MaterialSession, profile: { id: string; login?: string }, task: Task): Promise<MaterialRunItem> {
    const { course, material: m } = task;
    const save = (change: MaterialState) => {
      const state = this.state();
      state[m.contentId] = { ...state[m.contentId], ...change };
      this.#o.store.setValue("materialState", state);
    };
    const prevTries = this.state()[m.contentId]?.tries ?? 0;
    // Count the try before downloading: if an oversized file OOM-crashes the isolate, it will not loop forever.
    save({ tries: prevTries + 1 });
    let saved = false;
    let viewed = false;
    try {
      // Opening the file through the viewer path is the viewing; the report follows only once it came in.
      const { bytes, extension } = await session.materials().download(m.contentId, m.type === "file" ? "" : m.type);
      if (task.save) {
        const keys = await appKeys(profile.id, course.termId!, course.id, m.contentId);
        const ext = `.${extension}`;
        const base = component(m.title.toLowerCase().endsWith(ext) ? m.title.slice(0, -ext.length) : m.title);
        const week = m.week ? component(`${String(m.weekNo).padStart(2, "0")} ${m.week}`) : NO_WEEK_FOLDER;
        await this.#o.drive.addFile([termLabel(this.#now()), component(qualifiedCourseTitle(course.name)), week], {
          name: `${base}${ext}`,
          mimeType: TYPES[extension] ?? "application/octet-stream",
          bytes,
          appProperties: { ya: keys.tag, yk: keys.yk, yf: (await sha256(await sha256(bytes))).slice(0, 32) },
        });
        save({ savedAt: this.#now().toISOString() });
        saved = true;
      }
      if (task.view) {
        if (!profile.login) throw new Error("LMS가 학번(login_id)을 알려 주지 않아 열람 보고를 보내지 않았습니다.");
        const status = await session.reportViewed({ courseId: course.id, componentId: m.componentId, userId: profile.id, login: profile.login, contentId: m.contentId, contentType: m.type });
        if (status < 200 || status >= 300) throw new Error(`LMS가 열람 보고를 받지 않았습니다(${status}).`);
        save({ viewedAt: this.#now().toISOString() });
        viewed = true;
        this.#o.record({ courseId: course.id, courseName: course.name, kind: "material_viewed", ref: `commons:${m.contentId}`, title: m.title, detail: `서버가 강의 자료를 열어 열람 완료로 기록함${task.save ? "(드라이브에도 저장)" : ""}` });
      }
      save({ tries: 0, error: undefined });
      return { courseId: course.id, course: course.name, contentId: m.contentId, title: m.title, saved, viewed };
    } catch (error) {
      if (error instanceof AuthExpiredError) {
        save({ tries: prevTries });
        throw error;
      }
      const errMsg = message(error).slice(0, 300);
      save({ error: errMsg });
      return { courseId: course.id, course: course.name, contentId: m.contentId, title: m.title, saved, viewed, error: errMsg };
    }
  }
}
