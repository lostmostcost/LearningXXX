import assert from "node:assert/strict";
import { test } from "node:test";
import type { DriveSyncStatus, McpStatus } from "@learningxxx/contracts";
import { allFinished, gettingStartedSteps, progressText, readDismissed, readTimetableConfirmed, writeDismissed, writeTimetableConfirmed, type Readiness } from "../src/getting-started.ts";

const at = "2026-12-10T00:00:00.000Z";
const mcp = (m: Partial<McpStatus>): McpStatus => ({ enabled: true, listening: true, sessions: 0, installed: true, used: true, folder: "/f", ...m });
const drive = (d: Partial<DriveSyncStatus>) => ({ configured: true, available: true, connected: true, access: "file", needsReconnect: false, phase: "idle", paused: false, uploadRecordings: false, uploadVideos: false, files: 0, notices: [], removed: [], ignored: 0, ...d }) as DriveSyncStatus;
const ready: Readiness = {
  courses: 3, collecting: false,
  credentials: { school: true, schoolRejected: false, canvasToken: false, heygen: false, available: true },
  claude: { state: "ready", message: "", version: "2.1.317", checkedAt: at },
  engine: { state: "ready", message: "" }, mcp: mcp({}), drive: drive({}),
  timetable: { total: 3, withTimes: 2 }, timetableConfirmed: true,
};
const state = (r: Readiness) => Object.fromEntries(gettingStartedSteps(r).map(s => [s.id, s.state]));

test("a Mac that just installed the app has every step to do", () => {
  const fresh: Readiness = { courses: 0, collecting: false, claude: { state: "not_installed", message: "", checkedAt: at }, engine: { state: "missing", message: "" }, mcp: mcp({ enabled: false, installed: false, used: false }), drive: drive({ connected: false }) };
  assert.deepEqual(state(fresh), { school: "todo", timetable: "todo", drive: "todo", claude: "todo", ask: "todo", engine: "todo" });
  assert.equal(progressText(gettingStartedSteps(fresh)), "0/6 완료");
  assert.equal(allFinished(gettingStartedSteps(fresh)), false);
});

test("finished once courses exist, Claude Code is ready and the engine is ready or unsupported", () => {
  assert.equal(allFinished(gettingStartedSteps(ready)), true);
  assert.equal(allFinished(gettingStartedSteps({ ...ready, engine: { state: "unsupported", message: "Intel Mac" } })), true);
  assert.equal(allFinished(gettingStartedSteps({ ...ready, engine: { state: "failed", message: "uv 없음" } })), false);
  assert.match(gettingStartedSteps({ ...ready, engine: { state: "failed", message: "uv 없음" } })[5]!.detail, /지난 시도: uv 없음/);
});

test("unknown answers stay in progress rather than finished", () => {
  const r = { ...ready, claude: undefined, engine: undefined, timetable: undefined, drive: undefined };
  assert.deepEqual(state(r), { school: "done", timetable: "working", drive: "working", claude: "working", ask: "done", engine: "working" });
  assert.equal(allFinished(gettingStartedSteps(r)), false);
});

test("school step follows collection, a refused password and a failed run", () => {
  const none = { ...ready, courses: 0 };
  assert.equal(state({ ...none, collecting: true }).school, "working");
  assert.equal(state({ ...none, credentials: { ...ready.credentials!, schoolRejected: true } }).school, "blocked");
  const failed = gettingStartedSteps({ ...none, syncText: "학교 로그인이 필요합니다. 로그인 창에서 로그인한 뒤 다시 실행하세요" })[0]!;
  assert.equal(failed.state, "todo");
  assert.match(failed.detail, /지난 시도: 학교 로그인이 필요합니다/);
  assert.doesNotMatch(gettingStartedSteps({ ...none, syncText: "아직 수집하지 않음" })[0]!.detail, /지난 시도/);
});

test("Claude Code states the student can act on", () => {
  for (const [s, expected] of [["not_installed", "todo"], ["not_logged_in", "todo"], ["blocked", "done"], ["failed", "done"]] as const) {
    assert.equal(state({ ...ready, claude: { state: s, message: "m", checkedAt: at } }).claude, expected);
  }
});

test("dismissal is kept per Mac and survives a broken storage", () => {
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
  assert.equal(readDismissed(storage), false);
  writeDismissed(storage, true); assert.equal(readDismissed(storage), true);
  writeDismissed(storage, false); assert.equal(readDismissed(storage), false);
  const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("denied"); }, removeItem: () => { throw new Error("denied"); } };
  assert.equal(readDismissed(broken), false);
  assert.doesNotThrow(() => writeDismissed(broken, true));
});

test("the timetable step waits for courses, then for the student's yes; the yes is per account", () => {
  assert.equal(state({ ...ready, courses: 0, timetable: undefined }).timetable, "todo");
  const open = gettingStartedSteps({ ...ready, timetableConfirmed: false })[1]!;
  assert.equal(open.state, "todo");
  assert.match(open.detail, /수업 시간이 있는 과목 2\/3/);
  assert.equal(allFinished(gettingStartedSteps({ ...ready, timetableConfirmed: false })), false);
  const store = new Map<string, string>();
  const storage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) };
  assert.equal(readTimetableConfirmed(storage, "acct_a"), false);
  writeTimetableConfirmed(storage, "acct_a");
  assert.equal(readTimetableConfirmed(storage, "acct_a"), true);
  assert.equal(readTimetableConfirmed(storage, "acct_b"), false);
  assert.equal(readTimetableConfirmed(storage, undefined), false);
});

test("Claude Code is done when the app's plugin is in it, and the first question when it was asked", () => {
  const off = mcp({ enabled: false, installed: false, used: false });
  assert.deepEqual([state({ ...ready, mcp: off }).claude, state({ ...ready, mcp: off }).ask], ["todo", "todo"]);
  assert.deepEqual([state({ ...ready, mcp: mcp({ used: false }) }).claude, state({ ...ready, mcp: mcp({ used: false }) }).ask], ["done", "todo"]);
  assert.equal(state({ ...ready, mcp: mcp({ installed: false }) }).claude, "todo");
  const failed = gettingStartedSteps({ ...ready, mcp: { ...off, problem: "먼저 설치하세요" } }).find(s => s.id === "claude")!;
  assert.deepEqual([failed.state, failed.detail], ["blocked", "먼저 설치하세요"]);
});

test("Drive: what the student can do now, and builds without Google do not hold the card open", () => {
  const at = (d: Readiness["drive"]) => state({ ...ready, drive: d }).drive;
  assert.equal(at(drive({ connected: false })), "todo");
  assert.equal(at(drive({ connected: false, phase: "connecting" })), "working");
  assert.equal(at(drive({ needsReconnect: true })), "blocked");
  assert.equal(at(drive({ available: false })), "blocked");
  assert.equal(at(drive({ configured: false, connected: false })), "skipped");
  assert.equal(at({ unavailable: "시험 실행" }), "skipped");
  assert.match(gettingStartedSteps({ ...ready, drive: drive({ connected: false, lastError: "취소됨" }) })[2]!.detail, /지난 시도: 취소됨/);
});
