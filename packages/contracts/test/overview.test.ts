import assert from "node:assert/strict";
import { test } from "node:test";
import { courseOverview, missedWork, todos, type CourseLearningStatus, type LearningItem } from "../src/index.ts";

const NOW = new Date("2026-12-10T03:00:00Z");
const base: LearningItem = { kind: "video", title: "강의", completed: null, attendance: null, usesAttendance: false, period: "open", unlockAt: null, dueAt: null, lockAt: null };
const sub = (over: Partial<NonNullable<LearningItem["submission"]>>): LearningItem["submission"] => ({ state: "unsubmitted", submittedAt: null, late: false, missing: false, attempt: null, types: [], allowedExtensions: [], allowedAttempts: null, ...over });
const status = (items: LearningItem[], grade?: CourseLearningStatus["grade"]): CourseLearningStatus => ({ schemaVersion: 1, courseId: "11111111-1111-4111-8111-111111111111", fetchedAt: NOW.toISOString(), items, errors: [], ...(grade ? { grade } : {}) }) as CourseLearningStatus;

test("attendance counts opened lectures only", () => {
  const o = courseOverview(status([
    { ...base, usesAttendance: true, attendance: "attendance" },
    { ...base, usesAttendance: true, attendance: "absent" },
    { ...base, usesAttendance: true, attendance: "none" },
    { ...base, usesAttendance: true, attendance: "none", period: "not_open" },
    { ...base, usesAttendance: false, attendance: null },
  ]), NOW);
  assert.deepEqual(o.attendance, { total: 3, attended: 1, absent: 1, remaining: 1 });
});

test("work and released scores; a missed one is unsubmitted after it closed", () => {
  const a = { ...base, kind: "assignment" as const };
  const o = courseOverview(status([
    { ...a, submission: sub({ state: "graded", score: 9, pointsPossible: 10 }) },
    { ...a, submission: sub({ state: "submitted", late: true, pointsPossible: 10, score: null }) },
    { ...a, dueAt: "2026-12-01T00:00:00Z", submission: sub({}) },
    { ...a, dueAt: "2026-12-01T00:00:00Z", lockAt: "2026-12-20T00:00:00Z", submission: sub({}) },
    { ...a, submission: sub({ missing: true }) },
    { ...a, submission: sub({ state: "graded", score: 5, pointsPossible: 0 }) },
  ]), NOW);
  assert.deepEqual(o.work, { total: 6, submitted: 3, late: 1, missed: 2 });
  assert.deepEqual(o.points, { graded: 1, earned: 9, possible: 10 });
  assert.equal(o.current, undefined, "not read yet is not the same as hidden");
});

test("the course total shows only when the LMS released it", () => {
  assert.deepEqual(courseOverview(status([], { currentScore: 92.5, currentGrade: "A" }), NOW).current, { score: 92.5, grade: "A" });
  assert.equal(courseOverview(status([], { currentScore: null, currentGrade: null }), NOW).current, null);
});

test("work whose submission type the LMS does not name stays in the to-do list; work on paper does not", () => {
  const quiz = (types: string[]): LearningItem => ({ ...base, kind: "quiz", title: types.join() || "모름", dueAt: "2026-12-12T00:00:00Z", submission: sub({ types }) });
  assert.deepEqual(todos([status([quiz([]), quiz(["online_quiz"]), quiz(["on_paper"]), quiz(["none"])])], NOW).map((t) => t.item.title), ["모름", "online_quiz"]);
  assert.equal(missedWork({ ...quiz(["on_paper"]), dueAt: "2026-12-01T00:00:00Z" }, NOW), false);
});
