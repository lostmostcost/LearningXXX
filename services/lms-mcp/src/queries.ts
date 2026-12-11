import { KHU_CANVAS_BASE_URL } from "@learningxxx/collector/canvas-client";
import type { LearningItem } from "@learningxxx/contracts";
import { itemKey, itemUrl, kindLabel, type CourseSnapshot } from "./snapshot.ts";

/**
 * Structured LMS read projections (briefing, courses, learning status, announcements)
 * unified from lms-info into YOLO UNIV MCP. Pure functions over stored snapshots,
 * with optional live video progress injected by Monitor.
 */

export class QueryError extends Error {}

export const TIME_ZONE = "Asia/Seoul";
const DAY_MS = 86_400_000;
const SEOUL_OFFSET_MS = 9 * 3_600_000;
const MAX_BRIEFING_RESULTS = 60;
const MAX_ANNOUNCEMENTS = 50;
const EXCERPT_LENGTH = 500;
const FULL_ANNOUNCEMENT_LENGTH = 20_000;

export interface QueryAccess {
  schoolSignIn: boolean;
  canvasToken: boolean;
}

export interface QueryMeta {
  lastGoodRun?: string | undefined;
  loginBlocked: boolean;
  access: QueryAccess;
}

export interface SeoulRange {
  from: string;
  to: string;
  start: number;
  end: number;
}

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function seoulDate(timeMs: number): string {
  return new Date(timeMs + SEOUL_OFFSET_MS).toISOString().slice(0, 10);
}

function assertValidDate(value: string): string {
  const m = DATE_RE.exec(value);
  if (!m) throw new QueryError("날짜는 YYYY-MM-DD 형식으로 입력하세요.");
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  const check = new Date(Date.UTC(y, mo - 1, d));
  if (check.getUTCFullYear() !== y || check.getUTCMonth() + 1 !== mo || check.getUTCDate() !== d) {
    throw new QueryError(`올바른 날짜가 아닙니다: ${value}`);
  }
  return value;
}

/** Inclusive Seoul date range, defaulting to today through +6 days (7 days total), max 31 days. */
export function parseSeoulRange(input: { from?: string | undefined; to?: string | undefined } = {}, now = Date.now()): SeoulRange {
  const from = input.from ? assertValidDate(input.from.trim()) : seoulDate(now);
  const start = Date.parse(`${from}T00:00:00+09:00`);
  const to = input.to ? assertValidDate(input.to.trim()) : seoulDate(start + 6 * DAY_MS);
  const end = Date.parse(`${to}T00:00:00+09:00`) + DAY_MS;
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start || end - start > 31 * DAY_MS) {
    throw new QueryError("조회 기간은 서울 기준 1일~31일 범위여야 합니다.");
  }
  return { from, to, start, end };
}

/**
 * Done or not, as the LMS itself shows it. Paper / no-submission assignments
 * and graded items without a submission timestamp stay "unknown" so the student
 * knows to double-check. Learning items use the LMS's 완료·출석 badges.
 */
export function doneState(item: LearningItem): "yes" | "no" | "unknown" {
  const s = item.submission;
  if (s) {
    if (!s.types.some((type) => type !== "none" && type !== "on_paper")) return item.completed === true ? "yes" : "unknown";
    if (s.submittedAt) return "yes";
    if (s.state === "unsubmitted" || s.missing) return "no";
    return s.state === "submitted" || s.state === "pending_review" ? "yes" : "unknown";
  }
  if (item.attendance === "attendance" || item.completed === true) return "yes";
  if (item.kind === "assignment" || item.kind === "quiz") return "unknown";
  if (item.completed === false || item.attendance === "absent" || item.attendance === "none") return "no";
  return "unknown";
}

/** Not done yet and still open or opening within 14 days. */
export function isPending(item: LearningItem, now = Date.now()): boolean {
  if (doneState(item) === "yes") return false;
  const deadline = item.lockAt ?? item.dueAt;
  if (deadline === null) return item.kind === "assignment" || item.kind === "quiz";
  if (Date.parse(deadline) <= now) return false;
  return item.unlockAt === null || Date.parse(item.unlockAt) <= now + 14 * DAY_MS;
}

