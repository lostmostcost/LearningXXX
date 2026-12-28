import assert from "node:assert/strict";
import { test } from "node:test";
import { menuEntries } from "../src/menu-model.ts";

const C = "11111111-1111-4111-8111-111111111111";

test("deadlines first, each opening its course; then open, collect, quit", () => {
  const entries = menuEntries({ deadlines: [{ title: "과제 1: 아주 아주 아주 아주 아주 아주 긴 제목의 과제", course: "논리회로", courseId: C, until: "2026-12-12T14:59:00Z" }], canSync: true, syncing: false, note: "12월 10일 (목) 12:00 수집 완료" });
  assert.deepEqual(entries.map((e) => (e.type === "separator" ? "-" : e.label.slice(0, 12))), ["다가오는 마감", "12월 12일 (토) ", "-", "YOLO UNIV 열기", "지금 새로 가져오기", "12월 10일 (목) ", "-", "YOLO UNIV 종료"]);
  const due = entries[1]!;
  assert.ok(due.type === "action" && due.action.kind === "course" && due.action.courseId === C);
  assert.ok(due.type === "action" && due.label.includes("…") && due.label.length < 70, "long titles are shortened");
});

test("collect is off without a saved school sign-in and while one runs", () => {
  const sync = (state: Parameters<typeof menuEntries>[0]) => menuEntries(state).find((e) => e.type === "action" && e.action.kind === "sync")!;
  assert.deepEqual([sync({ deadlines: [], canSync: false, syncing: false })].map((e) => e.type === "action" && [e.label, e.enabled]), [["지금 새로 가져오기 (설정에 학교 로그인 저장 필요)", false]]);
  assert.deepEqual([sync({ deadlines: [], canSync: true, syncing: true })].map((e) => e.type === "action" && [e.label, e.enabled]), [["새로 가져오는 중…", false]]);
  assert.equal(menuEntries({ deadlines: [], canSync: true, syncing: false })[0]!.type === "label" && (menuEntries({ deadlines: [], canSync: true, syncing: false })[0] as { label: string }).label, "다가오는 마감 없음");
});

test("a running recording comes first, with a way to end it", () => {
  const entries = menuEntries({ deadlines: [], canSync: true, syncing: false, recording: "논리회로" });
  assert.deepEqual(entries.slice(0, 3).map((e) => (e.type === "separator" ? "-" : e.label)), ["● 녹음 중 · 논리회로", "녹음 끝내고 저장", "-"]);
  assert.ok(entries[1]!.type === "action" && entries[1]!.action.kind === "stopRecording");
  assert.equal(menuEntries({ deadlines: [], canSync: true, syncing: false }).some((e) => e.type === "label" && e.label.includes("녹음")), false);
});
