import assert from "node:assert/strict";
import { test } from "node:test";
import { classesStarting } from "../src/class-reminder.ts";

const C = "11111111-1111-4111-8111-111111111111";
const courses = [{ courseId: C, title: "논리회로", meetings: [{ day: "목" as const, start: "09:00", end: "10:15", place: "전자정보관 201" }, { day: "화" as const, start: "09:00", end: "10:15" }] }];
// 2026-12-10 is a Thursday; 09:00 Seoul = 00:00 UTC.
const at = (utc: string) => new Date(utc);

test("from 5 minutes before until 10 minutes after the start, on that weekday only", () => {
  assert.equal(classesStarting(courses, at("2026-12-09T23:54:00Z"), new Set()).length, 0, "6 minutes early");
  assert.equal(classesStarting(courses, at("2026-12-09T23:55:00Z"), new Set()).length, 1);
  assert.equal(classesStarting(courses, at("2026-12-10T00:10:00Z"), new Set()).length, 1);
  assert.equal(classesStarting(courses, at("2026-12-10T00:11:00Z"), new Set()).length, 0, "11 minutes late");
  assert.equal(classesStarting(courses, at("2026-12-11T00:00:00Z"), new Set()).length, 0, "Friday");
});

test("once per class meeting: the key carries the Seoul date", () => {
  const [first] = classesStarting(courses, at("2026-12-10T00:00:00Z"), new Set());
  assert.equal(first!.key, `${C}:2026-12-10:09:00`);
  assert.equal(first!.meeting.place, "전자정보관 201");
  assert.equal(classesStarting(courses, at("2026-12-10T00:03:00Z"), new Set([first!.key])).length, 0);
  assert.equal(classesStarting(courses, at("2026-12-17T00:00:00Z"), new Set([first!.key])).length, 1, "next week again");
});