function observedTimestamp(courses: readonly CourseSnapshot[], meta: QueryMeta, now: number): string {
  if (meta.lastGoodRun) return meta.lastGoodRun;
  let latest = 0;
  for (const c of courses) {
    const t = Date.parse(c.takenAt);
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  return latest > 0 ? new Date(latest).toISOString() : new Date(now).toISOString();
}

function byDue(a: { dueAt: string | null }, b: { dueAt: string | null }): number {
  const ta = a.dueAt === null ? Infinity : Date.parse(a.dueAt);
  const tb = b.dueAt === null ? Infinity : Date.parse(b.dueAt);
  return ta - tb;
}

/** Briefing for inclusive Seoul dates: upcoming deadlines, overdue unsubmitted items, and items needing confirmation. */
export function buildBriefing(
  courses: readonly CourseSnapshot[],
  meta: QueryMeta,
  input: { from?: string | undefined; to?: string | undefined } = {},
  now = Date.now(),
) {
  const period = parseSeoulRange(input, now);
  const warnings: string[] = [];
  if (meta.loginBlocked) warnings.push("학교가 저장된 학번·비밀번호를 거절해 확인이 멈춰 있습니다.");
  if (!courses.length) {
    return {
      status: "empty" as const,
      from: period.from,
      to: period.to,
      timeZone: TIME_ZONE,
      ...(warnings.length ? { warnings } : {}),
    };
  }
  const observedAt = observedTimestamp(courses, meta, now);
  for (const c of courses) {
    if (c.errors.length) warnings.push(`${c.name}: ${c.errors.join("·")}을(를) 읽지 못해 이전 내용을 유지했습니다.`);
  }
  const rows = courses.flatMap((c) =>
    c.items
      .filter((i) => i.kind === "assignment" || i.kind === "quiz" || i.dueAt !== null)
      .map((i) => {
        const ref = itemKey(i);
        const url = itemUrl(c.id, i);
        return {
          courseId: c.id,
          courseName: c.name,
          ref,
          kind: i.kind,
          kindLabel: kindLabel(i.kind),
          title: i.title,
          ...(i.weekLabel ? { week: i.weekLabel } : {}),
          dueAt: i.dueAt,
          unlockAt: i.unlockAt,
          lockAt: i.lockAt,
          done: doneState(i),
          ...(url ? { url } : {}),
        };
      }),
  );

  const inRange = (dueAt: string | null) => {
    if (dueAt === null) return false;
    const t = Date.parse(dueAt);
    return t >= period.start && t < period.end;
  };

  const upcomingAll = rows.filter((r) => inRange(r.dueAt)).sort(byDue);
  const overdueAll = rows.filter((r) => r.done === "no" && r.dueAt !== null && Date.parse(r.dueAt) < now).sort(byDue);
  const needsCheckAll = rows.filter((r) => r.done === "unknown" || (r.done === "no" && r.dueAt === null)).sort(byDue);
  const lecturesToWatchAll = courses.flatMap((c) =>
    c.items
      .filter((i) => i.kind === "video" && i.usesAttendance && i.attendance !== "attendance" && i.period === "open")
      .map((i) => {
        const url = itemUrl(c.id, i);
        return { courseId: c.id, courseName: c.name, ref: itemKey(i), title: i.title, dueAt: i.dueAt, ...(i.weekLabel ? { week: i.weekLabel } : {}), ...(url ? { url } : {}) };
      }),
  ).sort(byDue);
  const absentAll = courses.flatMap((c) =>
    c.items
      .filter((i) => i.attendance === "absent")
      .map((i) => {
        const url = itemUrl(c.id, i);
        return { courseId: c.id, courseName: c.name, ref: itemKey(i), title: i.title, ...(i.weekLabel ? { week: i.weekLabel } : {}), ...(url ? { url } : {}) };
      }),
  );

  const groups = {
    upcoming: upcomingAll,
    overdueUnsubmitted: overdueAll,
    needsCheck: needsCheckAll,
    lecturesToWatch: lecturesToWatchAll,
    absent: absentAll,
  };
  const truncated = Object.entries(groups).filter(([, list]) => list.length > MAX_BRIEFING_RESULTS).map(([key]) => key);
  if (truncated.length) warnings.push(`일부 목록은 ${MAX_BRIEFING_RESULTS}건까지만 표시합니다.`);

  return {
    status: "available" as const,
    observedAt,
    stale: now - Date.parse(observedAt) >= DAY_MS,
    timeZone: TIME_ZONE,
    from: period.from,
    to: period.to,
    access: meta.access,
    courses: courses.map((c) => ({
      courseId: c.id,
      name: c.name,
      url: `${KHU_CANVAS_BASE_URL}/courses/${c.id}`,
      readAt: c.takenAt,
      total: c.grade ?? null,
      ...(c.errors.length ? { unreadParts: c.errors } : {}),
    })),
    upcoming: upcomingAll.slice(0, MAX_BRIEFING_RESULTS),
    overdueUnsubmitted: overdueAll.slice(0, MAX_BRIEFING_RESULTS),
    needsCheck: needsCheckAll.slice(0, MAX_BRIEFING_RESULTS),
    lecturesToWatch: lecturesToWatchAll.slice(0, MAX_BRIEFING_RESULTS),
    absent: absentAll.slice(0, MAX_BRIEFING_RESULTS),
    truncated,
    ...(warnings.length ? { warnings } : {}),
  };
}

/** Tally counts for one course, matching lms-info's learning status summary. */
export function summarizeItems(items: readonly LearningItem[], now = Date.now()) {
  const tally = (pick: (i: LearningItem) => unknown) => {
    const acc: Record<string, number> = {};
    for (const item of items) {
      const key = String(pick(item));
      acc[key] = (acc[key] ?? 0) + 1;
    }
    return acc;
  };
  return {
    items: items.length,
    kinds: tally((i) => i.kind),
    done: tally(doneState),
    attendance: tally((i) => i.attendance),
    pending: items.filter((i) => isPending(i, now)).length,
  };
}

/** Full learning status for one course (optionally with live video progress), or summary + pending items across all courses. */
export function buildLearningStatus(
  courses: readonly CourseSnapshot[],
  meta: QueryMeta,
  options: { courseId?: string | undefined; progress?: ReadonlyMap<string, number> | undefined; progressError?: string | undefined } = {},
  now = Date.now(),
) {
  const wanted = options.courseId?.trim() || undefined;
  const chosen = wanted ? courses.filter((c) => c.id === wanted) : courses;
  if (wanted && !chosen.length) {
    throw new QueryError("수강 과목 목록에 없는 과목입니다. lms_briefing으로 과목 ID를 확인하세요.");
  }
  const notes: string[] = [];
  if (!meta.access.schoolSignIn) notes.push("학교 계정이 설정되지 않아 주차학습·강의 출석·완료 표시는 읽지 못했습니다.");
  if (!meta.access.canvasToken) notes.push("Canvas 액세스 토큰(CANVAS_TOKEN)이 설정되지 않아 LearningX 토큰으로 Canvas를 읽습니다.");
  if (meta.loginBlocked) notes.push("학교가 저장된 학번·비밀번호를 거절해 확인이 멈춰 있습니다.");

  const projectItem = (courseId: string, item: LearningItem) => {
    const ref = itemKey(item);
    const url = itemUrl(courseId, item);
    const progressSec = options.progress?.get(ref);
    return {
      ref,
      ...item,
      done: doneState(item),
      ...(url ? { url } : {}),
      ...(progressSec !== undefined ? { progressSec } : {}),
    };
  };

  return {
    observedAt: observedTimestamp(courses, meta, now),
    timeZone: TIME_ZONE,
    access: { ...meta.access, notes },
    courses: chosen.map((c) => {
      const errors = c.errors.map((part) => ({ part, message: `${part}을(를) 읽지 못해 이전 내용을 유지했습니다.` }));
      if (wanted && options.progressError) errors.push({ part: "영상 시청 시간", message: options.progressError });
      return {
        courseId: c.id,
        name: c.name,
        url: `${KHU_CANVAS_BASE_URL}/courses/${c.id}`,
        readAt: c.takenAt,
        total: c.grade ?? null,
        summary: summarizeItems(c.items, now),
        ...(wanted
          ? { items: c.items.map((i) => projectItem(c.id, i)) }
          : { pendingItems: c.items.filter((i) => isPending(i, now)).map((i) => projectItem(c.id, i)) }),
        errors,
      };
    }),
  };
}

/** Recent announcements across courses (with excerpt, author, read state, attachments, link), or one announcement in full. */
export function buildAnnouncements(
  courses: readonly CourseSnapshot[],
  meta: QueryMeta,
  options: { courseId?: string | undefined; announcementId?: string | undefined; days?: number | undefined; unreadOnly?: boolean | undefined } = {},
  now = Date.now(),
) {
  const courseId = options.courseId?.trim() || undefined;
  const announcementId = options.announcementId?.trim().replace(/^announcement:/, "") || undefined;
  if (announcementId && !courseId) {
    throw new QueryError("공지 전문을 읽으려면 courseId도 함께 지정하세요.");
  }
  const chosen = courseId ? courses.filter((c) => c.id === courseId) : courses;
  if (courseId && !chosen.length) {
    throw new QueryError("수강 과목 목록에 없는 과목입니다. lms_briefing으로 과목 ID를 확인하세요.");
  }
  const errors = chosen
    .filter((c) => c.errors.includes("공지"))
    .map((c) => ({ courseId: c.id, courseName: c.name, message: "최근 확인에서 공지를 읽지 못해 이전 내용을 유지했습니다." }));

  const all = chosen.flatMap((c) =>
    c.announcements.map((a) => {
      const id = a.id ?? a.ref.replace(/^announcement:/, "");
      return {
        id,
        ref: a.ref,
        courseId: c.id,
        courseName: c.name,
        title: a.title,
        postedAt: a.postedAt,
        author: a.author ?? null,
        read: a.read ?? null,
        url: a.url ?? `${KHU_CANVAS_BASE_URL}/courses/${c.id}/discussion_topics/${id}`,
        attachments: a.attachments ?? [],
        text: c.details[a.ref]?.text ?? "",
      };
    }),
  );

  const base = { observedAt: observedTimestamp(courses, meta, now), timeZone: TIME_ZONE, errors };
  if (announcementId) {
    const found = all.find((a) => a.id === announcementId);
    if (!found) throw new QueryError("이 과목에서 해당 공지를 찾지 못했습니다. lms_announcements 목록의 id를 확인하세요.");
    return {
      ...base,
      announcement: {
        ...found,
        text: found.text.slice(0, FULL_ANNOUNCEMENT_LENGTH),
        truncated: found.text.length > FULL_ANNOUNCEMENT_LENGTH,
      },
    };
  }

  const days = typeof options.days === "number" && Number.isFinite(options.days) ? Math.min(180, Math.max(1, Math.floor(options.days))) : 30;
  const since = now - days * DAY_MS;
  const recent = all
    .filter((a) => {
      if (!a.postedAt) return false;
      const t = Date.parse(a.postedAt);
      return Number.isFinite(t) && t >= since && t <= now + 60_000 && (!options.unreadOnly || a.read === false);
    })
    .sort((a, b) => Date.parse(b.postedAt!) - Date.parse(a.postedAt!));

  return {
    ...base,
    since: new Date(since).toISOString(),
    count: recent.length,
    announcements: recent.slice(0, MAX_ANNOUNCEMENTS).map((a) => ({
      ...a,
      text: a.text.slice(0, EXCERPT_LENGTH),
      truncated: a.text.length > EXCERPT_LENGTH,
    })),
    ...(recent.length > MAX_ANNOUNCEMENTS ? { omitted: recent.length - MAX_ANNOUNCEMENTS } : {}),
  };
}
