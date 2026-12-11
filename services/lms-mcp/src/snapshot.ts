import { gradeOf, mapLearningX, mergeCanvas } from "@learningxxx/collector/learning-map";
import { LEARNINGX_FILE_TYPES } from "@learningxxx/collector/learningx";
import type { LearningItem } from "@learningxxx/contracts";
import { AuthExpiredError, type LmsSources } from "./lms.ts";

/**
 * One reading of the LMS, per course, and what changed since the last one.
 * Titles and texts are kept because the owner's own assistant reads them; no
 * URL with a token, cookie or credential is ever stored.
 */

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const str = (v: unknown): string | undefined => (typeof v === "string" && v.trim() ? v.trim() : typeof v === "number" ? String(v) : undefined);

/** Longest stored body of one announcement or assignment. */
const MAX_TEXT = 6000;

export interface Detail {
  title: string;
  /** Plain text of the LMS body (HTML removed). */
  text: string;
  postedAt?: string;
}

export interface CourseSnapshot {
  /** The LMS (Canvas) course id. */
  id: string;
  name: string;
  takenAt: string;
  items: LearningItem[];
  announcements: { ref: string; title: string; postedAt: string | null }[];
  /** Bodies by ref (`announcement:<id>`, `assignment:<id>`). */
  details: Record<string, Detail>;
  grade?: { currentScore: number | null; currentGrade: string | null };
  /** Parts that could not be read this time (their previous reading is kept). */
  errors: string[];
  /** Canvas `enrollment_term_id`, which the app's course id is made from. */
  termId?: string | undefined;
  /** LearningX lecture files (materials.ts), from the weekly page. */
  materials?: MaterialRef[] | undefined;
}

/** One LearningX lecture file: what the viewer and Commons need, and where it sits. */
export interface MaterialRef {
  /** The module item's `content_id`: the "component" the viewer reports a view for. */
  componentId: string;
  /** The Commons content id of the file. */
  contentId: string;
  /** Lower case, as LearningX names it: pdf, pptx, … or the generic "file". */
  type: string;
  title: string;
  moduleItemId?: string | undefined;
  /** The week (LearningX module title) and its place in the list, from 1. */
  week?: string | undefined;
  weekNo: number;
}

/** Lecture files in LearningX modules that are open, as the app collects them (collector resources.ts). */
const MATERIAL_TYPES = LEARNINGX_FILE_TYPES;

export function lectureMaterials(modules: readonly unknown[]): MaterialRef[] {
  const out: MaterialRef[] = [];
  const seen = new Set<string>();
  modules.forEach((module, index) => {
    const m = obj(module);
    const week = str(m.title)?.trim().slice(0, 200) || undefined;
    for (const raw of Array.isArray(m.module_items) ? m.module_items : []) {
      const it = obj(raw);
      if (str(it.content_type) !== "attendance_item") continue;
      const data = obj(it.content_data);
      const icd = obj(data.item_content_data);
      const type = (str(icd.content_type) ?? "").toLowerCase();
      if (type !== "file" && !MATERIAL_TYPES.has(type)) continue;
      const contentId = str(icd.content_id);
      const componentId = str(it.content_id);
      if (!contentId || contentId === "not_open" || !/^[\w-]{1,64}$/.test(contentId) || data.opened === false || !componentId || !/^\d+$/.test(componentId) || seen.has(contentId)) continue;
      seen.add(contentId);
      out.push({
        componentId,
        contentId,
        type,
        title: (str(it.title) ?? str(icd.file_name) ?? "강의 자료").slice(0, 200),
        ...(str(it.module_item_id) ? { moduleItemId: str(it.module_item_id) } : {}),
        ...(week ? { week } : {}),
        weekNo: index + 1,
      });
    }
  });
  return out;
}

export type ChangeKind = "new_course" | "announcement" | "new_item" | "due_changed" | "graded" | "absent" | "total_changed" | "item_removed" | "submitted" | "submit_skipped" | "material_viewed";

export interface Change {
  courseId: string;
  courseName: string;
  kind: ChangeKind;
  ref: string;
  title: string;
  /** One short Korean line. */
  detail: string;
}

/** HTML from the LMS to readable text, without links' addresses. */
export function htmlText(html: unknown): string {
  if (typeof html !== "string") return "";
  return html
    .replace(/<(script|style)[\s\S]*?<\/\1>/gi, "")
    .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/g, " ").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&#39;/g, "'").replace(/&amp;/g, "&")
    .replace(/[ \t]+\n/g, "\n").replace(/\n{3,}/g, "\n\n").trim()
    .slice(0, MAX_TEXT);
}

export function itemKey(item: LearningItem): string {
  return item.sourceRef ?? (item.moduleItemId ? `module:${item.moduleItemId}` : `${item.kind}:${item.weekLabel ?? ""}:${item.title}`);
}

const KIND_LABEL: Record<string, string> = { assignment: "과제", quiz: "퀴즈", video: "온라인 강의", live: "실시간 강의", material: "강의 자료", file: "파일", other: "학습 항목" };
export const kindLabel = (kind: string): string => KIND_LABEL[kind] ?? "학습 항목";

export interface ListedCourse { id: string; name: string; termId?: string | undefined }

/** Active student courses, as the app lists them (discovery.ts listActiveCourses). */
export function activeCourses(raw: readonly unknown[]): ListedCourse[] {
  const out: ListedCourse[] = [];
  for (const entry of raw) {
    const c = obj(entry);
    const id = str(c.id);
    const name = str(c.name);
    if (!id || !/^\d+$/.test(id) || !name || c.access_restricted_by_date === true || out.some((o) => o.id === id)) continue;
    const termId = str(c.enrollment_term_id);
    out.push({ id, name: name.slice(0, 200), ...(termId ? { termId } : {}) });
  }
  return out;
}

