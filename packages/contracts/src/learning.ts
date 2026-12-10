import { z } from "zod";
import { AppError } from "./errors.ts";
import { Id, SchemaVersion, UtcTimestamp } from "./common.ts";

/**
 * CR-054 / WBS-055: what the LMS itself shows as learning progress, read only.
 * Field meanings were measured in WBS-054 (spikes/lms-status/README.md).
 */

export const LearningItemKind = z.enum(["material", "video", "live", "file", "assignment", "quiz", "other"]);
export type LearningItemKind = z.infer<typeof LearningItemKind>;

/** LearningX `attendance_status`: attended, not yet, or absent after the period. */
export const AttendanceState = z.enum(["attendance", "none", "absent"]);
/** LearningX `lecture_period_status`: open, not open yet, or in the late period. */
export const LecturePeriod = z.enum(["open", "not_open", "late_after"]);
export const SubmissionState = z.enum(["unsubmitted", "submitted", "pending_review", "graded"]);

export const LearningItem = z.object({
  /** Canvas module item id of the weekly-learning entry; opens the LMS page for it. Absent for items only Canvas lists. */
  moduleItemId: z.string().min(1).optional(),
  kind: LearningItemKind,
  title: z.string().min(1).max(300),
  /** The week (LearningX module) it sits in, as the LMS labels it. */
  weekLabel: z.string().max(200).optional(),
  /**
   * Joins the item to collected material: `commons:<contentId>` for LearningX
   * files (same as the manifest's sourceId), `assignment:<canvasId>` for assignments.
   */
  sourceRef: z.string().min(1).max(200).optional(),
  /** null where the LMS cannot judge completion for this item. */
  completed: z.boolean().nullable(),
  attendance: AttendanceState.nullable(),
  /** Counts toward attendance. */
  usesAttendance: z.boolean(),
  period: LecturePeriod.nullable(),
  unlockAt: UtcTimestamp.nullable(),
  dueAt: UtcTimestamp.nullable(),
  lockAt: UtcTimestamp.nullable(),
  /** Videos: seconds watched as the LMS counts them, and the video length. */
  progressSec: z.number().nonnegative().optional(),
  durationSec: z.number().positive().optional(),
  submission: z
    .object({
      state: SubmissionState,
      submittedAt: UtcTimestamp.nullable(),
      late: z.boolean(),
      missing: z.boolean(),
      attempt: z.number().int().nonnegative().nullable(),
      /** Canvas submission types, e.g. online_upload. */
      types: z.array(z.string().max(40)).max(10),
      allowedExtensions: z.array(z.string().max(20)).max(50),
      /** -1 = unlimited. */
      allowedAttempts: z.number().int().nullable(),
      /** The score as the LMS shows it to the student; null until graded and released. */
      score: z.number().nullable().optional(),
      /** Points the assignment is out of; null or absent when it is not scored. */
      pointsPossible: z.number().nonnegative().nullable().optional(),
    })
    .optional(),
  quiz: z
    .object({
      /** WBS-059: Canvas quiz id, to open the quiz page when the weekly page does not list it. */
      quizId: z.string().regex(/^\d{1,20}$/).optional(),
      /** Needs the school's lockdown browser; cannot be taken in an app window. */
      lockdownBrowser: z.boolean(),
      allowedAttempts: z.number().int().nullable(),
      questionCount: z.number().int().nonnegative().nullable(),
    })
    .optional(),
});
export type LearningItem = z.infer<typeof LearningItem>;

export const CourseLearningStatus = z.object({
  schemaVersion: SchemaVersion,
  courseId: Id,
  fetchedAt: UtcTimestamp,
  items: z.array(LearningItem),
  /** Parts that could not be read (e.g. a course with quizzes turned off); the rest still shows. */
  errors: z.array(AppError),
  /**
   * The course total as the LMS grade page shows it to the student (graded work
   * so far). Absent when not read; fields null when the instructor hides it.
   */
  grade: z.object({ currentScore: z.number().nullable(), currentGrade: z.string().max(20).nullable() }).optional(),
});
export type CourseLearningStatus = z.infer<typeof CourseLearningStatus>;

/** WBS-082/085: one weekly class meeting as a syllabus states it (Seoul time). */
export const CourseMeeting = z.object({
  day: z.enum(["월", "화", "수", "목", "금", "토", "일"]),
  start: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  end: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/),
  place: z.string().max(100).optional(),
}).refine((m) => m.start < m.end, { message: "end after start" });
export type CourseMeeting = z.infer<typeof CourseMeeting>;

/** WBS-086: the student's memo of a course week, with an AI-tidied copy beside it when asked. */
export const Memo = z.object({
  text: z.string(), updatedAt: z.string().nullable(),
  cleaned: z.object({ text: z.string(), at: z.string() }).optional(),
  /** The text before the tidied copy was used can be brought back. */
  canUndo: z.boolean(),
});
export type Memo = z.infer<typeof Memo>;

/**
 * WBS-107: a course syllabus the app read itself (the school's syllabus page,
 * the LMS syllabus text, or a syllabus file posted in the LMS), turned into
 * sections without AI. Each school form differs, so blocks are generic:
 * label/value fields, tables and plain text. The highlights are found by
 * column and label names, not by course.
 */
