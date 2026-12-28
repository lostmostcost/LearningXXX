import {
  courseLabel, duplicateCourseNames, notOpenYet, todos, upcoming,
  type CollectionManifest, type CourseLearningStatus, type LearningItem, type OwnTask,
} from "@learningxxx/contracts";
import { itemKey } from "./notifier.ts";
import { htmlToText } from "./week-notes.ts";

/**
 * What the student has to know today, across courses: work still to do with
 * its deadlines, what opens later, their own to-dos and the notices posted
 * lately. One calculation for the summary files in Drive and the local MCP
 * tools; the to-do rules are the ones the app's home screen uses (todos.ts).
 */

export const NOTICE_DAYS = 14;

const KIND: Record<LearningItem["kind"], string> = { material: "자료", video: "온라인 강의", live: "실시간 강의", file: "파일", assignment: "과제", quiz: "퀴즈", other: "기타" };
const ATTEND: Record<string, string> = { attendance: "출석", none: "미출석", absent: "결석" };
const SUBMIT: Record<string, string> = { unsubmitted: "미제출", submitted: "제출", pending_review: "채점 대기", graded: "채점됨" };
export const kindLabel = (kind: LearningItem["kind"]) => KIND[kind];

/** "미제출 · 시청 40%": how the LMS counts an item. */
export function itemState(item: LearningItem): string {
  const parts: string[] = [];
  if (item.usesAttendance && item.attendance) parts.push(ATTEND[item.attendance] ?? item.attendance);
  if (item.submission) {
    const s = item.submission;
    parts.push(s.missing ? "놓침" : SUBMIT[s.state] ?? s.state);
    if (s.late) parts.push("지각");
    if (s.score !== undefined && s.score !== null) parts.push(`${s.score}${s.pointsPossible ? ` / ${s.pointsPossible}` : ""}점`);
  }
  if (!parts.length && item.completed !== null) parts.push(item.completed ? "완료" : "미완료");
  if (item.progressSec !== undefined && item.durationSec) parts.push(`시청 ${Math.min(100, Math.round((item.progressSec / item.durationSec) * 100))}%`);
  return parts.join(" · ");
}

export interface BriefingItem {
  courseId: string;
  course: string;
  title: string;
  kind: string;
  /** The deadline the student acts against; null when the LMS gives none. */
  until: string | null;
  /** Past its due date but still open for late work. */
  overdue: boolean;
  opensAt?: string;
  state: string;
  week?: string;
}
export interface BriefingNotice { courseId: string; course: string; resourceId: string; title: string; postedAt: string; url?: string; text: string }
export interface Briefing {
  at: string;
  courses: { courseId: string; course: string; /** When the LMS was read; null: only the collected material is known. */ readAt: string | null; /** When notices, materials and assignments were last collected. */ collectedAt: string | null; problems: string[] }[];
  todos: BriefingItem[];
  later: BriefingItem[];
  own: OwnTask[];
  notices: BriefingNotice[];
}

export interface BriefingSource { course: { id: string; title: string }; status?: CourseLearningStatus | undefined; manifest?: CollectionManifest | undefined }

export function buildBriefing(input: { sources: readonly BriefingSource[]; own: readonly OwnTask[]; hidden: ReadonlySet<string>; now: Date; noticeDays?: number }): Briefing {
  const { sources, hidden, now } = input;
  const duplicates = duplicateCourseNames(sources.map((s) => s.course));
  const label = new Map(sources.map((s) => [s.course.id, courseLabel(s.course.title, duplicates)]));
  const statuses = sources.flatMap((s) => s.status ? [s.status] : []);
  const shown = (t: { courseId: string; item: LearningItem }) => !hidden.has(itemKey(t.courseId, t.item));
  const entry = (t: { courseId: string; item: LearningItem; until: string | null; overdue: boolean }): BriefingItem => ({
    courseId: t.courseId, course: label.get(t.courseId) ?? "", title: t.item.title, kind: KIND[t.item.kind], until: t.until, overdue: t.overdue, state: itemState(t.item),
    ...(notOpenYet(t.item, now) && t.item.unlockAt ? { opensAt: t.item.unlockAt } : {}), ...(t.item.weekLabel ? { week: t.item.weekLabel } : {}),
  });
  const list = todos(statuses, now).filter(shown).map(entry);
  // Not read from the LMS yet: the collected assignments still have their deadlines. Whether they are submitted is not known.
  for (const s of sources) {
    if (s.status) continue;
    const weeks = new Map(s.manifest?.weeks.map((w) => [w.id, w.label]));
    for (const { resource, assignment } of s.manifest?.items ?? []) {
      if (!assignment || hidden.has(`${s.course.id}:res:${resource.id}`) || (assignment.dueAt && Date.parse(assignment.dueAt) <= now.getTime())) continue;
      const week = resource.weekId ? weeks.get(resource.weekId) : undefined;
      list.push({ courseId: s.course.id, course: label.get(s.course.id)!, title: resource.title, kind: "과제", until: assignment.dueAt, overdue: false, state: "제출 여부 확인 안 됨", ...(week ? { week } : {}) });
    }
  }
  const since = now.getTime() - (input.noticeDays ?? NOTICE_DAYS) * 86_400_000;
  // The syllabus is kept as a notice: news only once it has changed, not when it is first collected.
  const notices = sources.flatMap((s) => (s.manifest?.items ?? [])
    .filter(({ resource: r }) => r.kind === "notice" && r.source === "lms" && (r.sourceId !== "syllabus" || r.revision > 1) && Date.parse(r.updatedAt) >= since)
    .map(({ resource: r, body }): BriefingNotice => ({ courseId: s.course.id, course: label.get(s.course.id)!, resourceId: r.id, title: r.title, postedAt: r.updatedAt, ...(r.sourceUrl ? { url: r.sourceUrl } : {}), text: htmlToText(body ?? "").trim() })));
  return {
    at: now.toISOString(),
    courses: sources.map((s) => ({ courseId: s.course.id, course: label.get(s.course.id)!, readAt: s.status?.fetchedAt ?? null, collectedAt: s.manifest?.generatedAt ?? null, problems: s.status?.errors.map((e) => e.message) ?? [] })),
    todos: list.sort((a, b) => (a.until ?? "9999").localeCompare(b.until ?? "9999")),
    later: upcoming(statuses, now).filter(shown).map(entry),
    own: input.own.filter((t) => !t.done).sort((a, b) => (a.dueAt ?? "9999").localeCompare(b.dueAt ?? "9999")),
    notices: notices.sort((a, b) => b.postedAt.localeCompare(a.postedAt)),
  };
}
