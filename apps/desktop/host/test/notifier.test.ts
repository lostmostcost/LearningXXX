import assert from "node:assert/strict";
import { mkdtemp, readFile, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CollectionManifest, CourseLearningStatus, LearningItem } from "@learningxxx/contracts";
import { Notifier, seoulTime, type Alert } from "../src/notifier.ts";

const COURSE = "11111111-1111-4111-8111-111111111111";
const course = { id: COURSE, title: "논리회로", accountKey: "acct_a" };
const H = 3600_000;

function item(over: Partial<LearningItem>): LearningItem {
  return {
    moduleItemId: "m1", kind: "assignment", title: "과제 1", completed: null, attendance: null, usesAttendance: false,
    period: null, unlockAt: null, dueAt: null, lockAt: null,
    submission: { state: "unsubmitted", submittedAt: null, late: false, missing: false, attempt: null, types: ["online_upload"], allowedExtensions: [], allowedAttempts: null },
    ...over,
  } as LearningItem;
}
const statusOf = (items: LearningItem[], at: Date): CourseLearningStatus => ({ schemaVersion: 1, courseId: COURSE, fetchedAt: at.toISOString(), items, errors: [] }) as CourseLearningStatus;

async function setup(items: () => LearningItem[], options: { enabled?: () => boolean; manifest?: () => CollectionManifest | undefined } = {}) {
  const dir = await mkdtemp(join(tmpdir(), "notifier-"));
  let clock = Date.parse("2026-12-10T00:00:00Z");
  const shown: Alert[] = [];
  const make = () => new Notifier({
    file: join(dir, "alerts.json"),
    enabled: options.enabled ?? (() => true),
    courses: async () => [course],
    status: async () => statusOf(items(), new Date(clock)),
    manifest: async () => options.manifest?.(),
    show: (a) => shown.push(a),
    now: () => new Date(clock),
  });
  return { dir, shown, make, at: (iso: string) => { clock = Date.parse(iso); }, advance: (ms: number) => { clock += ms; } };
}

test("alerts 24 h and again 3 h before, once each, also after a restart", async () => {
  const due = "2026-12-10T20:00:00Z";
  const env = await setup(() => [item({ dueAt: due })]);
  let n = env.make();
  await n.checkDeadlines();
  assert.equal(env.shown.length, 1);
  assert.equal(env.shown[0]!.title, "마감 24시간 전 · 과제");
  assert.match(env.shown[0]!.body, /과제 1 · 논리회로 · 12월 11일 \(금\) 05:00까지/);
  assert.equal(env.shown[0]!.section, "tasks");
  await n.checkDeadlines();
  assert.equal(env.shown.length, 1, "not repeated");
  n = env.make();
  await n.checkDeadlines();
  assert.equal(env.shown.length, 1, "not repeated after restart");
  env.at("2026-12-10T17:30:00Z");
  await n.checkDeadlines();
  assert.equal(env.shown.length, 2);
  assert.equal(env.shown[1]!.title, "마감 3시간 전 · 과제");
  assert.equal((await stat(join(env.dir, "alerts.json"))).mode & 0o777, 0o600);
});

test("first seen inside 3 h sends one alert, not two", async () => {
  const env = await setup(() => [item({ dueAt: "2026-12-10T02:00:00Z" })]);
  const n = env.make();
  await n.checkDeadlines(); await n.checkDeadlines();
  assert.deepEqual(env.shown.map((a) => a.title), ["마감 3시간 전 · 과제"]);
});

test("nothing for submitted, overdue, far away, not yet open, hidden or turned off", async () => {
  const at = "2026-12-10T05:00:00Z";
  const items = () => [
    item({ moduleItemId: "done", dueAt: at, submission: { ...item({}).submission!, state: "submitted" } }),
    item({ moduleItemId: "late", dueAt: "2026-12-09T23:00:00Z" }),
    item({ moduleItemId: "far", dueAt: "2026-12-13T00:00:00Z" }),
    item({ moduleItemId: "closed", dueAt: at, unlockAt: "2026-12-10T03:00:00Z" }),
    item({ moduleItemId: "hidden", dueAt: at }),
  ];
  let on = true;
  const env = await setup(items, { enabled: () => on });
  const n = env.make();
  await n.setSkip([`${COURSE}:hidden`]);
  await n.checkDeadlines();
  assert.deepEqual(env.shown, []);
  on = false;
  const env2 = await setup(() => [item({ dueAt: at })], { enabled: () => on });
  await env2.make().checkDeadlines();
  assert.deepEqual(env2.shown, []);
});

