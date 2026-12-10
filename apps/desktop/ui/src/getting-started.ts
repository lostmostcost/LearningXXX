import type { ClaudeReadiness, CredentialStatus, SttStatus } from "@learningxxx/contracts";

/**
 * Getting started: what a student who just installed the app still has to
 * do, in order. Pure, so the card and its tests read the same rules.
 */
export type StepId = "school" | "claude" | "engine";
export type StepState = "done" | "todo" | "working" | "blocked" | "skipped";
export interface Step { id: StepId; title: string; state: StepState; detail: string; optional: boolean }

export interface Readiness {
  courses: number;
  collecting: boolean;
  /** The top bar's collection line, shown when the last run failed. */
  syncText?: string | undefined;
  credentials?: CredentialStatus | undefined;
  claude?: ClaudeReadiness | undefined;
  engine?: SttStatus | undefined;
}

export const DISMISS_KEY = "learningxxx.gettingStarted.dismissed";
/** Settings asks the dashboard to show the card again. */
export const REOPEN_EVENT = "learningxxx:getting-started";
/** The card asks the settings dialog to open (saved school sign-in). */
export const OPEN_SETTINGS_EVENT = "learningxxx:open-settings";

function schoolStep(r: Readiness): Step {
  const base = { id: "school" as const, title: "학교 계정으로 수강 과목 가져오기", optional: false };
  if (r.courses > 0) return { ...base, state: "done", detail: `수강 과목 ${r.courses}개를 가져왔습니다. 앱을 켤 때마다 새 자료·공지·과제를 다시 가져옵니다.` };
  if (r.collecting) return { ...base, state: "working", detail: "가져오는 중입니다. 학교 로그인 창이 열리면 학번과 비밀번호로 로그인하세요." };
  if (r.credentials?.school && r.credentials.schoolRejected) return { ...base, state: "blocked", detail: "저장해 둔 비밀번호를 학교가 거부했습니다. 설정에서 다시 저장하거나 로그인 창에서 직접 로그인하세요." };
  const failed = r.syncText && /실패|필요|멈춤|받지 못함/.test(r.syncText) ? ` 지난 시도: ${r.syncText}` : "";
  return { ...base, state: "todo", detail: `학교 로그인 창에서 로그인하면 수강 과목의 자료·공지·과제·강의를 이 Mac으로 가져옵니다.${failed}` };
}

function claudeStep(r: Readiness): Step {
  const base = { id: "claude" as const, title: "Claude Code 연결", optional: false };
  const why = "채팅·정리본·번역·과제 초안은 학생 본인의 Claude 구독(Pro·Max)으로 이 Mac에서 실행됩니다.";
  const c = r.claude;
  if (!c) return { ...base, state: "working", detail: "이 Mac의 Claude Code를 확인하는 중…" };
  switch (c.state) {
    case "ready": return { ...base, state: "done", detail: `연결됨${c.version ? ` · Claude Code ${c.version}` : ""}` };
    case "not_installed": return { ...base, state: "todo", detail: `${why} 아래 버튼을 누르면 터미널에서 공식 설치와 로그인을 차례로 안내합니다.` };
    case "not_logged_in": return { ...base, state: "todo", detail: `${why} 아래 버튼을 누르면 터미널에서 Claude Code가 열립니다. 구독 계정으로 로그인하세요.` };
    case "blocked": return { ...base, state: "blocked", detail: c.message };
    case "failed": return { ...base, state: "blocked", detail: c.message };
  }
}

function engineStep(r: Readiness): Step {
  const base = { id: "engine" as const, title: "강의 자동 전사 준비", optional: true };
  const e = r.engine;
  if (!e) return { ...base, state: "working", detail: "전사 엔진을 확인하는 중…" };
  switch (e.state) {
    case "ready": return { ...base, state: "done", detail: "녹음하거나 받은 강의를 이 Mac 안에서 글로 옮깁니다. 음성은 밖으로 나가지 않습니다." };
    case "unsupported": return { ...base, state: "skipped", detail: e.message || "이 Mac에서는 로컬 전사를 쓸 수 없습니다." };
    case "installing": return { ...base, state: "working", detail: e.message || "엔진과 음성 모델을 받는 중…" };
    default: return { ...base, state: "todo", detail: `녹음·온라인 강의를 이 Mac 안에서 자동으로 글로 옮기려면 엔진과 음성 모델을 한 번 받습니다(수 GB, 몇 분 걸림).${e.state === "failed" && e.message ? ` 지난 시도: ${e.message}` : ""}` };
  }
}

export function gettingStartedSteps(r: Readiness): Step[] {
  return [schoolStep(r), claudeStep(r), engineStep(r)];
}

const finished = (s: Step) => s.state === "done" || s.state === "skipped";

/** Every step is finished (an unsupported optional step counts as finished). */
export function allFinished(steps: readonly Step[]): boolean {
  return steps.every(finished);
}

export function progressText(steps: readonly Step[]): string {
  return `${steps.filter(finished).length}/${steps.length} 완료`;
}

export function readDismissed(storage: Pick<Storage, "getItem">): boolean {
  try { return storage.getItem(DISMISS_KEY) === "1"; } catch { return false; }
}
export function writeDismissed(storage: Pick<Storage, "setItem" | "removeItem">, dismissed: boolean): void {
  try { if (dismissed) storage.setItem(DISMISS_KEY, "1"); else storage.removeItem(DISMISS_KEY); } catch { /* the card simply shows again next time */ }
}
