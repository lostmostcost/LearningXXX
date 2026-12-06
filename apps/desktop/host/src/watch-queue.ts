import { randomUUID } from "node:crypto";
import type { Course, CourseLearningStatus, LearningItem, WatchPlan, WatchRate, WatchState, WatchStep } from "@learningxxx/contracts";
import { itemKey } from "./catch-up.ts";

/**
 * WBS-121: online lectures one after another in the LMS's own player window,
 * only while the student is in front of it. Owner direction 2026-12-06 within
 * CR-054: the student watches; the app never plays in a hidden window, never
 * seeks, skips or reports progress, and never goes beyond the player's own
 * speed buttons (at most 2×).
 *
 * Presence: the player window is shown and not covered, the screen is not
 * locked, and the student used the Mac recently. A lecture starts or resumes
 * by itself only with input in the last START_IDLE seconds; a playing lecture
 * is paused when the window is hidden, the screen locks, or nothing was
 * touched for AWAY_IDLE seconds. Otherwise the student presses the player's
 * play button, and the queue follows from there.
 */

/** What the player frame shows; read from the official player's own page. */
export interface PlayerState {
  /** The lecture's main video is loaded (duration known). */
  ready: boolean;
  playing: boolean;
  ended: boolean;
  rate?: number;
  position?: number;
  duration?: number;
  /** Speeds the player's own speed menu offers. */
  rates: number[];
  /** The player asks the student something (a confirm box). */
  asking: boolean;
  /** WBS-123: that question is whether to go on from where the student stopped. */
  resume?: boolean;
}

/** WBS-123: the LMS's own learning line under the player, after its "학습 상태 확인" button. */
export interface LmsProgress {
  completed: boolean;
  text: string;
}

export interface Presence {
  /** The player window is shown, not minimized and not covered. */
  visible: boolean;
  locked: boolean;
  /** Seconds since the last keyboard or mouse input on this Mac. */
  idleSec: number;
}

export interface WatchQueueOptions {
  accountKey: () => string | undefined;
  courses: () => Promise<Course[]>;
  status: (courseId: string, refresh: boolean) => Promise<CourseLearningStatus | undefined>;
  /** Opens (or loads into) the LMS player window: LearningStatusService.watch. */
  open: (courseId: string, moduleItemId: string) => Promise<void>;
  /**
   * The module item the player window shows now: undefined when the window is
   * closed, "" while it shows something else (loading, the school sign-in).
   */
  shownItem: () => string | undefined;
  player: {
    state: () => Promise<PlayerState | undefined>;
    play: () => Promise<void>;
    pause: () => Promise<void>;
    setRate: (rate: number) => Promise<void>;
    /** Answers [예] to the player's question to go on from where the student stopped. */
    resume: () => Promise<void>;
    /** Presses the page's "학습 상태 확인" button; undefined when the page has none. */
    progress: () => Promise<LmsProgress | undefined>;
  };
  presence: () => Promise<Presence>;
  /** WBS-124: closes the player window (after the last lecture the LMS counts as completed). */
  closeWindow?: () => void;
  now?: () => Date;
  tickMs?: number;
  /** Time a lecture page is given to show its player. */
  loadMs?: number;
  /** Time between presses of the page's "학습 상태 확인" button after a lecture ends. */
  settleMs?: number;
}

/** Starts or resumes by itself only after input this recent. */
export const START_IDLE_SEC = 5 * 60;
/** A playing lecture is paused after this long without input. */
export const AWAY_IDLE_SEC = 30 * 60;

/** An open lecture the LMS does not count as completed yet. */
export function watchable(item: LearningItem, now: Date): item is LearningItem & { moduleItemId: string } {
  const t = now.getTime();
  return item.kind === "video" && !!item.moduleItemId && item.completed === false && item.period !== "not_open"
    && !(item.unlockAt && Date.parse(item.unlockAt) > t) && !(item.lockAt && Date.parse(item.lockAt) <= t);
}

