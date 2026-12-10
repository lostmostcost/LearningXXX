import { createHash } from "node:crypto";
import { courseLabel, duplicateCourseNames, isPending, notOpenYet, type CollectionManifest, type CourseLearningStatus, type CourseMeeting, type LearningItem } from "@learningxxx/contracts";

/**
 * The semester as a calendar file (.ics) the student adds to the calendar
 * they already use (Apple Calendar, Google Calendar, Outlook): work still to
 * do with its deadline, and the weekly class times until the end of term.
 * Exported again, the same items keep the same UID, so calendars that
 * update by UID replace them instead of adding copies.
 */

export interface CalendarCourse { id: string; title: string }
export interface CalendarDeadline { courseId: string; key: string; title: string; kind: string; at: string }
export interface CalendarInput {
  now: Date;
  courses: CalendarCourse[];
  deadlines: CalendarDeadline[];
  meetings: { courseId: string; meetings: CourseMeeting[] }[];
  /** Weekly classes repeat until this day (Seoul). */
  termEnd: Date;
}

const DAY = ["일", "월", "화", "수", "목", "금", "토"] as const;
const BYDAY = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"] as const;
const SEOUL_MS = 9 * 3600_000;

const KIND: Record<LearningItem["kind"], string> = { video: "강의 출석", material: "자료", live: "실시간 강의", file: "파일", assignment: "과제", quiz: "퀴즈", other: "할 일" };

/** The last day of the term this date falls in (KHU calendar, Seoul): June 30, August 31, December 31 or end of February. */
export function termEndOf(now: Date): Date {
  const seoul = new Date(now.getTime() + SEOUL_MS);
  const y = seoul.getUTCFullYear(), m = seoul.getUTCMonth() + 1;
  const end = m >= 3 && m <= 6 ? Date.UTC(y, 5, 30) : m >= 7 && m <= 8 ? Date.UTC(y, 7, 31) : m >= 9 ? Date.UTC(y, 11, 31) : Date.UTC(y, 2, 0);
  return new Date(end + 86_400_000 - 1 - SEOUL_MS);
}

/** Deadlines still ahead and still to do (also work that opens later), from the LMS status. */
export function deadlinesFrom(statuses: readonly CourseLearningStatus[], now: Date, skip: ReadonlySet<string> = new Set()): CalendarDeadline[] {
  const out: CalendarDeadline[] = [];
  for (const status of statuses) {
    for (const item of status.items) {
      const at = item.dueAt ?? item.lockAt;
      if (!at || Date.parse(at) <= now.getTime() || !isPending(item)) continue;
      const key = `${status.courseId}:${item.moduleItemId ?? item.sourceRef ?? item.title}`;
      if (skip.has(key)) continue;
      out.push({ courseId: status.courseId, key, title: item.title, kind: KIND[item.kind] + (notOpenYet(item, now) ? " (열리기 전)" : ""), at });
    }
  }
  return out;
}

/**
 * Collected assignments with a due date that the LMS status does not list
 * (the status could not be read, or the course hides it). Same key as the
 * dashboard's hidden list for collected assignments.
 */
export function assignmentDeadlines(manifest: CollectionManifest, statusRefs: ReadonlySet<string>, now: Date, skip: ReadonlySet<string> = new Set()): CalendarDeadline[] {
  const courseId = manifest.course.id;
  return manifest.items.flatMap((item) => {
    const at = item.assignment?.dueAt;
    if (item.resource.kind !== "assignment" || !at || Date.parse(at) <= now.getTime()) return [];
    if (statusRefs.has(`assignment:${item.resource.sourceId}`)) return [];
    const key = `${courseId}:res:${item.resource.id}`;
    if (skip.has(key)) return [];
    return [{ courseId, key, title: item.resource.title, kind: "과제", at }];
  });
}

export function escapeText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

/** RFC 5545 line folding at 75 octets, never inside a UTF-8 character. */
export function fold(line: string): string {
  const parts: string[] = [];
  let current = "", size = 0;
  for (const ch of line) {
    const bytes = Buffer.byteLength(ch);
    if (size + bytes > (parts.length ? 74 : 75)) { parts.push(current); current = ""; size = 0; }
    current += ch; size += bytes;
  }
  parts.push(current);
  return parts.join("\r\n ");
}

