import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Course, CourseLearningStatus, LearningItem } from "@learningxxx/contracts";
import { WatchQueueService, itemOf, rateButtonId, rateFor, type WatchQueueOptions } from "../src/watch-queue.ts";

const ACC = "a".repeat(64);
const C1 = "11111111-1111-4111-8111-111111111111", C2 = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-06T03:00:00Z");
const course = (id: string, title: string) => ({ id, title, accountKey: ACC }) as unknown as Course;
const item = (over: Partial<LearningItem>): LearningItem => ({ kind: "video", title: "강의", completed: false, attendance: "none", usesAttendance: true, period: "open", unlockAt: null, dueAt: null, lockAt: null, ...over });
const status = (courseId: string, items: LearningItem[]): CourseLearningStatus => ({ schemaVersion: 1, courseId, fetchedAt: NOW.toISOString(), items, errors: [] });
const until = async (ok: () => boolean, what: string) => {
  for (let i = 0; i < 2000; i++) { if (ok()) return; await new Promise((r) => setTimeout(r, 1)); }
  assert.fail(`timed out: ${what}`);
};

/**
 * A simulated LMS window and player. Each read of the player while it plays
 * moves the lecture on by a minute at the current speed; a lecture is 5 minutes.
 * Finishing a lecture marks it completed in the LMS unless `lmsKeeps` says not.
 */
function setup(over: Partial<WatchQueueOptions> = {}) {
  const calls: string[] = [];
  let account: string | undefined = ACC;
  let shown: string | undefined;
  const p = { playing: false, position: 0, duration: 300, rate: 1, rates: [0.5, 1, 1.25, 1.5, 2], asking: false, resume: false, ready: true, progressLine: true };
  const lmsKeeps = new Set<string>();
  let slow = false;
  const statuses: Record<string, CourseLearningStatus> = {
    [C1]: status(C1, [
      item({ title: "1강", moduleItemId: "11" }),
      item({ title: "본 강의", moduleItemId: "12", completed: true }),
      item({ title: "공개 전", moduleItemId: "13", period: "not_open" }),
      item({ title: "기간 끝", moduleItemId: "14", lockAt: "2026-12-01T00:00:00Z" }),
      item({ kind: "material", title: "PDF", moduleItemId: "15" }),
      item({ title: "숨긴 강의", moduleItemId: "16" }),
    ]),
    [C2]: status(C2, [item({ title: "2강", moduleItemId: "21" })]),
  };
  const options: WatchQueueOptions = {
    accountKey: () => account,
    courses: async () => [course(C1, "과목1"), course(C2, "과목2")],
    status: async (courseId, refresh) => {
      if (refresh) calls.push(`status:${courseId.slice(0, 2)}`);
      if (refresh && slow) await new Promise((r) => setTimeout(r, 60_000).unref());
      return statuses[courseId];
    },
    open: async (_courseId, id, opts) => {
      calls.push(opts?.background ? `open:${id}:bg` : `open:${id}`);
      shown = id;
      Object.assign(p, { playing: false, position: 0, rate: 1 });
    },
    shownItem: () => shown,
    player: {
      state: async () => {
        if (p.playing) {
          p.position = Math.min(p.duration, p.position + 60 * p.rate);
          if (p.position >= p.duration) {
            p.playing = false;
            const it = Object.values(statuses).flatMap((s) => s.items).find((i) => i.moduleItemId === shown);
            if (it && !lmsKeeps.has(shown!)) it.completed = true;
          }
        }
        return { ready: p.ready, playing: p.playing, ended: p.position >= p.duration, rate: p.rate, position: p.position, duration: p.duration, rates: p.rates, asking: p.asking, resume: p.resume };
      },
      play: async () => { calls.push("play"); p.playing = true; },
      setRate: async (r) => { calls.push(`rate:${r}`); p.rate = r; },
      resume: async () => { calls.push("resume"); if (p.resume) Object.assign(p, { asking: false, resume: false, playing: true }); },
      progress: async () => {
        calls.push("progress");
        if (!p.progressLine) return undefined;
        const it = Object.values(statuses).flatMap((s) => s.items).find((i) => i.moduleItemId === shown);
        return { completed: !!it?.completed, text: it?.completed ? "학습 진행 상태: 5분(100%) 완료" : "학습 진행 상태: 0초(0%) 미완료" };
      },
    },
    setWindowBackground: (bg) => { calls.push(`bg:${bg ? "on" : "off"}`); },
    keepAwake: () => { calls.push("awake:start"); return () => { calls.push("awake:stop"); }; },
    closeWindow: () => { calls.push("close"); shown = undefined; },
    now: () => NOW,
    tickMs: 1,
    loadMs: 200,
    settleMs: 1,
    ...over,
  };
  const service = new WatchQueueService(options);
  return {
    service, calls, p, lmsKeeps,
    setAccount: (a: string | undefined) => { account = a; },
    setShown: (s: string | undefined) => { shown = s; },
    slowStatus: (on: boolean) => { slow = on; },
  };
}