test("a changed due date alerts again; many alerts become one summary", async () => {
  let due = "2026-12-10T10:00:00Z";
  const env = await setup(() => [item({ dueAt: due })]);
  const n = env.make();
  await n.checkDeadlines();
  due = "2026-12-10T12:00:00Z";
  await n.checkDeadlines();
  assert.equal(env.shown.length, 2, "extended deadline is a new deadline");
  const many = await setup(() => ["a", "b", "c", "d"].map((id) => item({ moduleItemId: id, title: id, dueAt: "2026-12-10T10:00:00Z" })));
  await many.make().checkDeadlines();
  assert.deepEqual(many.shown.map((a) => a.title), ["마감이 가까운 일 4개"]);
});

test("lectures that count for attendance alert as 강의", async () => {
  const env = await setup(() => [item({ kind: "video", title: "3주차 강의", submission: undefined, usesAttendance: true, attendance: "none", dueAt: "2026-12-10T10:00:00Z" })]);
  await env.make().checkDeadlines();
  assert.equal(env.shown[0]!.title, "마감 24시간 전 · 강의");
});

function manifest(resources: { id: string; kind: "notice" | "file" | "assignment"; title: string; source?: "lms" | "manual" }[]): CollectionManifest {
  return { items: resources.map((r) => ({ resource: { courseId: COURSE, source: "lms", sourceId: r.id, revision: 1, updatedAt: "2026-12-10T00:00:00Z", ...r }, assets: [] })) } as unknown as CollectionManifest;
}
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

test("new notices, assignments and materials after a collection; the first collection only remembers", async () => {
  let current = manifest([{ id: id(1), kind: "notice", title: "OT 안내" }]);
  const env = await setup(() => [], { manifest: () => current });
  const n = env.make();
  await n.checkNew();
  assert.equal(env.shown.length, 0, "first sight is not news");
  current = manifest([
    { id: id(1), kind: "notice", title: "OT 안내" },
    { id: id(2), kind: "notice", title: "휴강 공지" },
    { id: id(3), kind: "assignment", title: "과제 2" },
    { id: id(4), kind: "file", title: "5주차.pdf" },
    { id: id(5), kind: "file", title: "내 필기", source: "manual" },
  ]);
  await n.checkNew([COURSE]);
  assert.deepEqual(env.shown.map((a) => [a.title, a.body, a.section]), [
    ["새 공지 · 논리회로", "휴강 공지", "notice"],
    ["새 과제 · 논리회로", "과제 2", "tasks"],
    ["새 자료 1개 · 논리회로", "5주차.pdf", "book"],
  ]);
  await env.make().checkNew();
  assert.equal(env.shown.length, 3, "remembered across restarts");
  // An item missing from one run is not news when it comes back.
  current = manifest([{ id: id(1), kind: "notice", title: "OT 안내" }]);
  await n.checkNew();
  current = manifest([{ id: id(1), kind: "notice", title: "OT 안내" }, { id: id(2), kind: "notice", title: "휴강 공지" }]);
  await n.checkNew();
  assert.equal(env.shown.length, 3);
  const saved = JSON.parse(await readFile(join(env.dir, "alerts.json"), "utf8")) as { seen: Record<string, string[]> };
  assert.ok(!JSON.stringify(saved).includes("휴강"), "only ids are kept on disk");
});

test("a broken state file starts over instead of failing", async () => {
  const env = await setup(() => [item({ dueAt: "2026-12-10T10:00:00Z" })]);
  const { writeFile } = await import("node:fs/promises");
  await writeFile(join(env.dir, "alerts.json"), "{not json");
  await env.make().checkDeadlines();
  assert.equal(env.shown.length, 1);
});

test("Seoul time label", () => {
  assert.equal(seoulTime("2026-12-10T14:59:00Z"), "12월 10일 (목) 23:59");
});

test("the menu bar's next deadlines: soonest first, past and hidden ones left out, even with alerts off", async () => {
  const env = await setup(() => [
    item({ moduleItemId: "late", title: "늦은 것", dueAt: "2026-12-20T00:00:00Z" }),
    item({ moduleItemId: "soon", title: "곧", dueAt: "2026-12-11T00:00:00Z" }),
    item({ moduleItemId: "past", title: "지남", dueAt: "2026-12-09T00:00:00Z" }),
    item({ moduleItemId: "hid", title: "뺀 것", dueAt: "2026-12-12T00:00:00Z" }),
  ], { enabled: () => false });
  const n = env.make();
  await n.setSkip([`${COURSE}:hid`]);
  assert.deepEqual((await n.upcoming(3)).map((d) => [d.title, d.course]), [["곧", "논리회로"], ["늦은 것", "논리회로"]]);
  assert.equal((await n.upcoming(1)).length, 1);
  assert.deepEqual(env.shown, []);
});
