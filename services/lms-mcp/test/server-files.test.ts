import assert from "node:assert/strict";
import test from "node:test";
import { changeLog, seoulTime, serverFiles, summaryMarkdown } from "../src/server-files.ts";

const state = { lastRun: { at: "2026-12-11T07:00:00Z", reason: "30분 확인", outcome: "ok" as const, message: "과목 1개 확인", courses: 1, changes: 1 }, lastGoodRun: "2026-12-11T07:00:00Z", loginBlocked: false, courses: 1, lastChange: 3 };
const overview = {
  asOf: "2026-12-11T07:00:00Z",
  upcomingDays: 14,
  courses: [
    { courseId: "1", name: "논리회로", readAt: "2026-12-11T07:00:00Z", upcoming: [{ ref: "assignment:5", kind: "과제", title: "과제 3", dueAt: "2026-12-14T14:59:00Z" }], lecturesToWatch: [], missed: [], absent: [{ ref: "module:9", title: "10주차 강의" }], total: { currentScore: 91.5, currentGrade: "A" }, recentAnnouncements: [{ ref: "announcement:2", title: "기말 안내", postedAt: "2026-12-10T01:00:00Z" }] },
    { courseId: "2", name: "빈 과목", readAt: "2026-12-11T07:00:00Z", upcoming: [], lecturesToWatch: [], missed: [], absent: [], total: null, recentAnnouncements: [] },
  ],
};

test("times are shown in Seoul time", () => {
  assert.equal(seoulTime("2026-12-14T14:59:00Z"), "12월 14일 (월) 23:59");
  assert.equal(seoulTime(undefined), "");
});

test("the summary lists each course's due work, absences, score and notices", () => {
  const md = summaryMarkdown(overview, state);
  assert.match(md, /## 논리회로/);
  assert.match(md, /\[과제\] 과제 3 — 12월 14일 \(월\) 23:59/);
  assert.match(md, /결석\n  - 10주차 강의/);
  assert.match(md, /현재 점수: 91.5점 A/);
  assert.match(md, /## 빈 과목\n\n- 할 일 없음/);
  assert.ok(!md.includes("login"));
  assert.match(summaryMarkdown(overview, { ...state, loginBlocked: true }), /거절해 확인을 멈췄습니다/);
});

test("the change log is one JSON line per change with its seq", () => {
  const log = changeLog([{ seq: 7, at: "2026-12-11T07:00:00Z", courseId: "1", courseName: "논리회로", kind: "announcement", ref: "announcement:2", title: "기말 안내", detail: "새 공지" }]);
  assert.deepEqual(JSON.parse(log.trim()), { seq: 7, at: "2026-12-11T07:00:00Z", courseId: "1", course: "논리회로", kind: "announcement", ref: "announcement:2", title: "기말 안내", detail: "새 공지" });
  assert.equal(changeLog([]), "");
  const names = serverFiles({ overview, changes: [], state }).map((f) => f.name);
  assert.deepEqual(names, ["변화 기록.jsonl", "LMS 현황.md", "서버 상태.json"]);
});
