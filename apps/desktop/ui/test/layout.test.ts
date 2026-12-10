import assert from "node:assert/strict";
import { test } from "node:test";
import { isNarrow, NARROW_WIDTH, nextPanel, workspacePanels } from "../src/layout.ts";

test("wide windows show the current main screen and only enabled tools", () => {
  assert.deepEqual(workspacePanels(1280, false, "tasks", true), ["library", "viewer", "memo"]);
  assert.deepEqual(workspacePanels(1280, false, "book", false), ["viewer"]);
});

test('the memo shares a wide Home view and replaces a narrow study view', () => {
  assert.deepEqual(workspacePanels(1280, true, 'book', false), ['home']);
  assert.deepEqual(workspacePanels(1280, true, 'book', true), ['home', 'memo']);
  assert.deepEqual(workspacePanels(700, false, 'media', true), ['memo']);
  assert.deepEqual(workspacePanels(700, false, 'media', false), ['media']);
  assert.deepEqual(workspacePanels(1280, false, 'tasks', false), ['library', 'viewer']);
});

test("narrow windows show the enabled global tools or the main screen", () => {
  assert.deepEqual(workspacePanels(700, false, "tasks", false), ["library", "viewer"]);
  assert.deepEqual(workspacePanels(700, false, "book", false), ["viewer"]);
  assert.deepEqual(workspacePanels(700, false, "book", true), ["memo"]);
});

test("the narrow boundary is exact", () => {
  assert.equal(isNarrow(NARROW_WIDTH - 1), true);
  assert.equal(isNarrow(NARROW_WIDTH), false);
});

test("F6 cycles forward and wraps", () => {
  const all = workspacePanels(1280, false, "tasks", true);
  assert.equal(nextPanel(undefined, all), "library");
  assert.equal(nextPanel("library", all), "viewer");
  assert.equal(nextPanel("memo", all), "library");
});

test("Shift+F6 cycles backward and wraps", () => {
  const all = workspacePanels(1280, false, "tasks", true);
  assert.equal(nextPanel("library", all, true), "memo");
});

test("focus on a hidden panel returns to the first visible one", () => {
  assert.equal(nextPanel("memo", workspacePanels(700, false, "book", false)), "viewer");
});

test("WBS-103: the tools column stays between its minimum and what leaves the middle readable", async () => {
  const { clampToolsWidth, readToolsWidth, TOOLS_MIN_WIDTH, TOOLS_WIDTH_KEY } = await import("../src/layout.ts");
  assert.equal(clampToolsWidth(500, 1400), 500);
  assert.equal(clampToolsWidth(100, 1400), TOOLS_MIN_WIDTH);
  assert.equal(clampToolsWidth(1200, 1400), 960, "never wider than the maximum");
  assert.equal(clampToolsWidth(700, 900), 540, "the middle keeps 360px");
  assert.equal(clampToolsWidth(700, 500), TOOLS_MIN_WIDTH, "a tiny window still shows the controls");
  assert.equal(clampToolsWidth(Number.NaN, 1400), TOOLS_MIN_WIDTH);
  assert.equal(readToolsWidth({ getItem: (k) => (k === TOOLS_WIDTH_KEY ? "420" : null) }), 420);
  assert.equal(readToolsWidth({ getItem: () => "abc" }), undefined);
  assert.equal(readToolsWidth({ getItem: () => null }), undefined);
  assert.equal(readToolsWidth({ getItem: () => { throw new Error("blocked"); } }), undefined);
});
