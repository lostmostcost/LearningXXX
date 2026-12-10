import { courseLabel, duplicateCourseNames } from "@learningxxx/contracts";
import { randomUUID } from "node:crypto";
import type { CatchUpPlan, CatchUpState, CatchUpStep, Course, CourseLearningStatus, IpcResponse, LearningItem } from "@learningxxx/contracts";

/**
 * WBS-119: one touch on the dashboard catches up on everything stacked there,
 * across every course of the signed-in account:
 *
 * 1. LMS materials not viewed yet get the LMS view record, one at a time
 *    (the same hidden LMS page as WBS-056; owner decision 2026-12-06).
 * 2. Downloaded lectures whose transcription failed or was stopped are queued again.
 * 3. Online lectures without a transcript are downloaded one after another;
 *    each is queued for transcription on this Mac as soon as it arrives.
 * 4. The run follows those transcriptions until each has finished.
 *
 * The student first sees the plan and confirms it; only that plan runs.
 * Lecture attendance is never recorded (CR-054). A failed step is shown and
 * the next one still runs, except that a school sign-in or full-disk failure
 * skips the rest of the same kind. An account change or app quit stops the run.
 */

type Media = Pick<IpcResponse<"media.list">, "assets" | "recordings" | "jobs" | "transcripts" | "downloads" | "removed">;
type Video = IpcResponse<"media.videos">["videos"][number];

export interface CatchUpOptions {
  accountKey: () => string | undefined;
  courses: () => Promise<Course[]>;
  status: (courseId: string, refresh: boolean) => Promise<CourseLearningStatus | undefined>;
  recordView: (courseId: string, moduleItemId: string) => Promise<unknown>;
  videos: (courseId: string) => Promise<{ videos: Video[] }>;
  media: (courseId: string) => Promise<Media>;
  download: (courseId: string, sourceId: string) => Promise<{ downloadId: string }>;
  waitDownload: (downloadId: string) => Promise<void>;
  cancelDownload: (courseId: string, downloadId: string) => Promise<unknown>;
  retryTranscription: (courseId: string, jobId: string) => Promise<unknown>;
  transcriptionPaused: () => boolean;
  resumeTranscription: () => Promise<unknown>;
  now?: () => Date;
  /** How often transcriptions are checked while followed (default 5 s). */
  pollMs?: number;
}

/** The dashboard's hidden-item key (hidden-todos.ts `itemKey`). */
export const itemKey = (courseId: string, item: Pick<LearningItem, "moduleItemId" | "sourceRef" | "title">) => `${courseId}:${item.moduleItemId ?? item.sourceRef ?? item.title}`;

/** An LMS material the LMS still counts as not viewed, open now (same rule as the viewer's record, WBS-056). */
export function unviewed(item: LearningItem, now: Date): item is LearningItem & { moduleItemId: string } {
  const t = now.getTime();
  return item.kind === "material" && !!item.moduleItemId && item.completed === false && item.period !== "not_open"
    && !(item.unlockAt && Date.parse(item.unlockAt) > t) && !(item.lockAt && Date.parse(item.lockAt) <= t);
}

const DOWNLOAD_FAILED: Record<string, string> = {
  UNSUPPORTED_FORMAT: "학교가 받을 수 있는 MP4를 제공하지 않습니다.",
  AUTH_REQUIRED: "학교 로그인이 필요합니다. 설정에서 다시 로그인하세요.",
  DISK_FULL: "디스크 공간이 부족합니다.",
  SOURCE_CHANGED: "학교 영상 서버 응답이 바뀌었습니다.",
  RUN_INTERRUPTED: "받는 중 앱이 종료됐습니다.",
};
/** After these, the next downloads would fail the same way. */
const STOPS_DOWNLOADS = new Set(["AUTH_REQUIRED", "DISK_FULL"]);

const messageOf = (error: unknown) => ((error as { appError?: { message?: string } }).appError?.message ?? "실패했습니다.").slice(0, 300);
const codeOf = (error: unknown) => (error as { appError?: { code?: string } }).appError?.code;

/**
 * The lecture's original on this Mac, if any, and whether a transcript of it
 * exists (kept even after the original was deleted). A recording the student
 * linked to this lecture counts as the lecture: one made in class, or one
 * imported with the transcript another program already made (WBS-120), so the
 * lecture is not downloaded and transcribed a second time.
 */
