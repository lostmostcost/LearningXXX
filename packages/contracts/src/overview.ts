import type { CourseLearningStatus, LearningItem } from "./learning.ts";
import { isPending, notOpenYet } from "./todos.ts";

/**
 * One course's attendance and grades as the LMS counts them, for the
 * all-courses table. Only what the LMS reports is summed; nothing is guessed.
 */
export interface CourseOverview {
  courseId: string;
  /** Lectures that count toward attendance and are already open. */
  attendance: { total: number; attended: number; absent: number; remaining: number };
  /** Assignments and quizzes that take a submission. */
  work: { total: number; submitted: number; late: number; missed: number };
  /** Released scores only: work the student can see a score for. */
  points: { graded: number; earned: number; possible: number };
  /** The LMS grade page's current total; null when the course hides it, undefined when not read yet. */
  current: { score: number | null; grade: string | null } | null | undefined;
}

/** Work that takes a submission, was not handed in and has closed (or the LMS marks it missing). */
export function missedWork(item: LearningItem, now: Date): boolean {
  if (!item.submission || !isPending(item)) return false;
  const closed = item.lockAt ?? item.dueAt;
  return item.submission.missing || (closed !== null && Date.parse(closed) < now.getTime());
}

export function courseOverview(status: CourseLearningStatus, now: Date): CourseOverview {
  const attendance = { total: 0, attended: 0, absent: 0, remaining: 0 };
  const work = { total: 0, submitted: 0, late: 0, missed: 0 };
  const points = { graded: 0, earned: 0, possible: 0 };
  for (const item of status.items) {
    if (item.usesAttendance && !notOpenYet(item, now)) {
      attendance.total++;
      if (item.attendance === "attendance") attendance.attended++;
      else if (item.attendance === "absent") attendance.absent++;
      else attendance.remaining++;
    }
    const s = item.submission;
    if (s) {
      work.total++;
      if (s.state !== "unsubmitted") work.submitted++;
      if (s.late) work.late++;
      if (missedWork(item, now)) work.missed++;
      if (typeof s.score === "number" && typeof s.pointsPossible === "number" && s.pointsPossible > 0) {
        points.graded++;
        points.earned += s.score;
        points.possible += s.pointsPossible;
      }
    }
  }
  const g = status.grade;
  return {
    courseId: status.courseId, attendance, work, points,
    current: !g ? undefined : g.currentScore !== null || g.currentGrade !== null ? { score: g.currentScore, grade: g.currentGrade } : null,
  };
}
