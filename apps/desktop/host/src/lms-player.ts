import { powerMonitor, type BrowserWindow, type WebFrameMain } from "electron";
import { itemOf, rateButtonId, type PlayerState, type Presence } from "./watch-queue.ts";

/**
 * WBS-121: the official Commons player inside the LMS watch window, as the
 * student would use it. Only the player's own buttons are pressed (play,
 * pause, a speed from its speed menu); the video element is read, never
 * seeked, sped up past the menu or muted, and nothing is sent to the LMS.
 * Measured 2026-12-06: LMS item page → LearningX attendance frame →
 * `commons.khu.ac.kr/em/<id>` player with `.vc-front-screen-play-btn`,
 * `.vc-pctrl-play-pause-btn` and `#vc-pctrl-playback-rate-{05,10,12.5,15,20}`.
 */

const PLAYER_ORIGIN = "https://commons.khu.ac.kr/em/";

/** Shared by the scripts below: the lecture's main video (the longest one with a known length); buffering counts as playing. */
const MAIN = `const visible = (e) => !!e && e.offsetParent !== null && getComputedStyle(e).visibility !== "hidden";
const videos = [...document.querySelectorAll("video")];
const main = videos.filter((v) => Number.isFinite(v.duration) && v.duration > 5).sort((a, b) => b.duration - a.duration)[0];
const playing = videos.some((v) => !v.paused && !v.ended);`;

export const STATE_SCRIPT = `(() => { ${MAIN}
const controls = !!document.querySelector(".vc-front-screen-play-btn, .vc-pctrl-play-pause-btn");
const rates = [...document.querySelectorAll(".vc-pctrl-playback-rate-btn")].map((e) => parseFloat(e.textContent)).filter((r) => Number.isFinite(r) && r > 0);
const asking = [...document.querySelectorAll(".confirm-ok-btn, .confirm-cancel-btn")].some(visible);
const ended = !!main && !playing && (main.ended || main.currentTime >= main.duration - 0.5);
return { ready: controls, playing, ended, rates, asking, ...(main ? { rate: main.playbackRate, position: main.currentTime, duration: main.duration } : {}) };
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

export const rateScript = (rate: number) => `(() => {
const button = document.getElementById(${JSON.stringify(rateButtonId(rate))});
if (!button) return "none";
button.click();
return "set";
})()`;

function playerFrame(window: BrowserWindow | undefined): WebFrameMain | undefined {
  if (!window || window.isDestroyed()) return undefined;
  return window.webContents.mainFrame.framesInSubtree.find((f) => !f.isDestroyed() && f.url.startsWith(PLAYER_ORIGIN));
}

export function createLmsPlayer(window: () => BrowserWindow | undefined) {
  const run = async <T>(script: string): Promise<T | undefined> => {
    const frame = playerFrame(window());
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