export const SyllabusBlock = z.discriminatedUnion("type", [
  z.object({ type: z.literal("fields"), fields: z.array(z.object({ label: z.string(), value: z.string() })) }),
  z.object({ type: z.literal("table"), head: z.array(z.string()), rows: z.array(z.array(z.string())) }),
  z.object({ type: z.literal("text"), text: z.string() }),
]);
export type SyllabusBlock = z.infer<typeof SyllabusBlock>;
export const SyllabusDoc = z.object({
  title: z.string(),
  sections: z.array(z.object({ heading: z.string(), blocks: z.array(SyllabusBlock) })),
  /** Instructor, contact, time/room, credits… in the order the page gives them. */
  facts: z.array(z.object({ label: z.string(), value: z.string(), hidden: z.boolean().optional() })),
  grading: z.array(z.object({ item: z.string(), share: z.string(), weight: z.number().nullable(), note: z.string().optional() })),
  weeks: z.array(z.object({ label: z.string(), date: z.string().optional(), topic: z.string(), note: z.string().optional() })),
  books: z.array(z.string()),
});
export type SyllabusDoc = z.infer<typeof SyllabusDoc>;
export const SyllabusSource = z.object({
  id: z.string().regex(/^[0-9a-f]{16}$/),
  /** school: the school's syllabus page linked from the LMS; lms: the LMS syllabus text itself; file: a syllabus file in the LMS. */
  kind: z.enum(["school", "lms", "file"]),
  label: z.string(),
  url: z.string().url().optional(),
  resourceId: Id.optional(),
  fetchedAt: z.string().optional(),
  doc: SyllabusDoc.optional(),
  /** The page as received (HTML), for "원본 보기"; shown through the safe rich-text renderer. */
  original: z.string().optional(),
  error: z.string().optional(),
});
export type SyllabusSource = z.infer<typeof SyllabusSource>;
export const CourseSyllabus = z.object({ sources: z.array(SyllabusSource), refreshedAt: z.string().optional() });
export type CourseSyllabus = z.infer<typeof CourseSyllabus>;

/**
 * WBS-119: one touch on the dashboard catches up on what is stacked there —
 * unviewed LMS materials get the LMS view record (owner decision 2026-12-06,
 * replacing CR-054's "opened in the app only" for this explicit action), and
 * online lectures without a transcript are downloaded one after another and
 * transcribed on this Mac. Lecture attendance is never recorded.
 */
export const CatchUpStepKind = z.enum(["view", "download", "transcribe"]);
export const CatchUpStep = z.object({
  kind: CatchUpStepKind,
  courseId: Id,
  courseTitle: z.string().max(300),
  title: z.string().max(300),
  /** view: the LMS module item; download: the lecture source; transcribe: the downloaded original. */
  ref: z.string().min(1).max(200),
  state: z.enum(["waiting", "running", "done", "failed", "skipped"]),
  message: z.string().max(300).optional(),
});
export type CatchUpStep = z.infer<typeof CatchUpStep>;
export const CatchUpPlan = z.object({
  planId: Id,
  steps: z.array(CatchUpStep),
  /** Transcription is paused on this Mac; starting the plan resumes it. */
  transcriptionPaused: z.boolean(),
  /** Courses whose LMS status or lecture list could not be read; the rest is still planned. */
  problems: z.array(z.object({ courseTitle: z.string().max(300), message: z.string().max(300) })),
});
export type CatchUpPlan = z.infer<typeof CatchUpPlan>;
export const CatchUpState = z.object({
  phase: z.enum(["idle", "running", "done", "cancelled", "stopped"]),
  steps: z.array(CatchUpStep),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  /** Why the run ended early (account change, app quitting). */
  message: z.string().max(300).optional(),
  transcriptionPaused: z.boolean(),
});
export type CatchUpState = z.infer<typeof CatchUpState>;

/**
 * WBS-121 (CR-054 policy updated 2026-12-09): online lectures played one after
 * another in the LMS's own player, either in a visible window or in a hidden
 * muted background window according to the user's toggle. The app presses the
 * player's own play and speed buttons and moves to the next lecture when one
 * ends without auto-pausing for window visibility or idle time. The player
 * reports progress to the LMS as always; the app sends nothing itself and never
 * seeks or skips.
 */
export const WATCH_RATES = [1, 1.25, 1.5, 2] as const;
export const WatchRate = z.union([z.literal(1), z.literal(1.25), z.literal(1.5), z.literal(2)]);
export type WatchRate = z.infer<typeof WatchRate>;
export const WatchStep = z.object({
  courseId: Id,
  courseTitle: z.string().max(300),
  title: z.string().max(300),
  /** The LMS module item of the lecture. */
  ref: z.string().min(1).max(200),
  state: z.enum(["waiting", "running", "done", "failed", "skipped"]),
  message: z.string().max(300).optional(),
});
export type WatchStep = z.infer<typeof WatchStep>;
export const WatchPlan = z.object({
  planId: Id,
  steps: z.array(WatchStep),
  problems: z.array(z.object({ courseTitle: z.string().max(300), message: z.string().max(300) })),
});
export type WatchPlan = z.infer<typeof WatchPlan>;
export const WatchState = z.object({
  phase: z.enum(["idle", "running", "done", "cancelled", "stopped"]),
  steps: z.array(WatchStep),
  rate: WatchRate.optional(),
  /** True while playing in a hidden muted background window; false when the browser window is shown. */
  background: z.boolean().optional(),
  startedAt: z.string().optional(),
  finishedAt: z.string().optional(),
  /** Why the run ended early (window closed, another lecture opened, account change). */
  message: z.string().max(300).optional(),
});
export type WatchState = z.infer<typeof WatchState>;
