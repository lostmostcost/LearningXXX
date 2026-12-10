import assert from "node:assert/strict";
import { test } from "node:test";
import { allFinished, gettingStartedSteps, progressText, readDismissed, readTimetableConfirmed, writeDismissed, writeTimetableConfirmed, type Readiness } from "../src/getting-started.ts";

const at = "2026-12-10T00:00:00.000Z";
const ready: Readiness = {
  courses: 3, collecting: false,
  credentials: { school: true, schoolRejected: false, canvasToken: false, heygen: false, available: true },
  claude: { state: "ready", message: "", version: "2.1.317", checkedAt: at },
  engine: { state: "ready", message: "" },
  timetable: { total: 3, withTimes: 2 }, timetableConfirmed: true,
};
const state = (r: Readiness) => Object.fromEntries(gettingStartedSteps(r).map(s => [s.id, s.state]));

test("a Mac that just installed the app has every step to do", () => {
  const fresh: Readiness = { courses: 0, collecting: false, claude: { state: "not_installed", message: "", checkedAt: at }, engine: { state: "missing", message: "" } };
  assert.deepEqual(state(fresh), { school: "todo", timetable: "todo", claude: "todo", engine: "todo" });
  assert.equal(progressText(gettingStartedSteps(fresh)), "0/4 완료");
  assert.equal(allFinished(gettingStartedSteps(fresh)), false);
});

test("finished once courses exist, Claude Code is ready and the engine is ready or unsupported", () => {
  assert.equal(allFinished(gettingStartedSteps(ready)), true);
  assert.equal(allFinished(gettingStartedSteps({ ...ready, engine: { state: "unsupported", message: "Intel Mac" } })), true);
  assert.equal(allFinished(gettingStartedSteps({ ...ready, engine: { state: "failed", message: "uv 없음" } })), false);
  assert.match(gettingStartedSteps({ ...ready, engine: { state: "failed", message: "uv 없음" } })[3]!.detail, /지난 시도: uv 없음/);
});

test("unknown answers stay in progress rather than finished", () => {
  const r = { ...ready, claude: undefined, engine: undefined, timetable: undefined };
  assert.deepEqual(state(r), { school: "done", timetable: "working", claude: "working", engine: "working" });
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
  for (const [s, expected] of [["not_logged_in", "todo"], ["blocked", "blocked"], ["failed", "blocked"]] as const) {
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
