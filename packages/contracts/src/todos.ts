import { z } from "zod";
import { Id, UtcTimestamp } from "./common.ts";
import type { CourseLearningStatus, LearningItem } from "./learning.ts";

/** 나의 할 일: written by the student, or by their AI for them. */
export const OwnTask = z.object({
  id: Id,
  text: z.string().min(1).max(300),
  done: z.boolean(),
  dueAt: UtcTimestamp.nullable(),
  updatedAt: UtcTimestamp,
});
export type OwnTask = z.infer<typeof OwnTask>;

/**
 * The to-do list as the LMS counts it, shared by the dashboard and the
 * host's deadline notifications so both always agree.
 */
export interface Todo {
  courseId: string;
  item: LearningItem;
  /** The time the user acts against: the due date, or the end of the late period. */
  until: string | null;
  overdue: boolean;
}

/**
 * Things still to do, as the LMS counts them: unsubmitted work, lectures not
 * attended, materials not completed, quizzes not taken. Only items still open
 * (the end date has not passed) and already open (WBS-084) are listed;
 * earliest deadline first.
 */
/** WBS-084: not open yet — the LMS says so, or its start time is still ahead. */
export const notOpenYet = (item: Pick<LearningItem, "period" | "unlockAt">, now: Date): boolean =>
  item.period === "not_open" || (item.unlockAt !== null && Date.parse(item.unlockAt) > now.getTime());

/** WBS-084: work that will open later, kept apart from the to-do list (soonest first). */
export function upcoming(statuses: readonly CourseLearningStatus[], now: Date): Todo[] {
  return statuses.flatMap((status) => status.items.filter((item) => notOpenYet(item, now) && isPending(item))
    .map((item) => ({ courseId: status.courseId, item, until: item.dueAt ?? item.lockAt, overdue: false })))
    .sort((a, b) => (a.item.unlockAt ?? a.until ?? "9999").localeCompare(b.item.unlockAt ?? b.until ?? "9999"));
}

/** Work the LMS says takes no submission. When it names no type at all, that is not known, so the work is kept in sight. */
const nothingToHandIn = (types: readonly string[]): boolean => types.length > 0 && types.every((x) => x === "none" || x === "on_paper");

/** Still to do, as the LMS counts it (unsubmitted, not attended, not completed). */
export const isPending = (item: LearningItem): boolean => item.submission
  ? item.submission.state === "unsubmitted" && !nothingToHandIn(item.submission.types)
  : item.usesAttendance
    ? item.attendance !== "attendance"
    : item.completed === false;

export function todos(statuses: readonly CourseLearningStatus[], now: Date): Todo[] {
  const t = now.getTime();
  const list: Todo[] = [];
  for (const status of statuses) {
    for (const item of status.items) {
      if (notOpenYet(item, now)) continue;
      if (item.lockAt && Date.parse(item.lockAt) <= t) continue;
      if (!isPending(item)) continue;
      const until = item.dueAt ?? item.lockAt;
      list.push({ courseId: status.courseId, item, until, overdue: until !== null && Date.parse(until) <= t });
    }
  }
  return list.sort((a, b) => (a.until ?? "9999").localeCompare(b.until ?? "9999"));
}

