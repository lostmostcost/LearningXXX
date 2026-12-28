import assert from "node:assert/strict";
import { test } from "node:test";
import { outputSize, outputTime } from "../src/files.ts";

test("output size and time read naturally (WBS-081)", () => {
  assert.equal(outputSize(900), "900 B");
  assert.equal(outputSize(12 * 1024), "12 KB");
  assert.equal(outputSize(1.4 * 1024 ** 2), "1.4 MB");
  assert.match(outputTime("2026-11-03T18:12:00Z"), /11월 4일.*03:12/);
  assert.equal(outputTime("nope"), "");
});
