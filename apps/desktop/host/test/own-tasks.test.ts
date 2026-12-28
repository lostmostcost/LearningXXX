import assert from "node:assert/strict";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { OwnTasks } from "../src/own-tasks.ts";

const A = "acct_abcdefgh", B = "acct_zzzzzzzz", ID = "11111111-1111-4111-8111-111111111111";

test("나의 할 일: add, finish, give a date, remove; per account; the window is told", async () => {
  const root = await mkdtemp(join(tmpdir(), "own-tasks-"));
  let account: string | undefined = A, told = 0;
  const own = new OwnTasks({ root, accountKey: () => account, onChange: () => { told++; }, now: () => new Date("2026-12-29T00:00:00Z") });
  assert.deepEqual(await own.list(), { tasks: [], hidden: null });
  const [task] = (await own.save({ text: "교재 사기" })).tasks;
  assert.deepEqual({ ...task, id: "" }, { id: "", text: "교재 사기", done: false, dueAt: null, updatedAt: "2026-12-29T00:00:00.000Z" });
  await own.save({ id: task!.id, dueAt: "2026-12-31T14:59:00Z" });
  await own.save({ id: task!.id, done: true });
  assert.deepEqual((await own.list()).tasks.map((t) => [t.text, t.done, t.dueAt]), [["교재 사기", true, "2026-12-31T14:59:00Z"]]);
  assert.equal(told, 3);
  await assert.rejects(own.save({ id: ID, done: true }), /그 할 일이 없습니다/);
  await assert.rejects(own.save({}), /내용을 적어/);
  account = B;
  assert.deepEqual((await own.list()).tasks, []);
  account = undefined;
  await assert.rejects(own.list(), /계정을 확인/);
  account = A;
  assert.deepEqual((await own.remove(task!.id)).tasks, []);
});

test("the list kept in the window before is taken over once, and calls made at once all count", async () => {
  const root = await mkdtemp(join(tmpdir(), "own-tasks-"));
  const own = new OwnTasks({ root, accountKey: () => A });
  const old = [{ id: ID, text: "보고서 표지", done: false }];
  await own.import(old); await own.import(old);
  await Promise.all([own.save({ text: "하나" }), own.save({ text: "둘" }), own.setHidden(A, ["c:1", "c:1"])]);
  assert.deepEqual((await own.list()).tasks.map((t) => t.text), ["보고서 표지", "하나", "둘"]);
  assert.deepEqual((await own.list()).hidden, ["c:1"]);
});

test("a damaged list is reported, never replaced by an empty one", async () => {
  const root = await mkdtemp(join(tmpdir(), "own-tasks-"));
  const own = new OwnTasks({ root, accountKey: () => A });
  await writeFile(join(root, `${A}.json`), "{ broken");
  await assert.rejects(own.list(), /읽지 못했습니다/);
  await assert.rejects(own.save({ text: "새 일" }), /읽지 못했습니다/);
  assert.equal(await readFile(join(root, `${A}.json`), "utf8"), "{ broken");
});
