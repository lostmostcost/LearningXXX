import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_AUTOMATION, type AutomationSettings, type CourseMeeting } from "@learningxxx/contracts";
import { AutomationService, lecturePlan, untilMeeting, type AutomationOptions } from "../src/automation.ts";

const C = "11111111-1111-4111-8111-111111111111", A = "22222222-2222-4222-8222-222222222222", T = "33333333-3333-4333-8333-333333333333", W = "44444444-4444-4444-8444-444444444444";

function setup(settings: Partial<AutomationSettings>, over: Partial<AutomationOptions> = {}, now = new Date("2026-11-02T00:00:00Z")) {
  const calls: string[] = [];
  const auto = new AutomationService({
    settings: () => ({ ...DEFAULT_AUTOMATION, ...settings }),
    correct: async ({ transcriptId }) => { calls.push(`correct:${transcriptId}`); return { transcriptId: "corrected" }; },
    readable: async ({ transcriptId }) => { calls.push(`readable:${transcriptId}`); },
    mentions: async ({ transcriptId }) => { calls.push(`mentions:${transcriptId}`); return 1; },
    courseMd: async (courseId) => { calls.push(`courseMd:${courseId}`); },
    review: async ({ weekId }) => { calls.push(`review:${weekId}`); },
    weekOf: async () => W,
    preview: { courses: async () => [{ id: C, title: "과목" }], meetings: async () => [], currentWeek: async () => W, has: async () => false, make: async ({ weekId }) => { calls.push(`preview:${weekId}`); } },
    now: () => now,
    ...over,
  });
  return { auto, calls };
}

