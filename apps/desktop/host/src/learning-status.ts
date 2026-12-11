import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AppError, CourseLearningStatus, SCHEMA_VERSION } from "@learningxxx/contracts";
import type { LearningItem } from "@learningxxx/contracts";
import type { Course, ErrorCode } from "@learningxxx/contracts";

/**
 * CR-054 / WBS-055: learning progress as the LMS itself shows it ("완료",
 * "출석", deadlines, submission state), read only. Field meanings come from
 * the WBS-054 measurement (spikes/lms-status/README.md). The only write is
 * WBS-056's view record, and even that is sent by the LMS's own viewer.
 */

export { utc, VIDEO_CONTENT_TYPES, lectureVideos, mapLearningX, watchedSeconds, gradeOf, mergeCanvas } from "@learningxxx/collector";
import { gradeOf, mapLearningX, mergeCanvas, watchedSeconds } from "@learningxxx/collector";

export interface LearningSources {
  modules: (sourceCourseId: string) => Promise<unknown[]>;
  attendanceItem: (sourceCourseId: string, itemId: string) => Promise<unknown>;
  assignments: (sourceCourseId: string) => Promise<unknown[]>;
  quizzes: (sourceCourseId: string) => Promise<unknown[]>;
  /** The student's own enrollments in the course (for the current total); optional. */
  enrollments?: (sourceCourseId: string) => Promise<unknown[]>;
}

export interface LearningStatusOptions {
  root: string;
  sources: LearningSources;
  ensureSignedIn: () => Promise<void>;
  courses: () => Promise<Course[]>;
  accountKey: () => string | undefined;
  now?: () => Date;
  /** A cached status younger than this is served without asking the LMS. */
  maxAgeMs?: number;
  /**
   * WBS-056: open the LMS item page out of sight in the sign-in session and
   * resolve "recorded" once the LMS viewer itself has reported the view,
   * "sign_in" when the LMS wants a school sign-in the app could not do, and
   * "failed" otherwise. Absent, view records are not offered.
   */
  openItemPage?: (page: { sourceCourseId: string; moduleItemId: string }) => Promise<"recorded" | "sign_in" | "failed">;
  /** WBS-057/059: open an LMS page (a lecture or a quiz) in the watch window (visible by default, or hidden background when requested); resolves when closed. */
  openWatchWindow?: (page: { sourceCourseId: string; title: string } & ({ moduleItemId: string } | { quizId: string }), options?: { background?: boolean }) => Promise<void>;
  /** WBS-057: after the watch window closed and the status was read again. */
  onWatchClosed?: (courseId: string, moduleItemId: string) => void;
}

function fail(code: ErrorCode, message: string, retryable = false): never {
  throw Object.assign(new Error(message), { appError: AppError.parse({ code, message, retryable }) });
}

function appError(error: unknown, part: string): AppError {
  const known = (error as { appError?: { code?: string } }).appError?.code;
  const code: ErrorCode = known === "AUTH_REQUIRED" ? "AUTH_REQUIRED" : "DOWNLOAD_FAILED";
  return AppError.parse({ code, message: `${part}을(를) 읽지 못했습니다.`, retryable: code !== "AUTH_REQUIRED" });
}

export class LearningStatusService {
  readonly #o: LearningStatusOptions;
  readonly #inflight = new Map<string, Promise<CourseLearningStatus>>();
  readonly #views = new Map<string, Promise<CourseLearningStatus | undefined>>();
  /** One hidden LMS page at a time. */
  #viewQueue: Promise<unknown> = Promise.resolve();

  constructor(options: LearningStatusOptions) {
    this.#o = options;
  }

  #file(account: string, courseId: string): string {
    return join(this.#o.root, account, `${courseId}.json`);
  }

