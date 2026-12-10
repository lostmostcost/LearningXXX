import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { CollectionManifest } from "@learningxxx/contracts";
import { StudyNotes, examMaterial, examPrompt, studyPrompt } from "../src/study-notes.ts";
import type { WeekNote } from "../src/week-notes.ts";

const C = "11111111-1111-4111-8111-111111111111", W1 = "22222222-2222-4222-8222-222222222221", W2 = "22222222-2222-4222-8222-222222222222";
const manifest = { course: { title: "논리회로" }, weeks: [{ id: W1, label: "3주차", order: 3 }, { id: W2, label: "4주차", order: 4 }], items: [{ resource: { weekId: W2, title: "4장 조합회로.pdf" }, assets: [] }] } as unknown as CollectionManifest;

describe("study notes", () => {
  it("reviews from the transcript, previews from the week's PDFs, and keeps them per week for the chat", async () => {
    const root = await mkdtemp(join(tmpdir(), "study-"));
    const prompts: string[] = [];
    const notes: WeekNote[] = [{ weekId: W1, kind: "transcript", title: "3주차 녹음", text: "[01:00] 카르노 맵은…" }];
    const study = new StudyNotes({ root, accountKey: () => "acct_abcdefgh", manifest: async () => manifest, notes: async () => notes, summary: async () => "# 논리회로",
      pdfText: async () => [{ title: "4장 조합회로.pdf", text: "멀티플렉서" }], write: async ({ prompt }) => { prompts.push(prompt); return prompt.includes("복습") ? "# 3주차 복습 노트\n- 카르노 맵" : "# 4주차 예습 노트\n- 멀티플렉서"; },
      now: () => new Date("2026-11-04T00:00:00Z") });
    try {
      await assert.rejects(study.make(C, W2, "review"), /전사나 정리본이 없어/);
      const review = await study.make(C, W1, "review");
      assert.match(review.markdown, /^# 3주차 복습 노트/);
      assert.ok(prompts[0]!.includes("카르노 맵은") && prompts[0]!.includes("확인 질문"));
      const preview = await study.make(C, W2, "preview");
      assert.ok(prompts[1]!.includes("멀티플렉서") && prompts[1]!.includes("4장 조합회로.pdf"));
      assert.equal(preview.weekId, W2);
      assert.deepEqual((await study.list(C)).map((n) => [n.weekId, n.kind]).sort(), [[W1, "review"], [W2, "preview"]].sort());
      assert.equal(await study.has(C, W2, "preview"), true);
      assert.deepEqual((await study.weekNotes(C)).map((n) => [n.weekId, n.title]).sort(), [[W1, "복습 노트"], [W2, "예습 노트"]].sort());
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("an exam pack covers the picked weeks, review notes first, and one per range", async () => {
    const root = await mkdtemp(join(tmpdir(), "exam-"));
    const prompts: string[] = [];
    const notes: WeekNote[] = [
      { weekId: W1, kind: "transcript", title: "3주차 녹음", text: "[01:00] 카르노 맵은 시험에 나옵니다" },
      { weekId: W2, kind: "notice", title: "4주차 공지", text: "실습 안내" },
      { weekId: undefined, kind: "memo", title: "주차 없는 메모", text: "범위 밖" },
    ];
    let account = "acct_abcdefgh";
    const study = new StudyNotes({ root, accountKey: () => account, manifest: async () => manifest, notes: async () => notes, summary: async () => undefined,
      pdfText: async (_c, w) => (w === W2 ? [{ title: "4장 조합회로.pdf", text: "멀티플렉서" }] : []),
      write: async ({ prompt }) => { prompts.push(prompt); return prompt.includes("시험 대비") ? "# 시험 대비: 3주차~4주차 (2개 주차)\n## 예상 문제\n1. 카르노 맵" : "# 3주차 복습 노트\n- 요약된 카르노 맵"; },
      now: () => new Date("2026-12-10T00:00:00Z") });
    try {
      await assert.rejects(study.makeExam(C, []), /주차를 다시 고르세요/);
      await assert.rejects(study.makeExam(C, [W1, "33333333-3333-4333-8333-333333333333"]), /주차를 다시 고르세요/);
      await study.make(C, W1, "review");
      const pack = await study.makeExam(C, [W2, W1]);
      assert.deepEqual(pack.weekIds, [W1, W2], "weeks in course order");
      const prompt = prompts.at(-1)!;
      assert.ok(prompt.includes("시험 범위: 3주차~4주차 (2개 주차)"));
      assert.ok(prompt.indexOf("요약된 카르노 맵") < prompt.indexOf("[01:00] 카르노 맵은"), "the review note comes before the transcript");
      assert.ok(prompt.includes("[강의 자료 PDF] 4장 조합회로.pdf") && prompt.includes("실습 안내"));
      assert.ok(!prompt.includes("범위 밖"));
      await study.makeExam(C, [W1, W2]);
      await study.makeExam(C, [W1]);
      assert.deepEqual((await study.exams(C)).map((e) => e.weekIds.length).sort(), [1, 2], "the same range replaces its pack");
      account = "acct_otherxxx";
      assert.deepEqual(await study.exams(C), [], "another account sees none");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("a long exam range shares the budget between weeks", () => {
    const text = examMaterial([{ id: W1, label: "3주차" }, { id: W2, label: "4주차" }], [
      { weekId: W1, source: "녹음 전사", title: "긴 전사", text: "가".repeat(5000), rank: 2 },
      { weekId: W2, source: "정리본", title: "짧은 정리", text: "나".repeat(100), rank: 0 },
    ], 2000);
    assert.ok(text.includes("(이하 생략)"));
    assert.ok(text.includes("나".repeat(100)), "the other week keeps its share");
    assert.ok(text.length < 2300);
    assert.match(examPrompt({ course: "C", range: "1주차", material: "" }), /실제 시험 문제를 안다고 말하지 않습니다/);
  });

  it("asks not to invent", () => {
    assert.match(studyPrompt("preview", { course: "C", week: "1주차", materials: [], notes: [] }), /지어내지 않습니다/);
  });
});