describe("automation", () => {
  it("does nothing that uses Claude unless turned on", async () => {
    const { auto, calls } = setup({});
    auto.transcribed({ courseId: C, assetId: A, transcriptId: T, title: "1강" });
    auto.changed(C);
    await auto.tick();
    await auto.idle();
    assert.deepEqual(calls, []);
  });

  it("runs the turned-on steps in order, one at a time, later steps on the corrected version", async () => {
    const { auto, calls } = setup({ correct: true, readable: true, mentions: true, review: true, courseMd: true });
    auto.transcribed({ courseId: C, assetId: A, transcriptId: T, title: "1강" });
    auto.transcribed({ courseId: C, assetId: A, transcriptId: T, title: "1강" });
    await auto.idle();
    assert.deepEqual(calls, [`correct:${T}`, "readable:corrected", "mentions:corrected", `review:${W}`, `courseMd:${C}`]);
    assert.equal(auto.status().recent.length, 5);
    assert.ok(auto.status().recent.every((r) => r.ok));
  });

  it("records a failed step and still runs the next", async () => {
    const { auto, calls } = setup({ readable: true, mentions: true }, { readable: async () => { throw Object.assign(new Error("x"), { appError: { message: "사용량 한도" } }); } });
    auto.transcribed({ courseId: C, assetId: A, transcriptId: T, title: "1강" });
    await auto.idle();
    assert.deepEqual(calls, [`mentions:${T}`]);
    const failed = auto.status().recent.find((r) => !r.ok)!;
    assert.equal(failed.message, "사용량 한도");
  });

  it("makes course.md at most every 30 minutes per course", async () => {
    let now = new Date("2026-11-02T00:00:00Z");
    const { auto, calls } = setup({ courseMd: true }, { now: () => now });
    auto.changed(C); await auto.idle();
    now = new Date("2026-11-02T00:10:00Z");
    auto.changed(C); auto.changed(C); await auto.idle();
    assert.deepEqual(calls, [`courseMd:${C}`], "the second waits");
    auto.stop();
  });

  it("makes a preview within 3 hours before class, once per week", async () => {
    const meeting: CourseMeeting = { day: "월", start: "10:30", end: "12:00" };
    // Monday 2026-11-02 08:00 Seoul = 2026-11-01T23:00Z.
    assert.equal(untilMeeting(meeting, new Date("2026-11-01T23:00:00Z")), 2.5 * 3600_000);
    assert.equal(untilMeeting(meeting, new Date("2026-11-02T02:00:00Z")), 7 * 86_400_000 - 30 * 60_000, "just after it started: next week");
    let has = false;
    const near = setup({ preview: true }, { preview: { courses: async () => [{ id: C, title: "과목" }], meetings: async () => [meeting], currentWeek: async () => W, has: async () => has, make: async ({ weekId }) => { near.calls.push(`preview:${weekId}`); has = true; } } }, new Date("2026-11-01T23:00:00Z"));
    await near.auto.tick(); await near.auto.idle(); await near.auto.tick(); await near.auto.idle();
    assert.deepEqual(near.calls, [`preview:${W}`]);
    const far = setup({ preview: true }, { preview: { courses: async () => [{ id: C, title: "과목" }], meetings: async () => [meeting], currentWeek: async () => W, has: async () => false, make: async () => { far.calls.push("preview"); } } }, new Date("2026-11-01T15:00:00Z"));
    await far.auto.tick(); await far.auto.idle();
    assert.deepEqual(far.calls, [], "10.5 hours before: not yet");
  });

  // WBS-126: the student's request for one week's lectures.
  it("corrects then makes the 정리본 from the corrected version on request, whatever the settings", async () => {
    const { auto, calls } = setup({});
    assert.equal(auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: true }), true);
    assert.equal(auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: true }), false);
    await auto.idle();
    assert.deepEqual(calls, [`correct:${T}`, "readable:corrected"]);
    assert.deepEqual(auto.status().recent.map((r) => r.title), ["정리본 · 1강", "교정 · 1강"]);
  });

  it("skips the 정리본 when the correction failed, so an earlier note is not replaced", async () => {
    const { auto, calls } = setup({}, { correct: async () => { throw Object.assign(new Error("x"), { appError: { message: "한도" } }); } });
    auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: true });
    await auto.idle();
    assert.deepEqual(calls, []);
    assert.deepEqual(auto.status().recent.map((r) => [r.ok, r.message]), [[false, "교정이 끝나지 않아 정리본을 건너뛰었습니다."], [false, "한도"]]);
  });

  it("plans only what a lecture still needs", () => {
    const engine = (name: string) => ({ name, version: "1" });
    const auto = { id: T, createdAt: "2026-11-02T00:00:00Z", engine: engine("qwen") };
    const fixed = { id: A, createdAt: "2026-11-03T00:00:00Z", engine: engine("fix") };
    const manual = { id: W, createdAt: "2026-11-04T00:00:00Z", engine: engine("manual") };
    assert.equal(lecturePlan([], false, "fix"), undefined);
    assert.deepEqual(lecturePlan([auto], false, "fix"), { transcriptId: T, correct: true, readable: true });
    assert.deepEqual(lecturePlan([auto], true, "fix"), { transcriptId: T, correct: true, readable: true });
    assert.deepEqual(lecturePlan([auto, fixed], false, "fix"), { transcriptId: A, correct: false, readable: true });
    assert.equal(lecturePlan([auto, fixed], true, "fix"), undefined);
    assert.deepEqual(lecturePlan([fixed, manual, auto], false, "fix"), { transcriptId: W, correct: false, readable: true });
  });

  // WBS-128: a usage limit holds the queue and retries the same step; nothing is dropped.
  it("waits out a usage limit and goes on from the same step", async () => {
    let tries = 0; const waits: number[] = [];
    const limit = () => Object.assign(new Error("limit"), { appError: { code: "USAGE_LIMIT", message: "한도", retryAfter: "2026-11-02T00:30:00Z" } });
    const { auto, calls } = setup({}, {
      correct: async ({ transcriptId }) => { if (++tries === 1) throw limit(); calls.push(`correct:${transcriptId}`); return { transcriptId: "corrected" }; },
      sleep: async (ms) => { waits.push(ms); },
    });
    auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: true });
    auto.request({ courseId: C, assetId: W, transcriptId: W, title: "2강", correct: false, readable: true });
    await auto.idle();
    assert.deepEqual(calls, [`correct:${T}`, "readable:corrected", `readable:${W}`]);
    assert.deepEqual(waits, [31 * 60_000], "until the stated reset plus a minute");
    assert.ok(auto.status().recent.every((r) => r.ok), "a limit is not a failure");
    assert.match(auto.status().recent.at(-1)!.title, /^Claude 사용량 한도 · 교정 · 1강/);
  });

  it("waits 15 minutes without a stated reset, and starts no second loop meanwhile", async () => {
    let release!: () => void; const waits: number[] = []; let tries = 0;
    const { auto, calls } = setup({}, {
      correct: async () => { if (++tries === 1) throw Object.assign(new Error("x"), { appError: { code: "USAGE_LIMIT" } }); calls.push("correct"); return { transcriptId: "c" }; },
      sleep: (ms) => { waits.push(ms); return new Promise<void>((r) => { release = r; }); },
    });
    auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: false });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(auto.status().running, "Claude 사용량 한도가 풀리기를 기다리는 중");
    auto.request({ courseId: C, assetId: W, transcriptId: W, title: "2강", correct: false, readable: true });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [], "nothing runs while the limit holds");
    release();
    await auto.idle();
    assert.deepEqual(waits, [15 * 60_000]);
    assert.deepEqual(calls, ["correct", `readable:${W}`]);
  });

  it("stop during a limit wait ends it and drops what waits", async () => {
    const { auto, calls } = setup({}, {
      correct: async () => { throw Object.assign(new Error("x"), { appError: { code: "USAGE_LIMIT" } }); },
      sleep: (_ms, signal) => new Promise<void>((r) => signal.addEventListener("abort", () => r(), { once: true })),
    });
    auto.request({ courseId: C, assetId: A, transcriptId: T, title: "1강", correct: true, readable: true });
    await new Promise((r) => setTimeout(r, 0));
    auto.stop();
    await auto.idle();
    assert.deepEqual(calls, []);
    assert.equal(auto.status().waiting, 0);
    assert.equal(auto.status().running, undefined);
  });
});

