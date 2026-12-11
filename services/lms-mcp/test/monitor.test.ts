import assert from "node:assert/strict";
import test from "node:test";
import type { LmsSources } from "../src/lms.ts";
import { Monitor } from "../src/monitor.ts";
import { GOOD, fakeSchool } from "./fake-school.ts";
import { MemoryStore } from "./memory-store.ts";

const NOW = Date.parse("2026-12-11T03:00:00Z");

function lms() {
  const state = {
    announcements: [{ id: 1, title: "첫 공지", message: "<p>안녕하세요&nbsp;여러분</p>", posted_at: "2026-12-01T00:00:00Z" }] as Record<string, unknown>[],
    assignments: [{ id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", description: "<p>보고서</p>", points_possible: 10, submission: { workflow_state: "unsubmitted", score: null } }] as Record<string, unknown>[],
    total: 80,
    modules: [{ title: "14주차", module_items: [{ module_item_id: 501, title: "14주차 강의", content_type: "attendance_item", completed: false, attendance_status: "none", content_data: { use_attendance: true, lecture_period_status: "open", due_at: "2026-12-13T14:59:00Z", item_content_data: { content_type: "movie", content_id: "abc", duration: 3000 } } }] }] as unknown[],
    failAnnouncements: false,
  };
  const sources: LmsSources = {
    courses: async () => [{ id: 777, name: "논리회로" }, { id: 778, name: "잠긴 과목", access_restricted_by_date: true }],
    modules: async () => state.modules,
    assignments: async () => state.assignments,
    quizzes: async () => [],
    enrollments: async () => [{ type: "StudentEnrollment", grades: { current_score: state.total } }],
    announcements: async () => { if (state.failAnnouncements) throw new Error("boom"); return state.announcements; },
  };
  return { state, sources };
}

function setup() {
  let now = NOW;
  const school = fakeSchool({ now: () => now });
  const store = new MemoryStore();
  const { state, sources } = lms();
  let credentials = { ...GOOD };
  const monitor = new Monitor({ store, credentials: () => credentials, fetch: school.fetch, now: () => new Date(now), sources: () => sources });
  return { monitor, store, state, school, setPassword: (p: string) => { credentials = { ...credentials, password: p }; }, tick: (ms: number) => { now += ms; } };
}

test("first run signs in through the school and learns the semester without reporting it as new", async () => {
  const { monitor, school, store } = setup();
  const r = await monitor.run("test");
  assert.equal(r.outcome, "ok", r.message);
  assert.equal(r.courses, 1, "a course locked by date is skipped");
  assert.equal(r.changes, 0);
  assert.ok(school.calls.some((c) => c.startsWith("POST e-campus.khu.ac.kr")));
  assert.ok(store.getValue<unknown[]>("cookies")?.length, "the session is kept for the next run");
  assert.ok(!JSON.stringify([...store.values]).includes(GOOD.password), "the password is never stored");
});

test("later runs reuse the session and record what changed", async () => {
  const { monitor, school, state } = setup();
  await monitor.run("1");
  const logins = school.calls.filter((c) => c.startsWith("POST")).length;
  state.announcements.unshift({ id: 2, title: "휴강 안내", message: "<b>12/18 휴강</b>", posted_at: "2026-12-11T01:00:00Z" });
  state.assignments.push({ id: 11, name: "과제 2", due_at: "2026-12-20T14:59:00Z", submission: { workflow_state: "unsubmitted" } });
  state.assignments[0] = { ...state.assignments[0], due_at: "2026-12-16T14:59:00Z", submission: { workflow_state: "graded", score: 9 } };
  state.total = 85;
  const r = await monitor.run("2");
  assert.equal(r.outcome, "ok", r.message);
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, logins, "no second sign-in while the token is valid");
  const { changes, next } = monitor.changes(0);
  assert.deepEqual(changes.map((c) => c.kind).sort(), ["announcement", "due_changed", "graded", "new_item", "total_changed"]);
  assert.equal(monitor.changes(next).changes.length, 0);
  assert.equal((monitor.get("777", "announcement:2")?.detail as { text: string }).text, "12/18 휴강");
  const overview = monitor.overview() as { courses: { upcoming: { title: string }[]; lecturesToWatch: unknown[] }[] };
  assert.deepEqual(overview.courses[0]!.upcoming.map((u) => u.title), ["14주차 강의", "과제 2"], "graded work is done; due-sorted");
  assert.equal(overview.courses[0]!.lecturesToWatch.length, 1);
});

test("a part that fails keeps its previous reading instead of reporting removals", async () => {
  const { monitor, state } = setup();
  await monitor.run("1");
  state.failAnnouncements = true;
  const r = await monitor.run("2");
  assert.equal(r.outcome, "partial");
  assert.equal(monitor.changes(0).changes.length, 0);
  assert.equal(monitor.get("777", "announcement:1")?.detail?.title, "첫 공지");
});

test("a refused password stops all tries until the secret changes", async () => {
  const { monitor, school, setPassword } = setup();
  setPassword("wrong");
  assert.equal((await monitor.run("1")).outcome, "login_rejected");
  const posts = () => school.calls.filter((c) => c.startsWith("POST")).length;
  assert.equal(posts(), 1);
  assert.equal((await monitor.run("2")).outcome, "login_blocked");
  assert.equal(posts(), 1, "no second attempt with the same password");
  assert.equal(monitor.status().loginBlocked, true);
  setPassword(GOOD.password);
  assert.equal((await monitor.run("3")).outcome, "ok");
  assert.equal(monitor.status().loginBlocked, false);
});

test("an expired token signs in again", async () => {
  const { monitor, school, tick } = setup();
  await monitor.run("1");
  tick(3 * 3600_000);
  assert.equal((await monitor.run("2")).outcome, "ok");
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, 2);
});

test("runs never overlap", async () => {
  const { monitor, school } = setup();
  const [a, b] = await Promise.all([monitor.run("a"), monitor.run("b")]);
  assert.equal(a, b);
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, 1);
});
