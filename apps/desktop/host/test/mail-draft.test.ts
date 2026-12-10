import assert from "node:assert/strict";
import { test } from "node:test";
import type { CourseSyllabus, SyllabusDoc } from "@learningxxx/contracts";
import { MailDrafter, contactOf, mailPrompt, mailtoUrl, parseMail } from "../src/mail-draft.ts";

const doc = (facts: SyllabusDoc["facts"], fields: { label: string; value: string }[] = []): CourseSyllabus => ({
  sources: [{ id: "0123456789abcdef", kind: "school", label: "강의계획서", doc: { title: "t", sections: fields.length ? [{ heading: "교수 정보", blocks: [{ type: "fields", fields }] }] : [], facts, grading: [], weeks: [], books: [] } }],
});

test("professor and email come from the syllabus; hidden values and office/TA labels are skipped", () => {
  assert.deepEqual(contactOf(doc([{ label: "담당교수", value: "김교수 (전자공학과)" }, { label: "이메일", value: "prof.kim@khu.ac.kr" }])), { professor: "김교수", email: "prof.kim@khu.ac.kr" });
  assert.deepEqual(contactOf(doc([{ label: "연락처", value: "학교 로그인 후 공개", hidden: true }, { label: "교수 연구실", value: "공학관 301" }])), { professor: null, email: null });
  assert.deepEqual(contactOf(doc([{ label: "교강사", value: "박교수" }], [{ label: "E-mail", value: "문의: park@example.ac.kr" }])), { professor: "박교수", email: "park@example.ac.kr" });
  assert.deepEqual(contactOf(undefined), { professor: null, email: null });
});

test("the prompt keeps placeholders for the student and fences the student's text", () => {
  const p = mailPrompt({ course: "논리회로", professor: null, kind: "absence", detail: "12월 3일 병원 진료로 결석" });
  assert.match(p, /\[이름\], \[학번\]/);
  assert.match(p, /이름 모름/);
  assert.match(p, /<<<\n12월 3일 병원 진료로 결석\n>>>/);
});

test("subject and body are split; a missing subject falls back", () => {
  assert.deepEqual(parseMail("제목: [논리회로] 결석 사유\n---\n교수님 안녕하세요.\n감사합니다.", "x"), { subject: "[논리회로] 결석 사유", body: "교수님 안녕하세요.\n감사합니다." });
  assert.deepEqual(parseMail("교수님 안녕하세요.", "[논리회로] 기타 문의"), { subject: "[논리회로] 기타 문의", body: "교수님 안녕하세요." });
});

test("the drafter fills the recipient from the syllabus", async () => {
  let prompt = "";
  const d = new MailDrafter({ course: async () => "논리회로", syllabus: async () => doc([{ label: "교수", value: "이교수" }, { label: "이메일", value: "lee@khu.ac.kr" }]), write: async (i) => { prompt = i.prompt; return "제목: [논리회로] 과제 질문\n---\n본문"; } });
  assert.deepEqual(await d.draft("c", "assignment", "과제 2 제출 오류"), { subject: "[논리회로] 과제 질문", body: "본문", to: "lee@khu.ac.kr", professor: "이교수" });
  assert.match(prompt, /이교수 교수님/);
});

test("mailto encodes subject and body and drops a malformed address", () => {
  assert.equal(mailtoUrl({ to: "lee@khu.ac.kr", subject: "a b", body: "줄1\n줄2&x" }), "mailto:lee@khu.ac.kr?subject=a%20b&body=%EC%A4%841%0A%EC%A4%842%26x");
  assert.equal(mailtoUrl({ to: "x@y.com?bcc=evil@z.com", subject: "s", body: "b" }), "mailto:?subject=s&body=b");
});