describe("WatchQueueService (WBS-121)", () => {
  it("plans open lectures the LMS does not count as completed, leaving hidden ones out, and changes nothing", async () => {
    const { service, calls } = setup();
    const plan = await service.plan([`${C1}:16`]);
    assert.deepEqual(plan.steps.map((s) => s.ref), ["11", "21"]);
    assert.deepEqual(calls.filter((c) => !c.startsWith("status:")), [], "planning plays nothing");
  });

  it("plays each lecture with the player's own buttons at the chosen speed and moves on when the LMS counts it", async () => {
    const { service, calls } = setup();
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    await until(() => service.status().phase !== "running", "run ends");
    const s = service.status();
    assert.equal(s.phase, "done");
    assert.equal(s.background, false);
    assert.deepEqual(s.steps.map((x) => [x.ref, x.state, x.message]), [["11", "done", "LMS 학습 완료"], ["21", "done", "LMS 학습 완료"]]);
    assert.deepEqual(calls.filter((c) => !c.startsWith("status:")), ["awake:start", "open:11", "play", "rate:2", "progress", "open:21", "play", "rate:2", "progress", "close", "awake:stop"]);
  });

  it("plays in background mode when chosen, and closes the hidden window on completion, failure, or stop", async () => {
    { // normal background completion
      const { service, calls } = setup();
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 1.5, true);
      await until(() => service.status().phase !== "running", "run ends");
      const s = service.status();
      assert.equal(s.phase, "done");
      assert.equal(s.background, true);
      assert.deepEqual(calls.filter((c) => !c.startsWith("status:")), ["awake:start", "open:11:bg", "play", "rate:1.5", "progress", "open:21:bg", "play", "rate:1.5", "progress", "close", "awake:stop"]);
    }
    { // last lecture failed in background: hidden window is still closed so it does not linger invisibly
      const { service, calls, lmsKeeps } = setup();
      lmsKeeps.add("21");
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, true);
      await until(() => service.status().phase !== "running", "run ends");
      assert.equal(service.status().steps[1]!.state, "failed");
      assert.ok(calls.includes("close"));
    }
    { // stopped in background: hidden window is closed
      const { service, calls, p } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, true);
      await until(() => calls.includes("play"), "starts");
      const stopped = await service.stop();
      assert.equal(stopped.phase, "cancelled");
      assert.equal(stopped.background, true);
      assert.ok(calls.includes("close"));
    }
  });

  it("switches between visible and background mode live while running", async () => {
    const { service, calls, p } = setup();
    p.duration = 1_000_000;
    p.asking = true;
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2, true);
    await until(() => /백그라운드 재생을 끄면/.test(service.status().steps[0]!.message ?? ""), "explains how to show the hidden window");
    const visible = service.setBackground(false);
    assert.equal(visible.background, false);
    assert.ok(calls.includes("bg:off"));
    await until(() => service.status().steps[0]!.message === "플레이어의 안내 창에 답해 주세요.", "updates message once visible");
    const hidden = service.setBackground(true);
    assert.equal(hidden.background, true);
    assert.ok(calls.includes("bg:on"));
    await service.stop();
    assert.ok(calls.includes("close"));
  });

  it("closes the visible window only when the last lecture is completed and still shown (WBS-124)", async () => {
    { // the LMS does not count the last one: the visible window stays for the student to check
      const { service, calls, lmsKeeps } = setup();
      lmsKeeps.add("21");
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, false);
      await until(() => service.status().phase !== "running", "run ends");
      assert.equal(service.status().steps[1]!.state, "failed");
      assert.ok(!calls.includes("close"));
    }
    { // stopped by the student in visible mode: the lecture stays in its window
      const { service, calls, p } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, false);
      await until(() => calls.includes("play"), "starts");
      await service.stop();
      assert.ok(!calls.includes("close"));
    }
  });

  it("moves on as soon as the page's own status button says 완료, without waiting for the course status (WBS-123)", async () => {
    const t = setup();
    const plan = await t.service.plan([`${C1}:16`]);
    t.slowStatus(true); // the course status now takes far longer than the whole run may
    t.service.start(plan.planId, 2);
    await until(() => t.service.status().phase !== "running", "run ends");
    assert.deepEqual(t.service.status().steps.map((x) => [x.state, x.message]), [["done", "LMS 학습 완료"], ["done", "LMS 학습 완료"]]);
  });

  it("reads the course status when the page shows no status line (WBS-123)", async () => {
    const { service, calls, p } = setup();
    p.progressLine = false;
    const plan = await service.plan([`${C1}:16`]);
    calls.length = 0;
    service.start(plan.planId, 2);
    await until(() => service.status().phase !== "running", "run ends");
    assert.equal(service.status().phase, "done");
    assert.ok(service.status().steps.every((x) => x.state === "done"));
    assert.equal(calls.filter((c) => c.startsWith("status:")).length, 2, "one course read per lecture");
  });

  it("automatically answers the player's question to go on from where the student stopped (WBS-123)", async () => {
    const { service, calls, p } = setup();
    p.duration = 1_000_000;
    p.asking = true; p.resume = true;
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2, true);
    await until(() => calls.includes("rate:2"), "resumes and plays at speed");
    assert.ok(calls.includes("resume"));
    assert.ok(!calls.includes("play"), "the answer starts it; no extra play press");
    await service.stop();
  });

  it("never goes above the player's menu or the chosen speed", () => {
    assert.equal(rateFor(2, [0.5, 1, 1.25, 1.5, 2]), 2);
    assert.equal(rateFor(1.5, [0.5, 1, 1.25, 1.5, 2]), 1.5);
    assert.equal(rateFor(2, [0.5, 1, 1.25]), 1.25);
    assert.equal(rateFor(1, []), undefined);
    assert.equal(rateButtonId(2), "vc-pctrl-playback-rate-20");
    assert.equal(rateButtonId(1.25), "vc-pctrl-playback-rate-12.5");
    assert.equal(rateButtonId(0.5), "vc-pctrl-playback-rate-05");
    assert.equal(itemOf("https://khcanvas.khu.ac.kr/courses/9/modules/items/4781579?x=1"), "4781579");
    assert.equal(itemOf("https://e-campus.khu.ac.kr/xn-sso/login.php"), "");
    assert.equal(itemOf("about:blank"), "");
  });

  it("leaves a lecture the student paused in a visible window as it is, but resumes unexpected pauses in background mode", async () => {
    { // visible window: manual pause is respected
      const { service, calls, p } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, false);
      await until(() => calls.includes("rate:2"), "plays at speed");
      p.playing = false; // the student pressed pause
      await until(() => /직접 일시 정지함/.test(service.status().steps[0]!.message ?? ""), "notes the student's pause");
      await new Promise((r) => setTimeout(r, 20));
      assert.equal(calls.filter((c) => c === "play").length, 1, "not played again");
      const stopped = await service.stop();
      assert.equal(stopped.phase, "cancelled");
      assert.equal(stopped.steps[1]!.state, "skipped");
    }
    { // background window: unexpected pause resumes automatically
      const { service, calls, p } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, true);
      await until(() => calls.includes("rate:2"), "plays at speed");
      p.playing = false;
      await until(() => calls.filter((c) => c === "play").length >= 2, "resumes in background");
      await service.stop();
    }
  });

  it("waits for the lecture's own video before the speed and shows no empty position (intro clip)", async () => {
    const { service, calls, p } = setup();
    (p as { duration: number | undefined }).duration = undefined; // only the intro clip so far
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    await until(() => service.status().steps[0]!.message === "재생 중 · 1배속", "plays the intro without a position");
    assert.ok(!calls.some((c) => c.startsWith("rate:")), "no speed for the intro");
    p.duration = 1_000_000; p.position = 0;
    await until(() => /^재생 중 · 2배속 · \d+:\d\d\/\d+:\d\d$/.test(service.status().steps[0]!.message ?? ""), "speed and position once the lecture shows");
    await service.stop();
  });

  it("does nothing while the player asks the student something", async () => {
    const { service, calls, p } = setup();
    p.asking = true;
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    await until(() => service.status().steps[0]!.message === "플레이어의 안내 창에 답해 주세요.", "waits for the answer");
    assert.ok(!calls.includes("play"));
    await service.stop();
  });

  it("marks a lecture the LMS does not count yet and goes on", async () => {
    const { service, lmsKeeps } = setup();
    lmsKeeps.add("11");
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    await until(() => service.status().phase !== "running", "run ends");
    const [first, second] = service.status().steps;
    assert.equal(first!.state, "failed");
    assert.match(first!.message!, /LMS가 아직 완료로 표시하지 않았습니다/);
    assert.equal(second!.state, "done");
  });

  it("stops when the window is closed or shows another page", async () => {
    for (const [shown, message] of [[undefined, "이어 보기 창을 닫아 멈췄습니다."], ["99", "창에서 다른 페이지를 열어 이어 보기를 멈췄습니다."]] as const) {
      const { service, calls, p, setShown } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2);
      await until(() => calls.includes("play"), "starts");
      setShown(shown);
      await until(() => service.status().phase !== "running", "stops");
      assert.equal(service.status().phase, "stopped");
      assert.equal(service.status().message, message);
      assert.ok(service.status().steps.every((s) => s.state === "skipped"));
    }
  });

  it("gives up on a lecture whose player never shows and goes on", async () => {
    const { service, p } = setup();
    p.ready = false;
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    await until(() => service.status().steps[0]!.state === "failed", "first fails");
    assert.match(service.status().steps[0]!.message!, /플레이어가 열리지 않았습니다/);
    await service.stop();
  });

  it("starts only the confirmed plan, once, and stops on an account change", async () => {
    const { service, calls, p, setAccount } = setup();
    p.duration = 1_000_000;
    await assert.rejects(async () => service.start("00000000-0000-4000-8000-000000000000", 2), /stale plan/);
    const plan = await service.plan([`${C1}:16`]);
    service.start(plan.planId, 2);
    assert.throws(() => service.start(plan.planId, 2), /busy/);
    await until(() => calls.includes("play"), "starts");
    setAccount("b".repeat(64));
    await until(() => service.status().phase !== "running", "stops");
    assert.equal(service.status().message, "계정이 바뀌어 멈췄습니다.");
    await assert.rejects(async () => service.start(plan.planId, 2), /stale plan/);
  });

  it("prevents app suspension while running and always releases on stop or interruption (WBS-131)", async () => {
    { // released on manual stop
      const { service, calls, p } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      assert.ok(!calls.includes("awake:start"), "planning does not block sleep");
      service.start(plan.planId, 2, true);
      await until(() => calls.includes("play"), "starts");
      assert.equal(calls.filter((c) => c === "awake:start").length, 1);
      assert.equal(calls.filter((c) => c === "awake:stop").length, 0);
      await service.stop();
      assert.equal(calls.filter((c) => c === "awake:stop").length, 1);
    }
    { // released when interrupted by closing the window or changing accounts
      const { service, calls, p, setShown } = setup();
      p.duration = 1_000_000;
      const plan = await service.plan([`${C1}:16`]);
      service.start(plan.planId, 2, false);
      await until(() => calls.includes("play"), "starts");
      setShown(undefined);
      await until(() => service.status().phase !== "running", "stops");
      assert.equal(calls.filter((c) => c === "awake:start").length, 1);
      assert.equal(calls.filter((c) => c === "awake:stop").length, 1);
    }
  });

  it("plans nothing without an account", async () => {
    const { service, setAccount } = setup();
    setAccount(undefined);
    await assert.rejects(() => service.plan([]), /no account/);
  });
});
