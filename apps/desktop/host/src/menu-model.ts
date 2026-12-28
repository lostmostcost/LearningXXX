import { seoulTime } from "./notifier.ts";

/** What the menu-bar menu shows, without Electron (tested on its own). */

export interface MenuDeadline { title: string; course: string; courseId: string; until: string }
export interface MenuState {
  deadlines: readonly MenuDeadline[];
  /** A school sign-in is saved and accepted, so a quiet collection can run. */
  canSync: boolean;
  syncing: boolean;
  /** The course being recorded now. */
  recording?: string | undefined;
  /** The last thing worth telling, e.g. how the last collection went. */
  note?: string | undefined;
}
export type MenuAction = { kind: "open" } | { kind: "course"; courseId: string } | { kind: "sync" } | { kind: "stopRecording" } | { kind: "quit" };
export type MenuEntry = { type: "label"; label: string } | { type: "separator" } | { type: "action"; label: string; enabled: boolean; action: MenuAction };

const short = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

export function menuEntries(state: MenuState): MenuEntry[] {
  const entries: MenuEntry[] = [];
  if (state.recording !== undefined) entries.push({ type: "label", label: `● 녹음 중 · ${short(state.recording, 28)}` }, { type: "action", label: "녹음 끝내고 저장", enabled: true, action: { kind: "stopRecording" } }, { type: "separator" });
  entries.push({ type: "label", label: state.deadlines.length ? "다가오는 마감" : "다가오는 마감 없음" });
  for (const d of state.deadlines) entries.push({ type: "action", label: `${seoulTime(d.until)} · ${short(d.title, 28)} (${short(d.course, 14)})`, enabled: true, action: { kind: "course", courseId: d.courseId } });
  entries.push({ type: "separator" }, { type: "action", label: "YOLO UNIV 열기", enabled: true, action: { kind: "open" } });
  entries.push({
    type: "action",
    label: state.syncing ? "새로 가져오는 중…" : state.canSync ? "지금 새로 가져오기" : "지금 새로 가져오기 (설정에 학교 로그인 저장 필요)",
    enabled: state.canSync && !state.syncing,
    action: { kind: "sync" },
  });
  if (state.note) entries.push({ type: "label", label: short(state.note, 60) });
  entries.push({ type: "separator" }, { type: "action", label: "YOLO UNIV 종료", enabled: true, action: { kind: "quit" } });
  return entries;
}

