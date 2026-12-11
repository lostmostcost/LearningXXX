import assert from "node:assert/strict";
import test from "node:test";
import { DraftError } from "../src/drafts.ts";
import { Rules, rulesFile } from "../src/rules.ts";
import { setup } from "./fake-lms.ts";

// 과제 1 is due 2026-12-15T14:59:00Z (23:59 Seoul).
async function withRules() {
  const s = setup();
  await s.monitor.run("test");
  const rules = new Rules({ store: s.store, drafts: s.drafts, courses: () => s.store.courses(), record: (c) => s.monitor.record(c), now: s.now });
  return { ...s, rules };
}

test("a rule is checked when added, and can be removed", async () => {
  const { rules } = await withRules();
  assert.throws(() => rules.add({ courseId: "999", hoursBefore: 6 }), DraftError);
  assert.throws(() => rules.add({ courseId: "777", hoursBefore: 0 }), /1~72/);
  assert.throws(() => rules.add({ courseId: "777", hoursBefore: 2.5 }), /1~72/);
  assert.throws(() => rules.add({ courseId: "777", hoursBefore: 6, kind: "all" }), /kind/);
  const r = rules.add({ courseId: "777", titleContains: " 과제 ", hoursBefore: 6 });
  assert.equal(r.course, "논리회로");
  assert.equal(r.titleContains, "과제");
  assert.equal(r.kind, "any");
  assert.deepEqual(rules.remove(r.id).id, r.id);
  assert.deepEqual(rules.list(), []);
  assert.throws(() => rules.remove(r.id), /없는 규칙/);
});

test("nothing is sent before the window, without a draft, or for a title the rule does not name", async () => {
  const { rules, drafts, sent, at } = await withRules();
  rules.add({ courseId: "777", titleContains: "퀴즈", hoursBefore: 6 });
  await drafts.save({ courseId: "777", assignmentId: "10", text: "초안" });
  at("2026-12-15T10:00:00Z");
  assert.equal(await rules.runOnce(), undefined, "title does not match");
  const wide = rules.add({ courseId: "777", hoursBefore: 6 });
  at("2026-12-15T08:00:00Z");
  assert.equal(await rules.runOnce(), undefined, "still 7 hours before");
  const [plan] = rules.plan();
  assert.equal(plan!.sendFrom, "2026-12-15T08:59:00.000Z");
  assert.equal(plan!.rule.id, wide.id);
  assert.deepEqual(sent, []);
});

test("inside the window the newest unsent draft goes in once; the day's limit holds", async () => {
  const { rules, drafts, sent, at, store } = await withRules();
  rules.add({ courseId: "777", titleContains: "과제", hoursBefore: 6 });
  await drafts.save({ courseId: "777", assignmentId: "10", text: "옛 초안" });
  const newest = await drafts.save({ courseId: "777", assignmentId: "10", text: "새 초안" });
  at("2026-12-15T10:00:00Z");
  assert.match((await rules.runOnce())!, /규칙 제출: 논리회로 · 과제 1 \(1번째\)/);
  assert.equal(sent.length, 1);
  assert.match(new URLSearchParams(sent[0]!.body).get("submission[body]")!, /새 초안/);
  assert.equal(drafts.list().find((d) => d.id === newest.id)?.submitted?.attempt, 1);
  assert.equal(drafts.log()[0]?.how, "규칙 제출");
  assert.match(store.changesSince(0, 10).at(-1)!.detail, /자동 제출 규칙으로 제출함/);
  assert.equal(rules.usedToday(), 1);
  assert.equal(await rules.runOnce(), undefined, "one a day, and the other draft is not sent over it");
  assert.equal(sent.length, 1);
  assert.match(rulesFile(rules).text, /"dailyLimit": 1/);
});

test("an assignment the LMS already shows as submitted is skipped, noted, and not tried again", async () => {
  const { rules, drafts, sent, at, assignment, store } = await withRules();
  rules.add({ courseId: "777", hoursBefore: 6 });
  await drafts.save({ courseId: "777", assignmentId: "10", text: "초안" });
  // Handed in on the LMS web page after the last check.
  assignment.submission = { workflow_state: "submitted", attempt: 1, submitted_at: "2026-12-15T09:00:00Z" };
  at("2026-12-15T10:00:00Z");
  assert.match((await rules.runOnce())!, /못 함/);
  assert.equal(sent.length, 0);
  assert.equal(drafts.log()[0]?.outcome, "건너뜀");
  assert.match(drafts.log()[0]!.message!, /이미 제출이 있습니다/);
  assert.equal(store.changesSince(0, 10).at(-1)?.kind, "submit_skipped");
  assert.equal(rules.usedToday(), 0, "a skip does not use the day's submission");
  assert.equal(await rules.runOnce(), undefined, "the same draft is not tried again");
});

test("a failed rule submission waits for the owner and counts against the day", async () => {
  const { rules, drafts, sent, at, failSubmit } = await withRules();
  rules.add({ courseId: "777", hoursBefore: 6 });
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "초안" });
  failSubmit();
  at("2026-12-15T10:00:00Z");
  assert.match((await rules.runOnce())!, /못 함/);
  assert.equal(drafts.log()[0]?.outcome, "실패");
  assert.equal(rules.usedToday(), 1);
  await drafts.save({ courseId: "777", assignmentId: "10", text: "다시" });
  at("2026-12-16T01:00:00Z");
  assert.equal(await rules.runOnce(), undefined, "after the deadline nothing goes in by rule");
  assert.equal(drafts.list().find((x) => x.id === d.id)?.submitted, undefined);
  assert.equal(sent.filter((s) => s.url.endsWith("/submissions")).length, 1);
});

test("paused rules send nothing; the app's requests apply once each, in order", async () => {
  const { rules, drafts, sent, at } = await withRules();
  const a = rules.add({ courseId: "777", hoursBefore: 6 });
  const b = rules.add({ courseId: "777", titleContains: "실습", hoursBefore: 3 });
  await drafts.save({ courseId: "777", assignmentId: "10", text: "초안" });
  at("2026-12-15T10:00:00Z");
  const signal = (requests: unknown[]) => JSON.stringify({ format: 1, requests });
  assert.deepEqual(rules.applySignals(signal([
    { id: "r2", at: "2026-12-15T09:02:00Z", action: "resume" },
    { id: "r1", at: "2026-12-15T09:01:00Z", action: "pause" },
    { id: "r3", at: "2026-12-15T09:03:00Z", action: "pause" },
    { id: "r4", at: "2026-12-15T09:04:00Z", action: "remove", ruleId: b.id },
    { id: "r5", at: "2026-12-15T09:05:00Z", action: "remove", ruleId: "unknown" },
    { at: "x", action: "resume" },
  ])), ["앱 요청: 자동 제출 멈춤", "앱 요청: 자동 제출 다시 켬", "앱 요청: 자동 제출 멈춤", "앱 요청: 규칙 삭제"]);
  assert.equal(rules.paused(), true);
  assert.deepEqual(rules.list().map((r) => r.id), [a.id]);
  assert.equal(await rules.runOnce(), undefined);
  assert.deepEqual(sent, []);
  assert.match(rulesFile(rules).text, /"paused": true/);
  assert.deepEqual(rules.applySignals(signal([{ id: "r3", at: "2026-12-15T09:03:00Z", action: "pause" }, { id: "r6", at: "2026-12-15T09:06:00Z", action: "resume" }])), ["앱 요청: 자동 제출 다시 켬"], "an applied request is not applied again");
  assert.deepEqual(rules.applySignals("not json"), []);
  assert.match((await rules.runOnce())!, /규칙 제출/);
});