function lectureOnMac(media: Media, sourceId: string) {
  const removed = new Set(media.removed ?? []);
  const linked = media.recordings.filter((r) => r.lectureSourceId === sourceId && r.status !== "failed");
  const recordingIds = new Set(linked.map((r) => r.id));
  const videos = media.assets.filter((a) => a.source.type === "lms_video" && a.source.sourceId === sourceId);
  const recorded = media.assets.filter((a) => a.source.type === "recording" && recordingIds.has(a.source.recordingId));
  const mine = [...videos, ...recorded];
  const transcribed = mine.some((a) => media.transcripts.some((t) => t.sourceAssetId === a.id));
  // A video download is preferred; a linked recording's original stands in for it.
  const asset = videos.find((a) => !removed.has(a.id)) ?? recorded.find((a) => !removed.has(a.id));
  return { asset, transcribed, linked: linked.length > 0 };
}

const lastJob = (media: Media, assetId: string) => media.jobs.filter((j) => j.sourceAssetId === assetId).toSorted((a, b) => a.updatedAt.localeCompare(b.updatedAt)).at(-1);

export class CatchUpService {
  readonly #o: CatchUpOptions;
  #plan: { id: string; account: string; steps: CatchUpStep[] } | undefined;
  #state: CatchUpState = { phase: "idle", steps: [], transcriptionPaused: false };
  #abort: AbortController | undefined;
  #current: { courseId: string; downloadId: string } | undefined;
  #done: Promise<void> = Promise.resolve();

