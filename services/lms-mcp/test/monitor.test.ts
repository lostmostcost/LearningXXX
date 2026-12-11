import assert from "node:assert/strict";
import test from "node:test";
import { AuthExpiredError, CanvasTokenError, type LmsSources } from "../src/lms.ts";
import { Monitor } from "../src/monitor.ts";
import { QueryError } from "../src/queries.ts";
import { GOOD, fakeSchool } from "./fake-school.ts";
import { MemoryStore } from "./memory-store.ts";

const NOW = Date.parse("2026-12-11T03:00:00Z");

function lms() {
  const state = {
    announcements: [{ id: 1, title: "첫 공지", message: "<p>안녕하세요&nbsp;여러분</p>", posted_at: "2026-12-01T00:00:00Z" }] as Record<string, unknown>[],
    assignments: [{ id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", description: "<p>보고서</p>", points_possible: 10, submission: { workflow_state: "unsubmitted", score: null } }] as Record<string, unknown>[],
    total: 80,
    modules: [{ title: "14주차", module_items: [{ module_item_id: 501, content_id: 9001, title: "14주차 강의", content_type: "attendance_item", completed: false, attendance_status: "none", content_data: { use_attendance: true, lecture_period_status: "open", due_at: "2026-12-13T14:59:00Z", item_content_data: { content_type: "movie", content_id: "abc", duration: 3000 } } }] }] as unknown[],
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

function setup(extra?: { attendanceItem?: (courseId: string, contentId: string) => Promise<unknown> }) {
  let now = NOW;
  const school = fakeSchool({ now: () => now });
  const store = new MemoryStore();
  const { state, sources } = lms();
  let credentials = { ...GOOD };
  const monitor = new Monitor({ store, credentials: () => credentials, fetch: school.fetch, now: () => new Date(now), sources: () => sources, ...extra });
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

test("unified queries: briefing, courses, learningStatus with live progress, announcements and fresh refresh", async () => {
  const seenProgress: string[] = [];
  const { monitor, store, state, setPassword, tick } = setup({
    attendanceItem: async (cid, id) => {
      seenProgress.push(`${cid}:${id}`);
      return { attendance_data: { progress: 1234 } };
    },
  });
  state.announcements = [
    { id: 1, title: "첫 공지", message: '<p>자료: <a href="https://example.com/a">링크</a></p>', posted_at: "2026-12-10T00:00:00Z", user_name: "이교수", read_state: "unread", attachments: [{ display_name: "안내.pdf" }] },
  ];
  await monitor.run("1");

  const courses = await monitor.courses();
  assert.equal(courses.courses.length, 1);
  assert.equal(courses.courses[0]!.url, "https://khcanvas.khu.ac.kr/courses/777");

  const briefing = await monitor.briefing({ from: "2026-12-11", to: "2026-12-17" });
  assert.equal(briefing.status, "available");
  if (briefing.status === "available") {
    assert.deepEqual(briefing.upcoming.map((u) => u.title), ["14주차 강의", "과제 1"]);
  }

  const status = await monitor.learningStatus({ courseId: "777", includeProgress: true });
  assert.deepEqual(seenProgress, ["777:9001"]);
  const firstCourse = status.courses[0]!;
  assert.ok("items" in firstCourse);
  const video = firstCourse.items.find((i) => i.kind === "video") as { progressSec?: number };
  assert.equal(video.progressSec, 1234);

  // New announcement added on LMS: cached call misses it, fresh=true picks it up
  state.announcements.unshift({ id: 2, title: "긴급 공지", message: "<p>방금 올라옴</p>", posted_at: "2026-12-11T02:00:00Z", read_state: "unread" });
  const cachedNotices = await monitor.announcements({ unreadOnly: true });
  assert.equal("announcements" in cachedNotices && cachedNotices.count, 1);
  const freshNotices = await monitor.announcements({ unreadOnly: true, fresh: true });
  assert.equal("announcements" in freshNotices && freshNotices.count, 2);
  if ("announcements" in freshNotices) {
    assert.equal(freshNotices.announcements[0]!.title, "긴급 공지");
    assert.match(freshNotices.announcements[1]!.text, /링크 \(https:\/\/example\.com\/a\)/);
  }

  // Legacy snapshot without videoDetailIds advises refreshing once before reading progress
  const legacyCourses = store.courses().map(({ videoDetailIds: _v, ...rest }) => rest);
  store.saveCourses(legacyCourses);
  const legacyStatus = await monitor.learningStatus({ courseId: "777", includeProgress: true });
  assert.equal(legacyStatus.courses[0]!.errors[0]!.part, "영상 시청 시간");
  assert.match(legacyStatus.courses[0]!.errors[0]!.message, /fresh=true/);

  // Blocked login fails fresh=true cleanly and surfaces progress error on includeProgress without dropping items
  await monitor.run("restore");
  setPassword("wrong");
  tick(3 * 3600_000);
  await monitor.run("block");
  await assert.rejects(() => monitor.briefing({ fresh: true }), QueryError);
  const blockedStatus = await monitor.learningStatus({ courseId: "777", includeProgress: true });
  const blockedCourse = blockedStatus.courses[0]!;
  assert.ok("items" in blockedCourse && blockedCourse.items.length > 0);
  assert.equal(blockedCourse.errors[0]!.part, "영상 시청 시간");
});

test("withSession clears stale cookies and retries once on AuthExpiredError; CanvasTokenError keeps school cookies", async () => {
  const { monitor, store, school } = setup();
  await monitor.run("1");
  const loginsAfterFirst = school.calls.filter((c) => c.startsWith("POST")).length;
  let attempts = 0;
  const out = await monitor.withSession(async () => {
    attempts += 1;
    if (attempts === 1) throw new AuthExpiredError();
    return "recovered";
  });
  assert.equal(out, "recovered");
  assert.equal(attempts, 2);
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, loginsAfterFirst + 1, "re-signed in once after cached session expired");

  // CanvasTokenError does not wipe the valid school cookies
  const badCanvasMonitor = new Monitor({
    store,
    credentials: () => ({ ...GOOD, canvasToken: "expired-pat" }),
    fetch: school.fetch,
    now: () => new Date(NOW),
    sources: () => ({
      courses: async () => { throw new CanvasTokenError(); },
      modules: async () => [], assignments: async () => [], quizzes: async () => [], enrollments: async () => [], announcements: async () => [],
    }),
  });
  const beforeCookies = store.getValue<unknown[]>("cookies")?.length ?? 0;
  const failed = await badCanvasMonitor.run("pat-expired");
  assert.equal(failed.outcome, "login_failed");
  assert.match(failed.message, /CANVAS_TOKEN/);
  assert.equal(store.getValue<unknown[]>("cookies")?.length, beforeCookies, "school cookies preserved when only CANVAS_TOKEN failed");
});

test("latestChanges returns the newest N changes in oldest-first order", () => {
  const { monitor, store } = setup();
  for (let i = 1; i <= 5; i += 1) {
    store.addChanges([{ courseId: "777", courseName: "논리회로", kind: "announcement", ref: `announcement:${i}`, title: `공지 ${i}`, detail: "새 공지" }], `2026-12-11T0${i}:00:00Z`);
  }
  const latest = monitor.latestChanges(3);
  assert.deepEqual(latest.map((c) => c.seq), [3, 4, 5]);
});
