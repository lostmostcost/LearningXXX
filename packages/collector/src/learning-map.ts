import { CourseLearningStatus, LearningItem } from "@learningxxx/contracts";

/**
 * CR-054 / WBS-055: how the LMS's own weekly-learning and Canvas answers map to
 * LearningItem. Pure functions, shared by the Mac app (learning-status.ts) and
 * the owner's remote LMS monitor (services/lms-mcp). Field meanings come from
 * the WBS-054 measurement (spikes/lms-status/README.md).
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);
const num = (v: unknown): number | undefined => (typeof v === "number" && Number.isFinite(v) ? v : undefined);
const bool = (v: unknown): boolean | undefined => (typeof v === "boolean" ? v : undefined);

/** LMS dates come with an offset; contracts keep UTC without milliseconds. */
export function utc(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString().replace(/\.\d{3}Z$/, "Z");
}

/**
 * Weekly-learning content kinds. "zoom" is a recorded Zoom class kept in
 * Commons like any other lecture video — same MP4 original, duration and
 * watched time (WBS-063: the 데이터베이스 course's lectures are all "zoom").
 */
export const VIDEO_CONTENT_TYPES: ReadonlySet<string> = new Set(["movie", "video", "mp4", "zoom"]);
const KIND_OF_CONTENT: Record<string, LearningItem["kind"]> = { movie: "video", video: "video", mp4: "video", zoom: "video", pdf: "material", file: "file" };

/** Lecture videos the LMS has opened, by Commons id, with their week (module title). */
export function lectureVideos(modules: unknown[]): { sourceId: string; title: string; week?: string }[] {
  const videos: { sourceId: string; title: string; week?: string }[] = [];
  for (const module of modules) {
    const week = String(obj(module).title ?? "").trim().slice(0, 200);
    for (const raw of Array.isArray(obj(module).module_items) ? (obj(module).module_items as unknown[]) : []) {
      const item = obj(raw);
      const data = obj(item.content_data);
      const content = obj(data.item_content_data);
      const id = content.content_id;
      if (data.opened !== true || typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || !VIDEO_CONTENT_TYPES.has(String(content.content_type).toLowerCase())) continue;
      videos.push({ sourceId: id, title: String(item.title ?? "온라인 강의").slice(0, 200) || "온라인 강의", ...(week ? { week } : {}) });
    }
  }
  return videos;
}
const ATTENDANCE = new Set(["attendance", "none", "absent"]);
const PERIOD = new Set(["open", "not_open", "late_after"]);

/** Weekly-learning items from LearningX modules; `detailIds` are videos whose watched seconds need the item detail. */
export function mapLearningX(modules: readonly unknown[]): { items: LearningItem[]; detailIds: Map<number, string> } {
  const items: LearningItem[] = [];
  const detailIds = new Map<number, string>();
  for (const module of modules) {
    const m = obj(module);
    const weekLabel = str(m.title)?.slice(0, 200);
    for (const raw of Array.isArray(m.module_items) ? m.module_items : []) {
      const it = obj(raw);
      const type = str(it.content_type);
      if (!type || type === "sub_header") continue;
      const data = obj(it.content_data);
      const icd = obj(data.item_content_data);
      const kind: LearningItem["kind"] = type === "attendance_item" ? (KIND_OF_CONTENT[String(icd.content_type).toLowerCase()] ?? "other") : type === "assignment" ? "assignment" : type === "quiz" ? "quiz" : "other";
      const contentId = str(it.content_id);
      const commonsId = str(icd.content_id);
      const sourceRef = type === "attendance_item" && commonsId ? `commons:${commonsId}` : (type === "assignment" || type === "quiz") && contentId ? `${type}:${contentId}` : undefined;
      const usesAttendance = bool(data.use_attendance) ?? false;
      const status = str(it.attendance_status);
      const period = str(data.lecture_period_status);
      const title = (str(it.title) ?? str(icd.title) ?? "제목 없음").slice(0, 300);
      const item = LearningItem.parse({
        ...(str(it.module_item_id) ? { moduleItemId: str(it.module_item_id) } : {}),
        kind,
        title,
        ...(weekLabel ? { weekLabel } : {}),
        ...(sourceRef ? { sourceRef } : {}),
        completed: bool(it.completion_determinable) === false ? null : (bool(it.completed) ?? null),
        attendance: usesAttendance && status && ATTENDANCE.has(status) ? status : null,
        usesAttendance,
        period: period && PERIOD.has(period) ? period : null,
        unlockAt: utc(data.unlock_at),
        dueAt: utc(data.due_at),
        lockAt: utc(data.lock_at),
        ...(kind === "video" && num(icd.duration) && num(icd.duration)! > 0 ? { durationSec: num(icd.duration) } : {}),
      });
      if (kind === "video" && type === "attendance_item" && contentId && bool(icd.progress_support) !== false) detailIds.set(items.length, contentId);
      items.push(item);
    }
  }
  return { items, detailIds };
}