  constructor(options: CatchUpOptions) { this.#o = options; }

  #now(): Date { return this.#o.now?.() ?? new Date(); }
  #stamp(): string { return this.#now().toISOString().replace(/\.\d{3}Z$/, "Z"); }

  status(): CatchUpState {
    return { ...this.#state, steps: this.#state.steps.map((s) => ({ ...s })), transcriptionPaused: this.#o.transcriptionPaused() };
  }

  /** Resolves when the current run has ended (tests, quit). */
  idle(): Promise<void> { return this.#done; }

  /** Reads every course afresh and lists what one touch would do; nothing is changed. */
  async plan(skip: readonly string[] = []): Promise<CatchUpPlan> {
    const account = this.#o.accountKey();
    if (!account) throw Object.assign(new Error("no account"), { appError: { code: "AUTH_REQUIRED", message: "학교 자료를 먼저 수집해 계정을 확인하세요.", retryable: false } });
    const hidden = new Set(skip);
    const courses = (await this.#o.courses()).filter((c) => c.accountKey === account);
    const views: CatchUpStep[] = [], retries: CatchUpStep[] = [], downloads: CatchUpStep[] = [];
    const problems: CatchUpPlan["problems"] = [];
    const now = this.#now();
    const duplicateNames = duplicateCourseNames(courses);
    for (const course of courses) {
      const base = { courseId: course.id, courseTitle: courseLabel(course.title, duplicateNames).slice(0, 300), state: "waiting" as const };
      let status: CourseLearningStatus | undefined;
      try { status = await this.#o.status(course.id, true); }
      catch (error) { problems.push({ courseTitle: base.courseTitle, message: `LMS 상태: ${messageOf(error)}` }); }
      if (status?.errors.length) problems.push({ courseTitle: base.courseTitle, message: `LMS 상태 일부: ${status.errors[0]!.message.slice(0, 280)}` });
      for (const item of status?.items ?? []) {
        if (!unviewed(item, now) || hidden.has(itemKey(course.id, item))) continue;
        views.push({ ...base, kind: "view", title: item.title.slice(0, 300), ref: item.moduleItemId });
      }
      let videos: Video[];
      try { videos = (await this.#o.videos(course.id)).videos; }
      catch (error) { problems.push({ courseTitle: base.courseTitle, message: `동영상 강의: ${messageOf(error)}` }); continue; }
      if (!videos.length) continue;
      let media: Media;
      try { media = await this.#o.media(course.id); }
      catch (error) { problems.push({ courseTitle: base.courseTitle, message: `이 Mac의 영상: ${messageOf(error)}` }); continue; }
      for (const video of videos) {
        // A lecture the student took off the dashboard list stays as it is.
        const lms = status?.items.find((i) => i.sourceRef === `commons:${video.sourceId}`);
        if (lms && hidden.has(itemKey(course.id, lms))) continue;
        const { asset, transcribed, linked } = lectureOnMac(media, video.sourceId);
        if (transcribed) continue;
        const step = { ...base, title: video.title.slice(0, 300), ref: video.sourceId };
        if (asset) retries.push({ ...step, kind: "transcribe" });
        // A linked recording still being made or whose original was deleted: the lecture is covered.
        else if (linked) continue;
        else downloads.push({ ...step, kind: "download" }, { ...step, kind: "transcribe" });
      }
    }
    // Waiting transcriptions start before the long downloads.
    const steps = [...views, ...retries, ...downloads];
    this.#plan = { id: randomUUID(), account, steps };
    return { planId: this.#plan.id, steps: steps.map((s) => ({ ...s })), transcriptionPaused: this.#o.transcriptionPaused(), problems };
  }

  /** Runs the confirmed plan in the background; the state is read with `status`. */
  start(planId: string): CatchUpState {
    if (this.#state.phase === "running") throw Object.assign(new Error("busy"), { appError: { code: "INVALID_REQUEST", message: "이미 한 번에 처리하는 중입니다.", retryable: false } });
    const plan = this.#plan;
    if (!plan || plan.id !== planId || plan.account !== this.#o.accountKey()) throw Object.assign(new Error("stale plan"), { appError: { code: "INVALID_REQUEST", message: "확인한 목록이 바뀌었습니다. 다시 확인하세요.", retryable: false } });
    this.#plan = undefined;
    const abort = new AbortController();
    this.#abort = abort;
    this.#state = { phase: "running", steps: plan.steps.map((s) => ({ ...s })), startedAt: this.#stamp(), transcriptionPaused: false };
    this.#done = this.#run(plan.account, abort.signal).catch((error) => { this.#finish("stopped", messageOf(error)); });
    return this.status();
  }

  /** Stops after the current step; queued transcriptions keep their place in the transcription queue. */
  async cancel(): Promise<CatchUpState> {
    if (this.#state.phase === "running") {
      this.#abort?.abort();
      const current = this.#current;
      if (current) await this.#o.cancelDownload(current.courseId, current.downloadId).catch(() => undefined);
      await this.#done;
    }
    return this.status();
  }

  /** App quit or account change. */
  async stop(): Promise<void> { await this.cancel(); }

  #finish(phase: CatchUpState["phase"], message?: string): void {
    if (this.#state.phase !== "running") return;
    const reason = phase === "cancelled" ? "취소했습니다." : message ?? "중단했습니다.";
    for (const s of this.#state.steps) if (s.state === "waiting" || s.state === "running") { s.state = "skipped"; s.message = reason; }
    this.#state = { ...this.#state, phase, finishedAt: this.#stamp(), ...(message ? { message } : {}) };
    this.#abort = undefined;
  }

  /** Throws when the run must end; called before each step. */
  #check(account: string, signal: AbortSignal): void {
    if (signal.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
    if (this.#o.accountKey() !== account) throw Object.assign(new Error("account"), { appError: { message: "계정이 바뀌어 중단했습니다." } });
  }

  async #run(account: string, signal: AbortSignal): Promise<void> {
    try {
      const steps = this.#state.steps;
      if (steps.some((s) => s.kind !== "view") && this.#o.transcriptionPaused()) await this.#o.resumeTranscription();
      await this.#views(steps.filter((s) => s.kind === "view"), account, signal);
      await this.#retries(steps.filter((s) => s.kind === "transcribe" && !steps.some((d) => d.kind === "download" && d.courseId === s.courseId && d.ref === s.ref)), account, signal);
      await this.#downloads(steps, account, signal);
      await this.#follow(steps, account, signal);
      this.#finish("done");
    } catch (error) {
      if ((error as { cancelled?: boolean }).cancelled || signal.aborted) this.#finish("cancelled");
      else this.#finish("stopped", messageOf(error));
    }
  }

  async #views(steps: CatchUpStep[], account: string, signal: AbortSignal): Promise<void> {
    let blocked: string | undefined;
    for (const step of steps) {
      this.#check(account, signal);
      if (blocked) { step.state = "skipped"; step.message = blocked; continue; }
      step.state = "running";
      try {
        await this.#o.recordView(step.courseId, step.ref);
        step.state = "done";
      } catch (error) {
        step.state = "failed"; step.message = messageOf(error);
        if (codeOf(error) === "AUTH_REQUIRED") blocked = "학교 로그인이 필요해 건너뛰었습니다.";
      }
    }
  }

  async #retries(steps: CatchUpStep[], account: string, signal: AbortSignal): Promise<void> {
    for (const step of steps) {
      this.#check(account, signal);
      try {
        const media = await this.#o.media(step.courseId);
        const { asset } = lectureOnMac(media, step.ref);
        const job = asset ? lastJob(media, asset.id) : undefined;
        if (job && (job.status === "failed" || job.status === "cancelled")) await this.#o.retryTranscription(step.courseId, job.id);
      } catch (error) { step.state = "failed"; step.message = messageOf(error); }
    }
  }

  async #downloads(steps: CatchUpStep[], account: string, signal: AbortSignal): Promise<void> {
    let blocked: string | undefined;
    const transcribeOf = (d: CatchUpStep) => steps.find((s) => s.kind === "transcribe" && s.courseId === d.courseId && s.ref === d.ref);
    for (const step of steps.filter((s) => s.kind === "download")) {
      this.#check(account, signal);
      const after = transcribeOf(step);
      if (blocked) {
        step.state = "skipped"; step.message = blocked;
        if (after) { after.state = "skipped"; after.message = "영상을 받지 않아 전사하지 않았습니다."; }
        continue;
      }
      step.state = "running";
      let code: string | undefined, message: string | undefined;
      try {
        const { downloadId } = await this.#o.download(step.courseId, step.ref);
        this.#current = { courseId: step.courseId, downloadId };
        await this.#o.waitDownload(downloadId);
        this.#current = undefined;
        const record = (await this.#o.media(step.courseId)).downloads.find((d) => d.id === downloadId);
        if (record?.status === "succeeded") { step.state = "done"; continue; }
        if (signal.aborted) throw Object.assign(new Error("cancelled"), { cancelled: true });
        code = record?.status === "cancelled" ? "CANCELLED" : record?.errorCode;
        message = record?.status === "cancelled" ? "받기를 취소했습니다." : DOWNLOAD_FAILED[code ?? ""] ?? "받지 못했습니다. 나중에 다시 시도하세요.";
      } catch (error) {
        this.#current = undefined;
        if ((error as { cancelled?: boolean }).cancelled) throw error;
        code = codeOf(error); message = messageOf(error);
      }
      step.state = "failed"; step.message = message;
      if (after) { after.state = "skipped"; after.message = "영상을 받지 못해 전사하지 않았습니다."; }
      if (code && STOPS_DOWNLOADS.has(code)) blocked = `${message} 나머지 영상은 건너뛰었습니다.`.slice(0, 300);
    }
  }

  /** Follows each lecture's transcription in the queue until it succeeded or failed. */
  async #follow(steps: CatchUpStep[], account: string, signal: AbortSignal): Promise<void> {
    for (;;) {
      this.#check(account, signal);
      const open = steps.filter((s) => s.kind === "transcribe" && (s.state === "waiting" || s.state === "running"));
      if (!open.length) return;
      for (const courseId of new Set(open.map((s) => s.courseId))) {
        let media: Media;
        try { media = await this.#o.media(courseId); }
        catch (error) { for (const s of open.filter((x) => x.courseId === courseId)) { s.state = "failed"; s.message = messageOf(error); } continue; }
        for (const step of open.filter((s) => s.courseId === courseId)) {
          const { asset, transcribed } = lectureOnMac(media, step.ref);
          if (transcribed) { step.state = "done"; delete step.message; continue; }
          const job = asset ? lastJob(media, asset.id) : undefined;
          if (!asset) { step.state = "failed"; step.message = "이 Mac에 영상 원본이 없습니다."; }
          else if (!job || job.status === "queued") { step.state = "waiting"; step.message = this.#o.transcriptionPaused() ? "전사가 일시 정지되어 기다립니다." : "전사 차례를 기다립니다."; }
          else if (job.status === "running") { step.state = "running"; step.message = job.progress !== undefined ? `전사 중 ${Math.round(job.progress * 100)}%` : "전사 중"; }
          else if (job.status === "succeeded") { step.state = "done"; delete step.message; }
          else { step.state = "failed"; step.message = job.status === "cancelled" ? "전사를 중지했습니다." : `${job.errorCode === "ENGINE_UNAVAILABLE" ? "전사 엔진이 준비되지 않았습니다" : "전사하지 못했습니다"} · 녹음·전사 화면에서 다시 시도할 수 있습니다.`; }
        }
      }
      if (!steps.some((s) => s.kind === "transcribe" && (s.state === "waiting" || s.state === "running"))) return;
      await new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, this.#o.pollMs ?? 5_000);
        signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
      });
    }
  }
}