  #cached(account: string, courseId: string): CourseLearningStatus | undefined {
    try {
      const parsed = CourseLearningStatus.safeParse(JSON.parse(readFileSync(this.#file(account, courseId), "utf8")));
      return parsed.success && parsed.data.courseId === courseId ? parsed.data : undefined;
    } catch {
      return undefined;
    }
  }

  async status(courseId: string, refresh = false): Promise<CourseLearningStatus | undefined> {
    const account = this.#o.accountKey();
    if (!account) return undefined;
    const course = (await this.#o.courses()).find((c) => c.id === courseId && c.accountKey === account);
    if (!course) return undefined;
    const cached = this.#cached(account, courseId);
    const now = (this.#o.now ?? (() => new Date()))();
    const age = cached ? now.getTime() - Date.parse(cached.fetchedAt) : Infinity;
    if (cached && !refresh && age >= 0 && age < (this.#o.maxAgeMs ?? 10 * 60_000)) return cached;
    const key = `${account}:${courseId}`;
    const running = this.#inflight.get(key);
    if (running) return running;
    const work = this.#read(account, course, now).finally(() => this.#inflight.delete(key));
    this.#inflight.set(key, work);
    return work;
  }

  /**
   * CR-054 / WBS-056: the user opened this LMS material in the app, so let the
   * LMS record the view the way its own viewer does. Only PDF materials
   * ("material") that are open and not yet complete qualify — never videos,
   * whose attendance needs real watching (WBS-057). Returns the status read
   * again afterwards.
   */
  async recordView(courseId: string, moduleItemId: string): Promise<CourseLearningStatus | undefined> {
    const open = this.#o.openItemPage;
    if (!open) fail("NOT_FOUND", "열람 기록을 쓸 수 없습니다.");
    const account = this.#o.accountKey();
    const course = account ? (await this.#o.courses()).find((c) => c.id === courseId && c.accountKey === account) : undefined;
    if (!account || !course) fail("NOT_FOUND", "과목을 찾을 수 없습니다.");
    const key = `${account}:${courseId}:${moduleItemId}`;
    const running = this.#views.get(key);
    if (running) return running;
    const work = (async () => {
      const before = await this.status(courseId);
      const item = before?.items.find((i) => i.moduleItemId === moduleItemId);
      if (!item || item.kind !== "material") fail("SCOPE_VIOLATION", "열람 기록은 LMS 강의 자료(PDF)에만 남깁니다.");
      if (item.completed === true) return before;
      if (item.completed === null || item.period === "not_open") fail("SCOPE_VIOLATION", "LMS가 아직 열람을 받지 않는 자료입니다.");
      if (item.lockAt && Date.parse(item.lockAt) <= (this.#o.now ?? (() => new Date()))().getTime()) fail("SCOPE_VIOLATION", "열람 기간이 끝난 자료입니다.");
      const turn = this.#viewQueue.then(async () => {
        await this.#o.ensureSignedIn().catch(() => undefined);
        return open({ sourceCourseId: course.sourceCourseId, moduleItemId });
      });
      this.#viewQueue = turn.catch(() => undefined);
      const result = await turn;
      if (result === "sign_in") fail("AUTH_REQUIRED", "LMS 페이지가 학교 로그인을 요구합니다. 설정에서 학교 로그인을 다시 한 뒤 시도하세요.");
      if (result !== "recorded") fail("DOWNLOAD_FAILED", "LMS가 열람을 기록하지 않았습니다. 잠시 후 다시 시도하세요.", true);
      // The account may have changed while the page was open.
      if (this.#o.accountKey() !== account) return undefined;
      return this.status(courseId, true);
    })().finally(() => this.#views.delete(key));
    this.#views.set(key, work);
    return work;
  }

  /**
   * CR-054 / WBS-057: the user wants to watch an online lecture. Only LMS video
   * or live items that are open qualify. The window is the official LMS page
   * the user watches; the app reports nothing itself. When it closes, the
   * status is read again so the attendance shown matches the LMS.
   */
  async watch(courseId: string, moduleItemId: string, options?: { background?: boolean }): Promise<void> {
    const open = this.#o.openWatchWindow;
    if (!open) fail("NOT_FOUND", "LMS 시청 창을 열 수 없습니다.");
    const account = this.#o.accountKey();
    const course = account ? (await this.#o.courses()).find((c) => c.id === courseId && c.accountKey === account) : undefined;
    if (!account || !course) fail("NOT_FOUND", "과목을 찾을 수 없습니다.");
    const item = (await this.status(courseId))?.items.find((i) => i.moduleItemId === moduleItemId);
    if (!item || (item.kind !== "video" && item.kind !== "live")) fail("SCOPE_VIOLATION", "LMS 동영상 강의만 시청 창으로 엽니다.");
    if (item.period === "not_open") fail("SCOPE_VIOLATION", "아직 열리지 않은 강의입니다.");
    await this.#o.ensureSignedIn().catch(() => undefined);
    const closed = open({ sourceCourseId: course.sourceCourseId, moduleItemId, title: item.title.slice(0, 120) }, options);
    void closed.then(async () => {
      if (this.#o.accountKey() !== account) return;
      await this.status(courseId, true).catch(() => undefined);
      this.#o.onWatchClosed?.(courseId, moduleItemId);
    });
  }

  /**
   * CR-054 / WBS-059: opens a quiz's own LMS page in a visible window so the
   * user takes it there themselves; the app never answers or submits. A quiz
   * that needs the school's lockdown browser cannot be taken in an app window.
   * Closing the window reads the status again.
   */
  async openQuiz(courseId: string, ref: { moduleItemId?: string | undefined; quizId?: string | undefined }): Promise<void> {
    const open = this.#o.openWatchWindow;
    if (!open) fail("NOT_FOUND", "LMS 퀴즈 창을 열 수 없습니다.");
    const account = this.#o.accountKey();
    const course = account ? (await this.#o.courses()).find((c) => c.id === courseId && c.accountKey === account) : undefined;
    if (!account || !course) fail("NOT_FOUND", "과목을 찾을 수 없습니다.");
    const item = (await this.status(courseId))?.items.find((i) => i.kind === "quiz" && ((ref.moduleItemId && i.moduleItemId === ref.moduleItemId) || (ref.quizId && i.quiz?.quizId === ref.quizId)));
    if (!item) fail("SCOPE_VIOLATION", "LMS 퀴즈만 열 수 있습니다.");
    if (item.quiz?.lockdownBrowser) fail("SCOPE_VIOLATION", "이 퀴즈는 학교 전용 브라우저(LockDown Browser)가 필요합니다. 그 브라우저에서 LMS로 응시하세요.");
    const target = item.moduleItemId ? { moduleItemId: item.moduleItemId } : item.quiz?.quizId ? { quizId: item.quiz.quizId } : fail("NOT_FOUND", "퀴즈 페이지 주소를 알 수 없습니다. LMS에서 직접 여세요.");
    await this.#o.ensureSignedIn().catch(() => undefined);
    const closed = open({ sourceCourseId: course.sourceCourseId, title: item.title.slice(0, 120), ...target });
    void closed.then(async () => {
      if (this.#o.accountKey() !== account) return;
      await this.status(courseId, true).catch(() => undefined);
      this.#o.onWatchClosed?.(courseId, item.moduleItemId ?? `quiz:${target.quizId ?? ""}`);
    });
  }

  async #read(account: string, course: Course, now: Date): Promise<CourseLearningStatus> {
    const { sources } = this.#o;
    const errors: AppError[] = [];
    await this.#o.ensureSignedIn().catch(() => undefined);
    let items: LearningItem[] = [];
    try {
      const mapped = mapLearningX(await sources.modules(course.sourceCourseId));
      items = mapped.items;
      // A few at a time: one detail call per video.
      const pending = [...mapped.detailIds];
      const worker = async () => {
        for (let next = pending.shift(); next; next = pending.shift()) {
          const [index, id] = next;
          try {
            const seconds = watchedSeconds(await sources.attendanceItem(course.sourceCourseId, id));
            if (seconds !== undefined) items[index] = { ...items[index]!, progressSec: seconds };
          } catch {
            // The badge still shows; only the watched time is missing.
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    } catch (error) {
      errors.push(appError(error, "주차학습 상태"));
    }
    const assignments = await sources.assignments(course.sourceCourseId).catch((error: unknown) => (errors.push(appError(error, "과제 제출 상태")), []));
    const quizzes = await sources.quizzes(course.sourceCourseId).catch(() => [] as unknown[]); // some courses turn quizzes off
    // The total is extra: a course that does not show it still has everything else.
    const grade = sources.enrollments ? gradeOf(await sources.enrollments(course.sourceCourseId).catch(() => [] as unknown[])) : undefined;
    const status = CourseLearningStatus.parse({
      schemaVersion: SCHEMA_VERSION,
      courseId: course.id,
      fetchedAt: now.toISOString().replace(/\.\d{3}Z$/, "Z"),
      items: mergeCanvas(items, assignments, quizzes),
      errors,
      ...(grade ? { grade } : {}),
    });
    // Keep the last good reading when the LMS could not be read at all.
    const previous = this.#cached(account, course.id);
    if (errors.length && !status.items.length && previous) return { ...previous, errors };
    const file = this.#file(account, course.id);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(`${file}.tmp`, JSON.stringify(status));
    renameSync(`${file}.tmp`, file);
    return status;
  }
}

/** Counts only, for the --learning-status-dump check: no titles or dates leave the app. */
export function summarizeLearning(status: CourseLearningStatus): Record<string, unknown> {
  const count = (pick: (i: LearningItem) => unknown) => {
    const tally: Record<string, number> = {};
    for (const item of status.items) tally[String(pick(item))] = (tally[String(pick(item))] ?? 0) + 1;
    return tally;
  };
  return {
    items: status.items.length,
    kinds: count((i) => i.kind),
    completed: count((i) => i.completed),
    attendance: count((i) => i.attendance),
    submission: count((i) => i.submission?.state ?? "-"),
    withDue: status.items.filter((i) => i.dueAt).length,
    watchedVideos: status.items.filter((i) => i.progressSec !== undefined).length,
    errors: status.errors.map((e) => e.code),
    scored: status.items.filter((i) => typeof i.submission?.score === "number").length,
    courseTotal: status.grade ? (status.grade.currentScore !== null || status.grade.currentGrade !== null ? "shown" : "hidden") : "unread",
  };
}