/** Seconds watched, from `attendance_items/:id` → attendance_data. */
export function watchedSeconds(detail: unknown): number | undefined {
  const progress = num(obj(obj(detail).attendance_data).progress);
  return progress !== undefined && progress >= 0 ? progress : undefined;
}

function submissionOf(a: Json): LearningItem["submission"] {
  const s = obj(a.submission);
  const state = str(s.workflow_state);
  return {
    state: state === "submitted" || state === "pending_review" || state === "graded" ? state : "unsubmitted",
    submittedAt: utc(s.submitted_at),
    late: bool(s.late) ?? false,
    missing: bool(s.missing) ?? false,
    attempt: num(s.attempt) ?? null,
    types: (Array.isArray(a.submission_types) ? a.submission_types : []).map(String).slice(0, 10),
    allowedExtensions: (Array.isArray(a.allowed_extensions) ? a.allowed_extensions : []).map((x) => String(x).toLowerCase()).slice(0, 50),
    allowedAttempts: num(a.allowed_attempts) ?? null,
    // Canvas leaves the score out (null) until the grade is released to the student.
    score: num(s.score) ?? null,
    pointsPossible: num(a.points_possible) !== undefined && num(a.points_possible)! >= 0 ? num(a.points_possible)! : null,
  };
}

/** The current total from the student's own enrollment, as the LMS grade page shows it. */
export function gradeOf(enrollments: readonly unknown[]): CourseLearningStatus["grade"] {
  const mine = enrollments.map(obj).find((e) => e.type === "StudentEnrollment" && Object.keys(obj(e.grades)).length) ?? enrollments.map(obj).find((e) => Object.keys(obj(e.grades)).length);
  if (!mine) return undefined;
  const g = obj(mine.grades);
  return { currentScore: num(g.current_score) ?? null, currentGrade: str(g.current_grade)?.slice(0, 20) ?? null };
}

/**
 * Adds Canvas submission state to assignment items and quiz rules to quizzes.
 * Canvas assignments or quizzes the weekly page does not list are added too,
 * so a deadline is never missing from the app.
 */
export function mergeCanvas(items: LearningItem[], assignments: readonly unknown[], quizzes: readonly unknown[]): LearningItem[] {
  const out = items.map((i) => ({ ...i }));
  const byRef = new Map(out.flatMap((i, n) => (i.sourceRef ? [[i.sourceRef, n] as const] : [])));
  const quizById = new Map(quizzes.map((q) => [str(obj(q).id), obj(q)] as const).filter(([id]) => id !== undefined));
  const quizInfo = (q: Json): LearningItem["quiz"] => ({
    ...(str(q.id) && /^\d{1,20}$/.test(str(q.id)!) ? { quizId: str(q.id)! } : {}),
    lockdownBrowser: bool(q.require_lockdown_browser) ?? false,
    allowedAttempts: num(q.allowed_attempts) ?? null,
    questionCount: num(q.question_count) ?? null,
  });
  const usedQuizzes = new Set<string>();
  for (const raw of assignments) {
    const a = obj(raw);
    const id = str(a.id);
    if (!id) continue;
    const quizId = str(a.quiz_id);
    const quiz = quizId ? quizById.get(quizId) : undefined;
    if (quizId) usedQuizzes.add(quizId);
    const n = byRef.get(`assignment:${id}`) ?? (quizId ? byRef.get(`quiz:${quizId}`) : undefined);
    const extra = { submission: submissionOf(a), ...(quiz ? { quiz: quizInfo(quiz) } : {}) };
    if (n !== undefined) {
      const it = out[n]!;
      out[n] = LearningItem.parse({ ...it, ...extra, dueAt: it.dueAt ?? utc(a.due_at), lockAt: it.lockAt ?? utc(a.lock_at), unlockAt: it.unlockAt ?? utc(a.unlock_at) });
      continue;
    }
    out.push(LearningItem.parse({
      kind: quizId ? "quiz" : "assignment",
      title: (str(a.name) ?? "과제").slice(0, 300),
      sourceRef: `assignment:${id}`,
      completed: null, attendance: null, usesAttendance: false, period: null,
      unlockAt: utc(a.unlock_at), dueAt: utc(a.due_at), lockAt: utc(a.lock_at),
      ...extra,
    }));
  }
  for (const [id, q] of quizById) {
    if (!id || usedQuizzes.has(id)) continue;
    const n = byRef.get(`quiz:${id}`);
    if (n !== undefined) { out[n] = LearningItem.parse({ ...out[n]!, quiz: quizInfo(q) }); continue; }
    out.push(LearningItem.parse({
      kind: "quiz", title: (str(q.title) ?? "퀴즈").slice(0, 300), sourceRef: `quiz:${id}`,
      completed: null, attendance: null, usesAttendance: false, period: null,
      unlockAt: utc(q.unlock_at), dueAt: utc(q.due_at), lockAt: utc(q.lock_at), quiz: quizInfo(q),
    }));
  }
  return out;
}
