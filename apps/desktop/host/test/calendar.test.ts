import assert from "node:assert/strict";
import { test } from "node:test";
import type { CollectionManifest, CourseLearningStatus, LearningItem } from "@learningxxx/contracts";
import { assignmentDeadlines, buildCalendar, deadlinesFrom, escapeText, fold, termEndOf } from "../src/calendar.ts";

const C = "11111111-1111-4111-8111-111111111111";
const NOW = new Date("2026-12-10T03:00:00Z"); // Thursday 12:00 in Seoul

function item(over: Partial<LearningItem>): LearningItem {
  return {
    moduleItemId: "m1", kind: "assignment", title: "과제 1", completed: null, attendance: null, usesAttendance: false,
    period: null, unlockAt: null, dueAt: null, lockAt: null,
    submission: { state: "unsubmitted", submittedAt: null, late: false, missing: false, attempt: null, types: ["online_upload"], allowedExtensions: [], allowedAttempts: null },
    ...over,
  } as LearningItem;
}
const status = (items: LearningItem[]): CourseLearningStatus => ({ schemaVersion: 1, courseId: C, fetchedAt: NOW.toISOString(), items, errors: [] }) as CourseLearningStatus;

test("deadlines: only work still to do and still ahead, hidden items left out, unopened marked", () => {
  const out = deadlinesFrom([status([
    item({ moduleItemId: "a", title: "남은 과제", dueAt: "2026-12-12T14:59:00Z" }),
    item({ moduleItemId: "b", title: "낸 과제", dueAt: "2026-12-12T14:59:00Z", submission: { ...item({}).submission!, state: "submitted" } }),
    item({ moduleItemId: "c", title: "지난 과제", dueAt: "2026-12-01T14:59:00Z" }),
    item({ moduleItemId: "d", title: "뺀 과제", dueAt: "2026-12-12T14:59:00Z" }),
    item({ moduleItemId: "e", title: "다음 퀴즈", kind: "quiz", submission: undefined, completed: false, unlockAt: "2026-12-14T00:00:00Z", lockAt: "2026-12-15T00:00:00Z" }),
    item({ moduleItemId: "f", title: "기한 없음" }),
  ])], NOW, new Set([`${C}:d`]));
  assert.deepEqual(out.map((d) => [d.title, d.kind]), [["남은 과제", "과제"], ["다음 퀴즈", "퀴즈 (열리기 전)"]]);
});

test("collected assignments fill in what the LMS status does not list", () => {
  const manifest = { course: { id: C }, items: [
    { resource: { id: "r1", kind: "assignment", sourceId: "77", title: "상태에 있음" }, assignment: { dueAt: "2026-12-20T00:00:00Z" } },
    { resource: { id: "r2", kind: "assignment", sourceId: "78", title: "상태에 없음" }, assignment: { dueAt: "2026-12-20T00:00:00Z" } },
    { resource: { id: "r3", kind: "assignment", sourceId: "79", title: "마감 미정" }, assignment: { dueAt: null } },
    { resource: { id: "r4", kind: "notice", sourceId: "80", title: "공지" } },
    { resource: { id: "r5", kind: "assignment", sourceId: "81", title: "뺀 과제" }, assignment: { dueAt: "2026-12-20T00:00:00Z" } },
  ] } as unknown as CollectionManifest;
  const out = assignmentDeadlines(manifest, new Set(["assignment:77"]), NOW, new Set([`${C}:res:r5`]));
  assert.deepEqual(out.map((d) => d.title), ["상태에 없음"]);
  assert.equal(out[0]!.key, `${C}:res:r2`);
});

test("term ends: June 30, August 31, December 31, end of February (Seoul, last instant)", () => {
  assert.equal(termEndOf(new Date("2026-04-01T00:00:00Z")).toISOString(), "2026-06-30T14:59:59.999Z");
  assert.equal(termEndOf(new Date("2026-07-15T00:00:00Z")).toISOString(), "2026-08-31T14:59:59.999Z");
  assert.equal(termEndOf(NOW).toISOString(), "2026-12-31T14:59:59.999Z");
  assert.equal(termEndOf(new Date("2027-01-10T00:00:00Z")).toISOString(), "2027-02-28T14:59:59.999Z");
  assert.equal(termEndOf(new Date("2028-02-10T00:00:00Z")).toISOString(), "2028-02-29T14:59:59.999Z");
});

test("text is escaped and long lines fold at 75 octets without splitting a character", () => {
  assert.equal(escapeText("a,b;c\\d\ne"), "a\\,b\\;c\\\\d\\ne");
  const line = "SUMMARY:" + "가".repeat(60);
  const folded = fold(line);
  for (const part of folded.split("\r\n")) assert.ok(Buffer.byteLength(part) <= 75, part);
  assert.equal(folded.split("\r\n").map((p, i) => (i ? p.slice(1) : p)).join(""), line);
});

test("a calendar with deadlines and weekly classes until the end of term", () => {
  const ics = buildCalendar({
    now: NOW, termEnd: termEndOf(NOW),
    courses: [{ id: C, title: "논리회로, 01분반" }],
    deadlines: [{ courseId: C, key: `${C}:a`, title: "과제 1", kind: "과제", at: "2026-12-12T14:59:00Z" }],
    meetings: [{ courseId: C, meetings: [{ day: "화", start: "09:00", end: "10:15", place: "전자정보관 201" }, { day: "목", start: "13:30", end: "14:45" }] }],
  });
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
  assert.ok(!/[^\r]\n/.test(ics), "CRLF only");
  const events = ics.split("BEGIN:VEVENT").slice(1);
  assert.equal(events.length, 3);
  const due = events[0]!;
  assert.match(due, /DTSTART:20261212T142900Z/);
  assert.match(due, /DTEND:20261212T145900Z/);
  assert.match(due, /SUMMARY:\[마감\] 과제 1/);
  assert.match(due, /DESCRIPTION:논리회로 · 과제/);
  assert.match(due, /BEGIN:VALARM/);
  const tue = events[1]!;
  assert.match(tue, /DTSTART;TZID=Asia\/Seoul:20261215T090000/);
  assert.match(tue, /RRULE:FREQ=WEEKLY;BYDAY=TU;UNTIL=20261231T145959Z/);
  assert.match(tue, /SUMMARY:논리회로\r\n/);
  assert.match(tue, /LOCATION:전자정보관 201/);
  // Thursday: today's class (Seoul) is the first one.
  assert.match(events[2]!, /DTSTART;TZID=Asia\/Seoul:20261210T133000/);
  const uids = ics.match(/UID:[^\r]+/g)!;
  assert.equal(new Set(uids).size, 3);
  const again = buildCalendar({ now: new Date("2026-12-11T00:00:00Z"), termEnd: termEndOf(NOW), courses: [{ id: C, title: "논리회로, 01분반" }], deadlines: [{ courseId: C, key: `${C}:a`, title: "과제 1", kind: "과제", at: "2026-12-12T14:59:00Z" }], meetings: [] });
  assert.equal(again.match(/UID:[^\r]+/)![0], uids[0], "the same deadline keeps its UID on the next export");
});

test("no classes after the term has ended", () => {
  const ics = buildCalendar({ now: NOW, termEnd: new Date("2026-12-10T00:00:00Z"), courses: [], deadlines: [], meetings: [{ courseId: C, meetings: [{ day: "화", start: "09:00", end: "10:00" }] }] });
  assert.ok(!ics.includes("BEGIN:VEVENT"));
});
