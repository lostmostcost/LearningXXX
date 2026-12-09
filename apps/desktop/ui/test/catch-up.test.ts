import { describe, it } from "node:test";
import assert from "node:assert/strict";
import type { CatchUpStep, WatchStep } from "@learningxxx/contracts";
import { currentStep, progressLines, savedBackground, savedRate, stepLine, summarize, watchLine, watchProgress } from "../src/catch-up.ts";

const C = "11111111-1111-4111-8111-111111111111";
const step = (kind: CatchUpStep["kind"], state: CatchUpStep["state"], title = "항목", message?: string): CatchUpStep => ({ kind, state, courseId: C, courseTitle: "과목", title, ref: "1", ...(message ? { message } : {}) });

describe("catch-up words (WBS-119)", () => {
  it("counts each kind and lists only kinds that have steps", () => {
    const steps = [step("view", "done"), step("view", "failed"), step("view", "waiting"), step("download", "skipped"), step("transcribe", "done")];
    assert.deepEqual(summarize(steps).view, { total: 3, done: 1, failed: 1, skipped: 0 });
    assert.deepEqual(progressLines(steps), ["자료 열람 기록 1/3 · 실패 1", "강의 영상 받기 0/1 · 건너뜀 1", "강의 전사 1/1"]);
    assert.deepEqual(progressLines([step("view", "waiting")]), ["자료 열람 기록 0/1"]);
  });

  it("names the step in progress, a download before a transcription running beside it", () => {
    assert.equal(currentStep([step("transcribe", "running", "전사"), step("download", "running", "받기")])?.title, "받기");
    assert.equal(currentStep([step("view", "done"), step("download", "waiting", "다음")])?.title, "다음");
    assert.equal(currentStep([step("view", "done")]), undefined);
  });

  it("writes one line per step with the reason", () => {
    assert.equal(stepLine(step("download", "failed", "3주차", "디스크 공간이 부족합니다.")), "실패 · 강의 영상 받기 · 과목 · 3주차 — 디스크 공간이 부족합니다.");
  });
});

describe("watch queue words (WBS-121)", () => {
  const w = (state: WatchStep["state"], message?: string): WatchStep => ({ courseId: "11111111-1111-4111-8111-111111111111", courseTitle: "과목", title: "1강", ref: "1", state, ...(message ? { message } : {}) });
  it("counts the lectures and keeps the picked speed and background toggle", () => {
    assert.equal(watchProgress([w("done"), w("failed"), w("waiting")]), "강의 이어 보기 1/3 · 실패 1");
    assert.equal(watchLine(w("running", "재생 중 · 2배속")), "진행 중 · 과목 · 1강 — 재생 중 · 2배속");
    assert.equal(savedRate({ getItem: () => "1.5" }), 1.5);
    assert.equal(savedRate({ getItem: () => "3" }), 2);
    assert.equal(savedRate({ getItem: () => null }), 2);
    assert.equal(savedBackground({ getItem: () => "1" }), true);
    assert.equal(savedBackground({ getItem: () => "0" }), false);
    assert.equal(savedBackground({ getItem: () => null }), false);
  });
});
