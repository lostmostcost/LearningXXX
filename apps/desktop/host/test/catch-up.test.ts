import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { Course, CourseLearningStatus, IpcResponse, LearningItem, MediaAsset, TranscriptionJob } from "@learningxxx/contracts";
import { CatchUpService, type CatchUpOptions } from "../src/catch-up.ts";

type Media = IpcResponse<"media.list">;
const ACC = "a".repeat(64);
const C1 = "11111111-1111-4111-8111-111111111111", C2 = "22222222-2222-4222-8222-222222222222";
const NOW = new Date("2026-12-06T03:00:00Z");
const course = (id: string, title: string) => ({ id, title, accountKey: ACC }) as unknown as Course;
const item = (over: Partial<LearningItem>): LearningItem => ({ kind: "material", title: "자료", completed: false, attendance: null, usesAttendance: false, period: "open", unlockAt: null, dueAt: null, lockAt: null, ...over });
const status = (courseId: string, items: LearningItem[]): CourseLearningStatus => ({ schemaVersion: 1, courseId, fetchedAt: NOW.toISOString(), items, errors: [] });
const asset = (id: string, courseId: string, sourceId: string) => ({ id, courseId, title: sourceId, source: { type: "lms_video", sourceId } }) as unknown as MediaAsset;
const job = (id: string, assetId: string, s: TranscriptionJob["status"], at = "2026-12-06T01:00:00Z") => ({ id, sourceAssetId: assetId, status: s, updatedAt: at, ...(s === "failed" ? { errorCode: "ENGINE_UNAVAILABLE" } : {}) }) as unknown as TranscriptionJob;
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

function setup(over: Partial<CatchUpOptions> = {}, auto = true) {
  const calls: string[] = [];
  let account: string | undefined = ACC;
  let paused = false;
  const media: Record<string, Media> = {
    [C1]: { assets: [asset(id(1), C1, "v-done"), asset(id(2), C1, "v-failed")], jobs: [job(id(11), id(1), "succeeded"), job(id(12), id(2), "failed")], transcripts: [{ id: id(21), sourceAssetId: id(1) }], downloads: [], removed: [], recordings: [] } as unknown as Media,
    [C2]: { assets: [], jobs: [], transcripts: [], downloads: [], removed: [], recordings: [] } as unknown as Media,
  };
  const statuses: Record<string, CourseLearningStatus> = {
    [C1]: status(C1, [
      item({ title: "1주차 PDF", moduleItemId: "101" }),
      item({ title: "본 자료", moduleItemId: "102", completed: true }),
      item({ title: "공개 전", moduleItemId: "103", unlockAt: "2026-12-10T00:00:00Z" }),
      item({ title: "기간 끝", moduleItemId: "104", lockAt: "2026-12-01T00:00:00Z" }),
      item({ title: "숨긴 자료", moduleItemId: "105" }),
      item({ kind: "video", title: "강의", moduleItemId: "106", usesAttendance: true, attendance: "none" }),
    ]),
    [C2]: status(C2, [item({ title: "2과목 PDF", moduleItemId: "201" }), item({ kind: "video", title: "숨긴 강의", moduleItemId: "202", sourceRef: "commons:v-hidden" })]),
  };
  let n = 100;
  const options: CatchUpOptions = {
    accountKey: () => account,
    courses: async () => [course(C1, "과목1"), course(C2, "과목2")],
    status: async (courseId) => statuses[courseId],
    recordView: async (courseId, moduleItemId) => { calls.push(`view:${moduleItemId}`); },
    videos: async (courseId) => ({ videos: courseId === C1 ? [{ sourceId: "v-done", title: "받고 전사함" }, { sourceId: "v-failed", title: "전사 실패" }, { sourceId: "v-new", title: "새 강의" }] : [{ sourceId: "v-hidden", title: "숨긴 강의" }, { sourceId: "v-new2", title: "새 강의2" }] }),
    // `auto`: the transcription queue finishes whatever waits each time the list is read.
    media: async (courseId) => { if (auto) finishAll(); return media[courseId]!; },
    download: async (courseId, sourceId) => {
      calls.push(`download:${sourceId}`);
      const d = id(n++), a = id(n++);
      media[courseId]!.downloads.push({ id: d, courseId, sourceId, title: sourceId, status: "succeeded" });
      media[courseId]!.assets.push(asset(a, courseId, sourceId));
      media[courseId]!.jobs.push(job(id(n++), a, "queued"));
      return { downloadId: d };
    },
    waitDownload: async () => { calls.push("wait"); },
    cancelDownload: async () => { calls.push("cancelDownload"); },
    retryTranscription: async (courseId, jobId) => { calls.push(`retry:${jobId}`); const j = media[courseId]!.jobs.find((x) => x.id === jobId)!; j.status = "queued"; delete (j as { errorCode?: string }).errorCode; },
    transcriptionPaused: () => paused,
    resumeTranscription: async () => { calls.push("resume"); paused = false; },
    now: () => NOW,
    pollMs: 1,
    ...over,
  };
  const service = new CatchUpService(options);
  /** Every queued transcription finishes. */
  function finishAll() { for (const m of Object.values(media)) for (const j of m.jobs) if (j.status === "queued" || j.status === "running") { j.status = "succeeded"; m.transcripts.push({ id: id(n++), sourceAssetId: j.sourceAssetId } as never); } }
  return { service, calls, media, finishAll, setAccount: (a: string | undefined) => { account = a; }, setPaused: (p: boolean) => { paused = p; } };
}

