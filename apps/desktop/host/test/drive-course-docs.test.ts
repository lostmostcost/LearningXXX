import assert from "node:assert/strict";
import { test } from "node:test";
import type { CourseLearningStatus, CourseSyllabus } from "@learningxxx/contracts";
import { learningDoc, syllabusDoc } from "../src/drive/course-docs.ts";

const syllabus: CourseSyllabus = {
  refreshedAt: "2026-09-01T00:00:00Z",
  sources: [{
    id: "0123456789abcdef", kind: "school", label: "학교 강의계획서", url: "https://sugang.khu.ac.kr/x", fetchedAt: "2026-09-01T00:00:00Z",
    doc: {
      title: "합성 과목", facts: [{ label: "담당 교수", value: "홍길동" }, { label: "연락처", value: "학교 로그인 후 공개", hidden: true }],
      grading: [{ item: "중간고사", share: "30%", weight: 30 }, { item: "출석 | 태도", share: "10%", weight: 10 }],
      weeks: [{ label: "1주", date: "9/1", topic: "오리엔테이션" }], books: ["합성 교재"],
      sections: [{ heading: "수업 개요", blocks: [{ type: "text", text: "개요 문장" }] }],
    },
  }],
};

test("강의 계획서.md: class times from the timetable, facts, grading, weeks, books and the full text; hidden contact left out", () => {
  const d = syllabusDoc("합성 과목 (01분반)", syllabus, [{ day: "수", start: "15:00", end: "17:45", place: "호403" }])!;
  assert.match(d.text, /^# 합성 과목 \(01분반\) — 강의 계획서/);
  assert.match(d.text, /\| 수 \| 15:00–17:45 \| 호403 \|/);
  assert.match(d.text, /\*\*담당 교수\*\*: 홍길동/);
  assert.doesNotMatch(d.text, /학교 로그인 후 공개/);
  assert.match(d.text, /\| 출석 \\\| 태도 \| 10% \|/);
  assert.match(d.text, /\| 1주 \| 9\/1 \| 오리엔테이션 \|/);
  assert.match(d.text, /- 합성 교재/);
  assert.match(d.text, /### 계획서 전문\n\n#### 수업 개요\n개요 문장/);
  assert.match(d.text, /앱이 계획서를 읽은 시각/);
  assert.equal(syllabusDoc("x", { sources: [] }, []), undefined);
});

test("학습 현황.md: summary, what is still due, week tables; a later read with nothing new keeps the same fingerprint", () => {
  const status: CourseLearningStatus = {
    schemaVersion: 1, courseId: "11111111-1111-4111-8111-111111111111", fetchedAt: "2026-11-01T00:00:00Z", errors: [],
    grade: { currentScore: 87.5, currentGrade: null },
    items: [
      { kind: "video", title: "1주차 강의", weekLabel: "1주차", completed: true, attendance: "attendance", usesAttendance: true, period: "open", unlockAt: null, dueAt: "2026-09-08T14:59:59Z", lockAt: null, progressSec: 600, durationSec: 600 },
      { kind: "video", title: "2주차 강의", weekLabel: "2주차", completed: false, attendance: "absent", usesAttendance: true, period: "late_after", unlockAt: null, dueAt: "2026-09-15T14:59:59Z", lockAt: null },
      { kind: "assignment", title: "기말 보고서", weekLabel: "15주차", completed: false, attendance: null, usesAttendance: false, period: null, unlockAt: null, dueAt: "2026-12-20T14:59:59Z", lockAt: null,
        submission: { state: "unsubmitted", submittedAt: null, late: false, missing: false, attempt: null, types: [], allowedExtensions: [], allowedAttempts: null } },
    ],
  };
  const now = new Date("2026-12-01T00:00:00Z");
  const d = learningDoc("합성 과목", status, now)!;
  assert.match(d.text, /온라인 출석: 1 \/ 2 \(결석 1\)/);
  assert.match(d.text, /LMS 현재 점수: 87.5/);
  assert.match(d.text, /## 남은 마감[\s\S]*기말 보고서/);
  assert.match(d.text, /### 2주차[\s\S]*\| 결석 \|/);
  assert.match(d.text, /시청 100%/);
  const later = learningDoc("합성 과목", { ...status, fetchedAt: "2026-11-02T00:00:00Z" }, now)!;
  assert.equal(later.stable, d.stable);
  assert.notEqual(later.text, d.text);
  assert.equal(learningDoc("x", undefined), undefined);
});