const messageOf = (error: unknown) => ((error as { appError?: { message?: string } }).appError?.message ?? "실패했습니다.").slice(0, 300);
const clock = (sec: number | undefined) => {
  if (sec === undefined || !Number.isFinite(sec)) return "";
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
/** The player's own speed button id for a speed (0.5 → 05, 1.25 → 12.5, 2 → 20). */
export function rateButtonId(rate: number): string {
  const code = rate * 10;
  return `vc-pctrl-playback-rate-${Number.isInteger(code) ? String(code).padStart(2, "0") : String(code)}`;
}

/** The module item a watch-window URL shows, "" for any other page. */
export function itemOf(url: string): string {
  try {
    const match = /\/modules\/items\/(\d+)(?:$|[/?#])/.exec(new URL(url).pathname + "/");
    return match?.[1] ?? "";
  } catch { return ""; }
}

/** The fastest speed the player offers, not above the chosen one. */
export function rateFor(chosen: number, offered: readonly number[]): number | undefined {
  return offered.filter((r) => r <= chosen + 1e-9).sort((a, b) => b - a)[0];
}

class Stop extends Error {
  readonly phase: "cancelled" | "stopped";
  constructor(phase: "cancelled" | "stopped", message: string) { super(message); this.phase = phase; }
}

export class WatchQueueService {
  readonly #o: WatchQueueOptions;
  #plan: { id: string; account: string; steps: WatchStep[] } | undefined;
  #state: WatchState = { phase: "idle", steps: [] };
  #abort: AbortController | undefined;
  #done: Promise<void> = Promise.resolve();

  constructor(options: WatchQueueOptions) { this.#o = options; }

  status(): WatchState { return structuredClone(this.#state); }

  async plan(skip: readonly string[] = []): Promise<WatchPlan> {
    const account = this.#o.accountKey();
    if (!account) throw Object.assign(new Error("no account"), { appError: { code: "AUTH_REQUIRED", message: "학교 계정을 먼저 연결하세요.", retryable: false } });
    const hidden = new Set(skip);
    const now = this.#now();
    const steps: WatchStep[] = [];
    const problems: WatchPlan["problems"] = [];
    for (const course of (await this.#o.courses()).filter((c) => c.accountKey === account)) {
      const courseTitle = course.title.slice(0, 300);
      let status: CourseLearningStatus | undefined;
      try { status = await this.#o.status(course.id, true); }
      catch (error) { problems.push({ courseTitle, message: `LMS 상태: ${messageOf(error)}` }); continue; }
      if (status?.errors.length) problems.push({ courseTitle, message: `LMS 상태 일부: ${status.errors[0]!.message.slice(0, 280)}` });
      for (const item of status?.items ?? []) {
        if (!watchable(item, now) || hidden.has(itemKey(course.id, item))) continue;
        steps.push({ courseId: course.id, courseTitle, title: item.title.slice(0, 300), ref: item.moduleItemId, state: "waiting" });
      }
    }
    this.#plan = { id: randomUUID(), account, steps };
    return { planId: this.#plan.id, steps: steps.map((s) => ({ ...s })), problems };
  }

  start(planId: string, rate: WatchRate): WatchState {
    if (this.#state.phase === "running") throw Object.assign(new Error("busy"), { appError: { code: "INVALID_REQUEST", message: "이미 이어 보는 중입니다.", retryable: false } });
    const plan = this.#plan;
    if (!plan || plan.id !== planId || plan.account !== this.#o.accountKey()) throw Object.assign(new Error("stale plan"), { appError: { code: "INVALID_REQUEST", message: "확인한 목록이 바뀌었습니다. 다시 확인하세요.", retryable: false } });
    this.#plan = undefined;
    const abort = new AbortController();
    this.#abort = abort;
    this.#state = { phase: "running", steps: plan.steps.map((s) => ({ ...s })), rate, startedAt: this.#now().toISOString().replace(/\.\d{3}Z$/, "Z") };
    this.#done = this.#run(plan.account, rate, abort.signal);
    return this.status();
  }

  /** Stops moving on. The lecture playing now stays as it is in its window. */
  async stop(): Promise<WatchState> {
    if (this.#state.phase === "running") { this.#abort?.abort(); await this.#done; }
    return this.status();
  }

  #now() { return this.#o.now?.() ?? new Date(); }

  #finish(phase: WatchState["phase"], message?: string) {
    if (this.#state.phase !== "running") return;
    const reason = message ?? (phase === "cancelled" ? "중지했습니다." : "중단했습니다.");
    for (const s of this.#state.steps) if (s.state === "waiting" || s.state === "running") { s.state = "skipped"; s.message = reason.slice(0, 300); }
    this.#state = { ...this.#state, phase, finishedAt: this.#now().toISOString().replace(/\.\d{3}Z$/, "Z"), ...(message ? { message: message.slice(0, 300) } : {}) };
    this.#abort = undefined;
  }

  #check(account: string, signal: AbortSignal) {
    if (signal.aborted) throw new Stop("cancelled", "중지했습니다.");
    if (this.#o.accountKey() !== account) throw new Stop("stopped", "계정이 바뀌어 멈췄습니다.");
  }

  async #wait(ms: number, signal: AbortSignal) {
    await new Promise<void>((resolve) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => { clearTimeout(timer); resolve(); }, { once: true });
    });
  }

  async #run(account: string, rate: WatchRate, signal: AbortSignal): Promise<void> {
    try {
      for (const step of this.#state.steps) {
        this.#check(account, signal);
        step.state = "running";
        await this.#lecture(step, account, rate, signal);
      }
      this.#finish("done");
      // WBS-124: the last lecture is completed and still shown: nothing is left to watch in the window.
      const last = this.#state.steps.at(-1);
      if (last?.state === "done" && this.#o.shownItem() === last.ref) this.#o.closeWindow?.();
    } catch (error) {
      if (error instanceof Stop) this.#finish(error.phase, error.message === "중지했습니다." ? undefined : error.message);
      else this.#finish("stopped", messageOf(error));
    }
  }

  /** One lecture: open, play while the student is there, then read whether the LMS counts it. */
  async #lecture(step: WatchStep, account: string, rate: WatchRate, signal: AbortSignal): Promise<void> {
    const tick = this.#o.tickMs ?? 1_000;
    step.message = "강의를 여는 중";
    try { await this.#o.open(step.courseId, step.ref); }
    catch (error) { step.state = "failed"; step.message = messageOf(error); return; }
    // Wait for this lecture's page and its player (the school sign-in may come first).
    const loadUntil = Date.now() + (this.#o.loadMs ?? 90_000);
    for (;;) {
      this.#check(account, signal);
      const shown = this.#o.shownItem();
      if (shown === undefined) throw new Stop("stopped", "이어 보기 창을 닫아 멈췄습니다.");
      if (shown === step.ref && (await this.#o.player.state().catch(() => undefined))?.ready) break;
      if (Date.now() > loadUntil) { step.state = "failed"; step.message = "LMS 플레이어가 열리지 않았습니다. 학교 로그인이나 강의 페이지를 확인하세요."; return; }
      await this.#wait(tick, signal);
    }
    let pausedByUs = false;
    let started = false;
    let rateTried = false;
    for (;;) {
      this.#check(account, signal);
      const shown = this.#o.shownItem();
      if (shown === undefined) throw new Stop("stopped", "이어 보기 창을 닫아 멈췄습니다.");
      if (shown !== step.ref) throw new Stop("stopped", "창에서 다른 페이지를 열어 이어 보기를 멈췄습니다.");
      const p = await this.#o.player.state().catch(() => undefined);
      if (!p?.ready) { step.message = "플레이어를 기다리는 중"; await this.#wait(tick, signal); continue; }
      if (p.ended) break;
      const presence = await this.#o.presence();
      const here = presence.visible && !presence.locked;
      // Empty until the lecture's own video is known (a short intro may play first).
      const where = clock(p.duration) ? ` · ${clock(p.position) || "0:00"}/${clock(p.duration)}` : "";
      if (p.asking && p.resume && here && presence.idleSec < (started ? AWAY_IDLE_SEC : START_IDLE_SEC)) {
        // The player asks whether to go on from where the student stopped: yes, as the student would.
        await this.#o.player.resume();
        step.message = "이전에 본 곳부터 이어서 재생하는 중";
      } else if (p.asking) step.message = p.resume ? (!presence.visible ? "창이 보이면 이어서 재생합니다." : presence.locked ? "화면 잠금을 풀면 이어서 재생합니다." : "자리에 계시면 창에서 '예'를 눌러 이어서 재생하세요.") : "플레이어의 안내 창에 답해 주세요.";
      else if (p.playing) {
        started = true; pausedByUs = false;
        if (!here || presence.idleSec >= AWAY_IDLE_SEC) {
          await this.#o.player.pause();
          pausedByUs = true;
          step.message = !presence.visible ? "창이 가려져 일시 정지했습니다. 창을 보이면 이어집니다." : presence.locked ? "화면이 잠겨 일시 정지했습니다." : "오래 입력이 없어 일시 정지했습니다. 창에서 재생을 누르면 이어집니다.";
        } else {
          // Once per lecture, with the player's own speed button; a player that keeps another speed is left as it is.
          const target = rateFor(rate, p.rates);
          // Only once the lecture's own video plays (a short intro clip may come first).
          if (!rateTried && p.duration !== undefined) { rateTried = true; if (target !== undefined && Math.abs((p.rate ?? 1) - target) > 1e-6) await this.#o.player.setRate(target); }
          step.message = `재생 중 · ${p.rate ?? 1}배속${where}`;
        }
      } else if (!started || pausedByUs) {
        if (here && presence.idleSec < START_IDLE_SEC) {
          await this.#o.player.play();
          step.message = "재생을 시작하는 중";
        } else {
          step.message = !presence.visible ? "창이 보이면 재생합니다." : presence.locked ? "화면 잠금을 풀면 재생합니다." : "자리에 계시면 창에서 재생을 눌러 주세요.";
        }
      } else step.message = `직접 일시 정지함${where} · 다시 재생하면 이어집니다.`;
      await this.#wait(tick, signal);
    }
    // The player reports the end to the LMS itself. Press the page's own "학습 상태 확인"
    // a few times until the LMS says 완료; otherwise the course status decides.
    step.message = "LMS 학습 완료를 확인하는 중";
    const settle = this.#o.settleMs ?? 2_000;
    let progress: LmsProgress | undefined;
    // The LMS may take a while to count the last report: about 1, 3, 7, 13 … 37 seconds after the end.
    for (let i = 0; i < 8; i++) {
      await this.#wait(i === 0 ? settle / 2 : settle * Math.min(i, 3), signal);
      this.#check(account, signal);
      if (this.#o.shownItem() !== step.ref) break;
      progress = await this.#o.player.progress().catch(() => undefined);
      if (!progress || progress.completed) break;
    }
    // Without 완료 on the page, the course status has the last word (and the dashboard's copy is read anyway).
    const course = this.#o.status(step.courseId, true).then((s) => s?.items.find((i) => i.moduleItemId === step.ref)?.completed === true).catch(() => false);
    const completed = progress?.completed || await course;
    if (completed) { step.state = "done"; step.message = "LMS 학습 완료"; }
    else { step.state = "failed"; step.message = `끝까지 재생했지만 LMS가 아직 완료로 표시하지 않았습니다${progress?.text ? ` (${progress.text})` : ""}. 강의 페이지에서 학습 상태를 확인하세요.`.slice(0, 300); }
  }
}