describe("CatchUpService (WBS-119)", () => {
  it("plans only unviewed open materials and lectures without a transcript, leaving hidden items out", async () => {
    const { service, calls } = setup();
    const plan = await service.plan([`${C1}:105`, `${C2}:202`]);
    assert.deepEqual(plan.steps.map((s) => `${s.kind}:${s.ref}`), [
      "view:101", "view:201", "transcribe:v-failed", "download:v-new", "transcribe:v-new", "download:v-new2", "transcribe:v-new2",
    ]);
    assert.ok(plan.steps.every((s) => s.state === "waiting"));
    assert.deepEqual(calls, [], "planning changes nothing");
  });

  it("covers every kind of linked recording against the LMS list (WBS-120)", async () => {
    const videos = [{ sourceId: "v-imported", title: "가져온 전사" }, { sourceId: "v-live", title: "녹음 중" }, { sourceId: "v-redo", title: "전사 실패 녹음" }, { sourceId: "v-broken", title: "실패한 녹음" }];
    const { service, media, calls } = setup({ videos: async (courseId) => ({ videos: courseId === C2 ? videos : [] }) });
    const rec = (n: number, lecture: string, st: string) => ({ id: id(n), courseId: C2, lectureSourceId: lecture, status: st, ...(st === "recording" || st === "failed" ? {} : { originalAssetId: id(n + 1) }) });
    const recAsset = (n: number) => ({ id: id(n + 1), courseId: C2, title: "녹음", source: { type: "recording", recordingId: id(n) } }) as unknown as MediaAsset;
    const m = media[C2]!;
    m.recordings.push(rec(300, "v-imported", "finalized") as never, rec(310, "v-live", "recording") as never, rec(320, "v-redo", "finalized") as never, rec(330, "v-broken", "failed") as never);
    m.assets.push(recAsset(300), recAsset(320));
    m.transcripts.push({ id: id(400), sourceAssetId: id(301), engine: "imported" } as never);
    m.jobs.push(job(id(401), id(321), "failed"));
    const plan = await service.plan([`${C2}:202`]);
    assert.deepEqual(plan.steps.filter((s) => s.courseId === C2 && s.kind !== "view").map((s) => `${s.kind}:${s.ref}`), [
      "transcribe:v-redo", "download:v-broken", "transcribe:v-broken",
    ]);
    const started = service.start(plan.planId);
    assert.equal(started.phase, "running");
    for (let i = 0; i < 200 && service.status().phase === "running"; i++) await new Promise((r) => setTimeout(r, 2));
    assert.equal(service.status().phase, "done");
    assert.ok(calls.includes(`retry:${id(401)}`), "the linked recording's failed transcription is retried");
    assert.ok(!calls.some((c) => c === "download:v-imported" || c === "download:v-live" || c === "download:v-redo"));
    assert.ok(service.status().steps.filter((s) => s.kind === "transcribe").every((s) => s.state === "done"));
  });

  it("runs the confirmed plan in order: views, failed transcriptions again, downloads one by one, then follows transcription", async () => {
    const { service, calls, finishAll } = setup({}, false);
    const plan = await service.plan([`${C1}:105`, `${C2}:202`]);
    service.start(plan.planId);
    setTimeout(finishAll, 20);
    await service.idle();
    assert.deepEqual(calls, ["view:101", "view:201", `retry:${id(12)}`, "download:v-new", "wait", "download:v-new2", "wait"]);
    const state = service.status();
    assert.equal(state.phase, "done");
    assert.ok(state.steps.every((s) => s.state === "done"), JSON.stringify(state.steps));
  });

  it("only the confirmed plan runs, once", async () => {
    const { service } = setup();
    assert.throws(() => service.start(id(999)), /stale plan/);
    const plan = await service.plan();
    service.start(plan.planId);
    assert.throws(() => service.start(plan.planId), /busy/);
    await service.cancel();
    assert.throws(() => service.start(plan.planId), /stale plan/);
  });

  it("resumes paused transcription when lectures are part of the plan", async () => {
    const { service, calls, setPaused, finishAll } = setup();
    setPaused(true);
    const plan = await service.plan();
    assert.equal(plan.transcriptionPaused, true);
    service.start(plan.planId); finishAll();
    await service.idle();
    assert.equal(calls[0], "resume");
  });

  it("a failed view is shown and the rest still runs; a sign-in failure skips the remaining views", async () => {
    const auth = Object.assign(new Error("x"), { appError: { code: "AUTH_REQUIRED", message: "학교 로그인이 필요합니다." } });
    const { service, calls, finishAll } = setup({ recordView: async (_c, m) => { calls.push(`view:${m}`); throw auth; } });
    const plan = await service.plan();
    service.start(plan.planId); finishAll();
    await service.idle();
    const views = service.status().steps.filter((s) => s.kind === "view");
    assert.equal(views[0]!.state, "failed");
    assert.ok(views.slice(1).every((s) => s.state === "skipped"));
    assert.ok(calls.includes("download:v-new"), "downloads still run");
    assert.equal(service.status().phase, "done");
  });

  it("a full disk stops the remaining downloads and their transcriptions", async () => {
    const holder: { media?: Record<string, Media>; calls?: string[] } = {};
    const s2 = setup({ download: async (courseId, sourceId) => { holder.calls!.push(`download:${sourceId}`); const d = id(500); holder.media![courseId]!.downloads.push({ id: d, courseId, sourceId, title: sourceId, status: "failed", errorCode: "DISK_FULL" } as never); return { downloadId: d }; } });
    holder.media = s2.media; holder.calls = s2.calls;
    const p2 = await s2.service.plan();
    s2.service.start(p2.planId); s2.finishAll();
    await s2.service.idle();
    const steps = s2.service.status().steps;
    const byRef = (kind: string, ref: string) => steps.find((s) => s.kind === kind && s.ref === ref)!;
    assert.equal(byRef("download", "v-new").state, "failed");
    assert.match(byRef("download", "v-new").message!, /디스크/);
    assert.equal(byRef("transcribe", "v-new").state, "skipped");
    assert.equal(byRef("download", "v-new2").state, "skipped");
    assert.equal(byRef("transcribe", "v-new2").state, "skipped");
    assert.deepEqual(s2.calls.filter((c) => c.startsWith("download")), ["download:v-new"]);
  });

  it("cancel stops after the current step and cancels the running download", async () => {
    let release!: () => void;
    const { service, calls } = setup({ waitDownload: () => new Promise<void>((r) => { release = r; }), cancelDownload: async () => { calls.push("cancelDownload"); release(); } });
    const plan = await service.plan();
    service.start(plan.planId);
    while (!calls.includes("download:v-new")) await new Promise((r) => setTimeout(r, 1));
    const state = await service.cancel();
    assert.equal(state.phase, "cancelled");
    assert.ok(calls.includes("cancelDownload"));
    assert.ok(!calls.includes("download:v-new2"));
    assert.ok(state.steps.filter((s) => s.ref === "v-new2").every((s) => s.state === "skipped"));
  });

  it("an account change stops the run", async () => {
    const holder: { set?: (a: string | undefined) => void } = {};
    const s = setup({ recordView: async () => { holder.set?.("b".repeat(64)); } });
    holder.set = s.setAccount;
    const plan = await s.service.plan();
    s.service.start(plan.planId);
    await s.service.idle();
    const state = s.service.status();
    assert.equal(state.phase, "stopped");
    assert.match(state.message!, /계정/);
    assert.equal(state.steps[0]!.state, "done");
    assert.ok(state.steps.slice(1).every((x) => x.state === "skipped"));
  });

  it("a failed transcription ends as failed with a way to retry", async () => {
    const s = setup({}, false);
    const plan = await s.service.plan();
    s.service.start(plan.planId);
    setTimeout(() => { for (const m of Object.values(s.media)) for (const j of m.jobs) if (j.status === "queued") { j.status = "failed"; (j as { errorCode?: string }).errorCode = "TRANSCRIPTION_FAILED"; } }, 20);
    await s.service.idle();
    const t = s.service.status().steps.filter((x) => x.kind === "transcribe");
    assert.ok(t.every((x) => x.state === "failed"));
    assert.match(t[0]!.message!, /다시 시도/);
    assert.equal(s.service.status().phase, "done");
  });

  it("without an account nothing is planned", async () => {
    const { service } = setup({ accountKey: () => undefined });
    await assert.rejects(service.plan(), /no account/);
  });
});