/**
 * Reads one course. A part that fails keeps the previous reading of that part,
 * so a passing LMS hiccup never shows up as "everything was removed". An
 * expired sign-in stops the whole run instead.
 */
export async function readCourse(sources: LmsSources, course: ListedCourse, previous: CourseSnapshot | undefined, now: Date): Promise<CourseSnapshot> {
  const errors: string[] = [];
  const part = async <T>(label: string, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (error) {
      if (error instanceof AuthExpiredError) throw error;
      errors.push(label);
      return undefined;
    }
  };
  const modules = await part("주차학습", () => sources.modules(course.id));
  const assignments = await part("과제", () => sources.assignments(course.id));
  const quizzes = (await part("퀴즈", () => sources.quizzes(course.id))) ?? []; // some courses turn quizzes off
  if (errors.includes("퀴즈")) errors.splice(errors.indexOf("퀴즈"), 1);
  const enrollments = await part("성적", () => sources.enrollments(course.id));
  const announcements = await part("공지", () => sources.announcements(course.id));

  const details: Record<string, Detail> = { ...(previous?.details ?? {}) };
  // Half a reading would make items look removed and then new again: keep the
  // previous items whole unless both the weekly page and the assignments came in.
  const items: LearningItem[] = modules !== undefined && assignments !== undefined
    ? mergeCanvas(mapLearningX(modules).items, assignments, quizzes)
    : (previous?.items ?? (modules !== undefined || assignments !== undefined ? mergeCanvas(modules ? mapLearningX(modules).items : [], assignments ?? [], quizzes) : []));
  for (const raw of assignments ?? []) {
    const a = obj(raw);
    const id = str(a.id);
    if (id) details[`assignment:${id}`] = { title: (str(a.name) ?? "과제").slice(0, 300), text: htmlText(a.description) };
  }
  let listed = previous?.announcements ?? [];
  if (announcements !== undefined) {
    listed = [];
    for (const raw of announcements) {
      const t = obj(raw);
      const id = str(t.id);
      if (!id) continue;
      const ref = `announcement:${id}`;
      const postedAt = str(t.posted_at) ?? null;
      const title = (str(t.title) ?? "공지").slice(0, 300);
      listed.push({ ref, title, postedAt });
      details[ref] = { title, text: htmlText(t.message), ...(postedAt ? { postedAt } : {}) };
    }
  }
  const grade = enrollments === undefined ? previous?.grade : gradeOf(enrollments);
  return {
    id: course.id,
    name: course.name,
    takenAt: now.toISOString(),
    items,
    announcements: listed,
    details,
    ...(grade ? { grade } : {}),
    errors,
    ...(course.termId ?? previous?.termId ? { termId: course.termId ?? previous?.termId } : {}),
    ...(modules !== undefined ? { materials: lectureMaterials(modules) } : previous?.materials ? { materials: previous.materials } : {}),
  };
}

/** What changed in one course between two readings. */
export function diffCourse(before: CourseSnapshot | undefined, after: CourseSnapshot): Change[] {
  const base = { courseId: after.id, courseName: after.name };
  if (!before) return [{ ...base, kind: "new_course", ref: `course:${after.id}`, title: after.name, detail: "새 과목을 지켜보기 시작했습니다." }];
  const changes: Change[] = [];
  const seen = new Set(before.announcements.map((a) => a.ref));
  for (const a of after.announcements) if (!seen.has(a.ref)) changes.push({ ...base, kind: "announcement", ref: a.ref, title: a.title, detail: "새 공지" });

  const old = new Map(before.items.map((i) => [itemKey(i), i]));
  const current = new Set<string>();
  for (const item of after.items) {
    const key = itemKey(item);
    current.add(key);
    const was = old.get(key);
    const label = kindLabel(item.kind);
    if (!was) {
      changes.push({ ...base, kind: "new_item", ref: key, title: item.title, detail: `새 ${label}${item.dueAt ? ` · 마감 ${item.dueAt}` : ""}` });
      continue;
    }
    if (was.dueAt !== item.dueAt && item.dueAt) changes.push({ ...base, kind: "due_changed", ref: key, title: item.title, detail: `${label} 마감이 ${was.dueAt ?? "없음"} → ${item.dueAt}(으)로 바뀜` });
    const score = item.submission?.score ?? null;
    if (score !== null && score !== (was.submission?.score ?? null)) {
      const possible = item.submission?.pointsPossible;
      changes.push({ ...base, kind: "graded", ref: key, title: item.title, detail: `점수 공개: ${score}${possible !== null && possible !== undefined ? `/${possible}` : ""}` });
    }
    if (item.attendance === "absent" && was.attendance !== "absent") changes.push({ ...base, kind: "absent", ref: key, title: item.title, detail: `${label} 결석 처리` });
  }
  // A part that failed this time is not "removed": only compare when the weekly page was read.
  if (!after.errors.includes("주차학습") && !after.errors.includes("과제") && !before.errors.includes("주차학습") && !before.errors.includes("과제")) {
    for (const [key, item] of old) if (!current.has(key)) changes.push({ ...base, kind: "item_removed", ref: key, title: item.title, detail: `${kindLabel(item.kind)}이(가) LMS에서 사라짐` });
  }
  const t0 = before.grade?.currentScore ?? null;
  const t1 = after.grade?.currentScore ?? null;
  if (t1 !== null && t1 !== t0) changes.push({ ...base, kind: "total_changed", ref: `course:${after.id}`, title: after.name, detail: `현재 점수 ${t0 ?? "-"} → ${t1}` });
  return changes;
}