const utcStamp = (d: Date) => d.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
const uid = (value: string) => `${createHash("sha256").update(value).digest("hex").slice(0, 32)}@yolo-univ`;
const local = (y: number, m: number, d: number, hhmm: string) => `${y}${String(m).padStart(2, "0")}${String(d).padStart(2, "0")}T${hhmm.replace(":", "")}00`;

/** The first date (Seoul) on or after `now`'s day that falls on this weekday. */
function firstOn(day: CourseMeeting["day"], now: Date): { y: number; m: number; d: number } {
  const seoul = new Date(now.getTime() + SEOUL_MS);
  const diff = (DAY.indexOf(day) - seoul.getUTCDay() + 7) % 7;
  const first = new Date(Date.UTC(seoul.getUTCFullYear(), seoul.getUTCMonth(), seoul.getUTCDate() + diff));
  return { y: first.getUTCFullYear(), m: first.getUTCMonth() + 1, d: first.getUTCDate() };
}

export function buildCalendar(input: CalendarInput): string {
  const duplicates = duplicateCourseNames(input.courses);
  const title = (id: string) => courseLabel(input.courses.find((c) => c.id === id)?.title ?? "과목", duplicates);
  const stamp = utcStamp(input.now);
  const lines = [
    "BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//YOLO UNIV//Semester//KO", "CALSCALE:GREGORIAN", "METHOD:PUBLISH",
    "X-WR-CALNAME:YOLO UNIV 학기 일정", "X-WR-TIMEZONE:Asia/Seoul",
    "BEGIN:VTIMEZONE", "TZID:Asia/Seoul", "BEGIN:STANDARD", "DTSTART:19700101T000000", "TZOFFSETFROM:+0900", "TZOFFSETTO:+0900", "TZNAME:KST", "END:STANDARD", "END:VTIMEZONE",
  ];
  for (const d of input.deadlines.toSorted((a, b) => a.at.localeCompare(b.at))) {
    const at = new Date(d.at);
    lines.push(
      "BEGIN:VEVENT", `UID:${uid(`due:${d.key}`)}`, `DTSTAMP:${stamp}`,
      `DTSTART:${utcStamp(new Date(at.getTime() - 30 * 60_000))}`, `DTEND:${utcStamp(at)}`,
      `SUMMARY:${escapeText(`[마감] ${d.title}`)}`,
      `DESCRIPTION:${escapeText(`${title(d.courseId)} · ${d.kind}`)}`,
      "TRANSP:TRANSPARENT",
      "BEGIN:VALARM", "ACTION:DISPLAY", `DESCRIPTION:${escapeText(`마감 하루 전: ${d.title}`)}`, "TRIGGER:-PT1430M", "END:VALARM",
      "END:VEVENT",
    );
  }
  const until = utcStamp(input.termEnd);
  for (const { courseId, meetings } of input.meetings) {
    for (const meeting of meetings) {
      const first = firstOn(meeting.day, input.now);
      if (Date.UTC(first.y, first.m - 1, first.d) - SEOUL_MS > input.termEnd.getTime()) continue;
      lines.push(
        "BEGIN:VEVENT", `UID:${uid(`class:${courseId}:${meeting.day}:${meeting.start}`)}`, `DTSTAMP:${stamp}`,
        `DTSTART;TZID=Asia/Seoul:${local(first.y, first.m, first.d, meeting.start)}`,
        `DTEND;TZID=Asia/Seoul:${local(first.y, first.m, first.d, meeting.end)}`,
        `RRULE:FREQ=WEEKLY;BYDAY=${BYDAY[DAY.indexOf(meeting.day)]};UNTIL=${until}`,
        `SUMMARY:${escapeText(title(courseId))}`,
        ...(meeting.place ? [`LOCATION:${escapeText(meeting.place)}`] : []),
        "END:VEVENT",
      );
    }
  }
  lines.push("END:VCALENDAR");
  return lines.map(fold).join("\r\n") + "\r\n";
}
