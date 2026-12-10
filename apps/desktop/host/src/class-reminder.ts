import type { CourseMeeting } from "@learningxxx/contracts";

/**
 * Class-start reminders from the timetable: a few minutes before a class
 * until shortly after it began, once per class meeting. The alert only
 * suggests recording; the student starts it in the app.
 */

const DAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
/** From this many minutes before the start… */
export const BEFORE_MIN = 5;
/** …until this many minutes after it. */
export const AFTER_MIN = 10;

export interface ClassStart { key: string; courseId: string; title: string; meeting: CourseMeeting }

const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Classes starting around now (Seoul time) that were not suggested yet. */
export function classesStarting(courses: readonly { courseId: string; title: string; meetings: readonly CourseMeeting[] }[], now: Date, sent: ReadonlySet<string>): ClassStart[] {
  const seoul = new Date(now.getTime() + 9 * 3600_000);
  const day = DAYS[seoul.getUTCDay()]!;
  const date = seoul.toISOString().slice(0, 10);
  const at = seoul.getUTCHours() * 60 + seoul.getUTCMinutes();
  const out: ClassStart[] = [];
  for (const c of courses) {
    for (const m of c.meetings) {
      if (m.day !== day) continue;
      const start = minutes(m.start);
      if (at < start - BEFORE_MIN || at > start + AFTER_MIN) continue;
      const key = `${c.courseId}:${date}:${m.start}`;
      if (!sent.has(key)) out.push({ key, courseId: c.courseId, title: c.title, meeting: m });
    }
  }
  return out;
}
