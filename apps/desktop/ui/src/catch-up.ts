import { WATCH_RATES, type CatchUpStep, type WatchRate, type WatchStep } from "@learningxxx/contracts";

/**
 * WBS-119: words for the dashboard's one-touch catch-up. Pure, so the
 * counts and lines can be tested without a host.
 */

export interface CatchUpCounts { total: number; done: number; failed: number; skipped: number }
export type CatchUpSummary = Record<CatchUpStep["kind"], CatchUpCounts>;

export function summarize(steps: readonly CatchUpStep[]): CatchUpSummary {
  const empty = (): CatchUpCounts => ({ total: 0, done: 0, failed: 0, skipped: 0 });
  const out: CatchUpSummary = { view: empty(), download: empty(), transcribe: empty() };
  for (const s of steps) {
    const c = out[s.kind];
    c.total++;
    if (s.state === "done") c.done++;
    else if (s.state === "failed") c.failed++;
    else if (s.state === "skipped") c.skipped++;
  }
  return out;
}

export const KIND_LABEL: Record<CatchUpStep["kind"], string> = { view: "자료 열람 기록", download: "강의 영상 받기", transcribe: "강의 전사" };
const STATE_LABEL: Record<CatchUpStep["state"], string> = { waiting: "대기", running: "진행 중", done: "완료", failed: "실패", skipped: "건너뜀" };

/** "자료 열람 기록 3/10 · 실패 1" for each kind that has steps. */
export function progressLines(steps: readonly CatchUpStep[]): string[] {
  const sum = summarize(steps);
  return (Object.keys(KIND_LABEL) as CatchUpStep["kind"][]).filter((k) => sum[k].total).map((k) => {
    const c = sum[k];
    return `${KIND_LABEL[k]} ${c.done}/${c.total}${c.failed ? ` · 실패 ${c.failed}` : ""}${c.skipped ? ` · 건너뜀 ${c.skipped}` : ""}`;
  });
}

/** One line per step for the details list. */
export const stepLine = (s: CatchUpStep): string => `${STATE_LABEL[s.state]} · ${KIND_LABEL[s.kind]} · ${s.courseTitle} · ${s.title}${s.message ? ` — ${s.message}` : ""}`;

/** The step in progress, else the first waiting one. */
export const currentStep = (steps: readonly CatchUpStep[]): CatchUpStep | undefined => steps.find((s) => s.state === "running" && s.kind !== "transcribe") ?? steps.find((s) => s.state === "running") ?? steps.find((s) => s.state === "waiting");

/** WBS-121: "강의 이어 보기 2/5 · 실패 1" for the lecture queue. */
export function watchProgress(steps: readonly WatchStep[]): string {
  const done = steps.filter((s) => s.state === "done").length;
  const failed = steps.filter((s) => s.state === "failed").length;
  const skipped = steps.filter((s) => s.state === "skipped").length;
  return `강의 이어 보기 ${done}/${steps.length}${failed ? ` · 실패 ${failed}` : ""}${skipped ? ` · 건너뜀 ${skipped}` : ""}`;
}
export const watchLine = (s: WatchStep): string => `${STATE_LABEL[s.state]} · ${s.courseTitle} · ${s.title}${s.message ? ` — ${s.message}` : ""}`;
/** The speed the student picked last time, kept on this Mac. */
export const WATCH_RATE_KEY = "learningxxx.watchRate";
export function savedRate(storage: Pick<Storage, "getItem">): WatchRate {
  const r = Number(storage.getItem(WATCH_RATE_KEY));
  return (WATCH_RATES as readonly number[]).includes(r) ? (r as WatchRate) : 2;
}
/** Whether the student chose hidden background playback last time, kept on this Mac. */
export const WATCH_BACKGROUND_KEY = "learningxxx.watchBackground";
export function savedBackground(storage: Pick<Storage, "getItem">): boolean {
  return storage.getItem(WATCH_BACKGROUND_KEY) === "1";
}
