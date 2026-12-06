import { powerMonitor, type BrowserWindow, type WebFrameMain } from "electron";
import { itemOf, rateButtonId, type LmsProgress, type PlayerState, type Presence } from "./watch-queue.ts";

/**
 * WBS-121: the official Commons player inside the LMS watch window, as the
 * student would use it. Only the player's own buttons are pressed (play,
 * pause, a speed from its speed menu); the video element is read, never
 * seeked, sped up past the menu or muted, and nothing is sent to the LMS.
 * Measured 2026-12-06: LMS item page → LearningX attendance frame →
 * `commons.khu.ac.kr/em/<id>` player with `.vc-front-screen-play-btn`,
 * `.vc-pctrl-play-pause-btn` and `#vc-pctrl-playback-rate-{05,10,12.5,15,20}`.
 *
 * WBS-123 (measured 2026-12-06): a lecture watched before asks in the player's
 * `#confirm-dialog` "이전에 시청했던 00:17부터 이어서 보시겠습니까?" [예]/[아니오];
 * below the player the attendance frame has the student's own "학습 상태 확인"
 * button (`.xnvc-progress-info-refresh_button`, one GET of the LMS's own
 * attendance item) and a line that shows "로드중 ..." for a moment, then
 * "학습 진행 상태: 17분 21초(100%) 완료" or "… 미완료".
 */

const PLAYER_ORIGIN = "https://commons.khu.ac.kr/em/";
const ATTENDANCE_PAGE = "https://khcanvas.khu.ac.kr/learningx/lti/lecture_attendance/";
/** The player's question to go on from where the student stopped. */
const RESUME_QUESTION = "이어서 보시겠습니까";

/** Shared by the scripts below: the lecture's main video (the longest one with a known length); buffering counts as playing. */
const MAIN = `const visible = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
const videos = [...document.querySelectorAll("video")];
const main = videos.filter((v) => Number.isFinite(v.duration) && v.duration > 5).sort((a, b) => b.duration - a.duration)[0];
const playing = videos.some((v) => !v.paused && !v.ended);`;

export const STATE_SCRIPT = `(() => { ${MAIN}
const controls = !!document.querySelector(".vc-front-screen-play-btn, .vc-pctrl-play-pause-btn");
const rates = [...document.querySelectorAll(".vc-pctrl-playback-rate-btn")].map((e) => parseFloat(e.textContent)).filter((r) => Number.isFinite(r) && r > 0);
const asking = [...document.querySelectorAll(".confirm-ok-btn, .confirm-cancel-btn")].some(visible);
const resume = asking && (document.querySelector("#confirm-dialog .confirm-msg-text")?.textContent ?? "").includes(${JSON.stringify(RESUME_QUESTION)});
const ended = !!main && !playing && (main.ended || main.currentTime >= main.duration - 0.5);
return { ready: controls, playing, ended, rates, asking, resume, ...(main ? { rate: main.playbackRate, position: main.currentTime, duration: main.duration } : {}) };
})()`;

export const PLAY_SCRIPT = `(() => { ${MAIN}
if (playing) return "playing";
const front = document.querySelector(".vc-front-screen-play-btn");
if (visible(front)) { front.click(); return "front"; }
const button = document.querySelector(".vc-pctrl-play-pause-btn.vc-pctrl-on-pause");
if (button) { button.click(); return "control"; }
return "none";
})()`;

export const PAUSE_SCRIPT = `(() => { ${MAIN}
if (!playing) return "paused";
const button = document.querySelector(".vc-pctrl-play-pause-btn");
if (button) { button.click(); return "control"; }
return "none";
})()`;

/** Answers [예] only to the question to go on from where the student stopped. */
export const RESUME_SCRIPT = `(() => {
const text = document.querySelector("#confirm-dialog .confirm-msg-text")?.textContent ?? "";
const ok = document.querySelector("#confirm-dialog .confirm-ok-btn");
if (!ok || !text.includes(${JSON.stringify(RESUME_QUESTION)})) return "none";
ok.click();
return "resumed";
})()`;

/** Presses the student's own "학습 상태 확인" button and reads the line it refreshes. */
export const PROGRESS_SCRIPT = `(async () => {
const line = () => document.querySelector(".xnvc-progress-info-container");
const button = document.querySelector(".xnvc-progress-info-refresh_button");
if (!line() || !button) return undefined;
button.click();
// The line shows "로드중 ..." (.xnvc-progress-info-loading) while the LMS answers (measured ~0.2 s).
let words = [];
for (let i = 0; i < 40; i++) {
  await new Promise((r) => setTimeout(r, 150));
  if (line()?.querySelector(".xnvc-progress-info-loading")) continue;
  words = [...(line()?.querySelectorAll(".xnvc-progress-info-text") ?? [])].map((e) => e.textContent.trim());
  if (words.length) break;
}
if (!words.length) return undefined;
return { completed: words.includes("완료"), text: words.join(" ").slice(0, 120) };
})()`;

export const rateScript = (rate: number) => `(() => {
const button = document.getElementById(${JSON.stringify(rateButtonId(rate))});
if (!button) return "none";
button.click();
return "set";
})()`;

function frameAt(window: BrowserWindow | undefined, prefix: string): WebFrameMain | undefined {
  if (!window || window.isDestroyed()) return undefined;
  return window.webContents.mainFrame.framesInSubtree.find((f) => !f.isDestroyed() && f.url.startsWith(prefix));
}

export function createLmsPlayer(window: () => BrowserWindow | undefined) {
  const run = async <T>(script: string, prefix = PLAYER_ORIGIN): Promise<T | undefined> => {
    const frame = frameAt(window(), prefix);
    if (!frame) return undefined;
    // A user gesture, as a click by the student would be, so the player may start with sound.
    return (await frame.executeJavaScript(script, true)) as T;
  };
  return {
    shownItem: (): string | undefined => {
      const w = window();
      return w && !w.isDestroyed() ? itemOf(w.webContents.getURL()) : undefined;
    },
    player: {
      state: () => run<PlayerState>(STATE_SCRIPT),
      play: async () => { await run(PLAY_SCRIPT); },
      pause: async () => { await run(PAUSE_SCRIPT); },
      setRate: async (rate: number) => { await run(rateScript(rate)); },
      resume: async () => { await run(RESUME_SCRIPT); },
      progress: () => run<LmsProgress>(PROGRESS_SCRIPT, ATTENDANCE_PAGE),
    },
    presence: async (): Promise<Presence> => {
      const w = window();
      const idleSec = powerMonitor.getSystemIdleTime();
      const locked = powerMonitor.getSystemIdleState(1) === "locked";
      if (!w || w.isDestroyed() || !w.isVisible() || w.isMinimized()) return { visible: false, locked, idleSec };
      // macOS reports a fully covered window as hidden to the page.
      const shown = await w.webContents.executeJavaScript("document.visibilityState", false).catch(() => "hidden");
      return { visible: shown === "visible", locked, idleSec };
    },
  };
}
