import assert from "node:assert/strict";
import { test } from "node:test";
import { examRangeLabel, halfOf } from "../src/exam-range.ts";

const weeks = [5, 1, 3, 2, 4].map((n) => ({ id: `w${n}`, label: `${n}주차`, order: n }));

test("halves follow course order; the first half takes the odd week", () => {
  assert.deepEqual(halfOf(weeks, "first").map((w) => w.id), ["w1", "w2", "w3"]);
  assert.deepEqual(halfOf(weeks, "second").map((w) => w.id), ["w4", "w5"]);
  assert.deepEqual(halfOf([], "first"), []);
});

test("range labels: one week, a run, or a run with gaps", () => {
  assert.equal(examRangeLabel(weeks, ["w3"]), "3주차");
  assert.equal(examRangeLabel(weeks, ["w3", "w1", "w2"]), "1주차~3주차");
  assert.equal(examRangeLabel(weeks, ["w1", "w4"]), "1주차~4주차 중 2개");
  assert.equal(examRangeLabel(weeks, ["gone"]), "주차 정보 없음");
});
