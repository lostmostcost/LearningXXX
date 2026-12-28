import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { CourseProjection, LocalEntry } from "../src/drive/projection.ts";
import { WorkingCopy } from "../src/working-copy.ts";

const C = "11111111-1111-4111-8111-000000000001", course = ["2026-2학기", "논리회로"], WEEK = join("2026-2학기", "논리회로", "01 1주차");
const entry = (key: string, name: string, text: string, week = "01 1주차"): LocalEntry => ({ key, courseId: C, category: "material", folder: [...course, week], name, title: name, fingerprint: text, mimeType: "text/markdown", content: () => ({ kind: "bytes", data: Buffer.from(text), mimeType: "text/markdown" }), edit: { type: "copy" } });
function setup() {
  const base = mkdtempSync(join(tmpdir(), "copy-")), root = join(base, "YOLO UNIV");
  const make = () => new WorkingCopy({ root, stateFile: join(base, "state.json") });
  const copy = make();
  const run = (entries: LocalEntry[], certain = true, to = copy) => to.sync([{ courseId: C, folder: course, weeks: new Map(), entries } satisfies CourseProjection], new Set(certain ? [C] : []));
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  return { base, root, copy, make, run, read, list: (dir = WEEK) => readdirSync(join(root, dir)).sort() };
}

test("files appear in readable folders, follow the app, and come back when deleted here", async () => {
  const { base, run, read, root, list } = setup();
  writeFileSync(join(base, "ot.pdf"), "pdf");
  const pdf = { ...entry("a", "OT.pdf", "pdf"), content: () => ({ kind: "file" as const, path: join(base, "ot.pdf"), mimeType: "application/pdf" }) };
  await run([pdf, entry("b", "노트.md", "하나")]);
  assert.deepEqual([read(join(WEEK, "OT.pdf")), read(join(WEEK, "노트.md"))], ["pdf", "하나"]);
  await run([pdf, entry("b", "노트.md", "둘", "02 2주차")]);
  assert.deepEqual([list(), read(join(...course, "02 2주차", "노트.md"))], [["OT.pdf"], "둘"]);
  rmSync(root, { recursive: true });
  await run([pdf, entry("b", "노트.md", "둘")]);
  assert.deepEqual(list(), ["OT.pdf", "노트.md"].sort());
  await run([entry("b", "노트.md", "둘", "02 2주차")]);
  assert.equal(existsSync(join(root, WEEK)), false, "an empty week folder goes with its last file");
  await run([], false);
  assert.equal(read(join(...course, "02 2주차", "노트.md")), "둘", "nothing is removed when the app could not read everything");
});

test("what the student changed here is never lost: kept as it is, set aside for a newer one, and not removed", async () => {
  const { root, run, read, list } = setup(), note = join(WEEK, "노트.md");
  await run([entry("b", "노트.md", "앱 1")]);
  writeFileSync(join(root, note), "학생이 고침");
  await run([entry("b", "노트.md", "앱 1")]);
  assert.equal(read(note), "학생이 고침");
  await run([entry("b", "노트.md", "앱 2")]);
  assert.deepEqual([read(note), read(join(WEEK, "노트 (내가 고침).md"))], ["앱 2", "학생이 고침"]);
  writeFileSync(join(root, note), "또 고침");
  await run([entry("b", "노트.md", "앱 3")]);
  assert.equal(read(join(WEEK, "노트 (내가 고침) 2.md")), "또 고침");
  writeFileSync(join(root, note), "마지막");
  await run([]);
  assert.equal(read(note), "마지막");
  assert.equal(list().length, 3);
});

test("a file of the student's with the same name is set aside; an identical one from an earlier install is taken over", async () => {
  const { base, root, run, make, list, read } = setup();
  mkdirSync(join(root, WEEK), { recursive: true });
  writeFileSync(join(root, WEEK, "노트.md"), "내 파일");
  await run([entry("b", "노트.md", "앱")]);
  assert.deepEqual([read(join(WEEK, "노트.md")), read(join(WEEK, "노트 (내가 고침).md"))], ["앱", "내 파일"]);
  rmSync(join(base, "state.json"));
  await run([entry("b", "노트.md", "앱")], true, make());
  assert.equal(list().length, 2);
});

test("two files that trade names both end up right", async () => {
  const { run, read, list } = setup();
  await run([entry("a", "가.md", "A"), entry("b", "나.md", "B")]);
  await run([entry("a", "나.md", "A"), entry("b", "가.md", "B")]);
  assert.deepEqual([read(join(WEEK, "나.md")), read(join(WEEK, "가.md")), list().length], ["A", "B", 2]);
});

test("only real files inside the folder can be read through it", async () => {
  const { base, root, copy, run } = setup();
  await run([entry("a", "가.md", "A")]);
  writeFileSync(join(base, "secret.txt"), "x");
  symlinkSync(join(base, "secret.txt"), join(root, "link.txt"));
  assert.equal((await copy.locate(join(WEEK, "가.md")))?.relative, join(WEEK, "가.md"));
  assert.equal((await copy.locate(join(root, WEEK, "가.md")))?.relative, join(WEEK, "가.md"));
  for (const path of ["../secret.txt", join(base, "secret.txt"), "link.txt", "없음.md", "", WEEK]) assert.equal(await copy.locate(path), undefined, path);
  renameSync(root, `${root}-2`);
  assert.equal(await copy.locate("가.md"), undefined);
});
