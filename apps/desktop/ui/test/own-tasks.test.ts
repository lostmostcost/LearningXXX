import assert from "node:assert/strict";
import { test } from "node:test";
import { readOldTasks, retireOldTasks } from "../src/own-tasks.ts";

test("the to-do list kept in the window before is handed over once and never thrown away", () => {
  const map = new Map([["learningxxx.tasks:acct_a", JSON.stringify([{ id: "1", text: "교재 사기", done: true }, { id: "2", text: " ", done: false }, { text: "id 없음" }])], ["learningxxx.tasks:acct_b", "{"]]);
  const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => { map.set(k, v); }, removeItem: (k: string) => { map.delete(k); } };
  assert.deepEqual(readOldTasks(storage, "acct_a"), [{ id: "1", text: "교재 사기", done: true }]);
  assert.deepEqual(readOldTasks(storage, "acct_b"), []);
  retireOldTasks(storage, "acct_a");
  assert.deepEqual(readOldTasks(storage, "acct_a"), []);
  assert.match(map.get("learningxxx.tasks:acct_a:moved")!, /교재 사기/);
});
