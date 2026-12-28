import assert from "node:assert/strict";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { CollectionManifest } from "@learningxxx/contracts";
import { CourseKnowledgeService } from "../src/course-knowledge.ts";
import { PdfTranslations } from "../src/pdf-translate.ts";
import { StudyNotes } from "../src/study-notes.ts";

// What earlier versions of the app made with Claude Code, read on the screens. The files are written by hand.
const ACCOUNT = "acct_abcdefgh", COURSE = "11111111-1111-4111-8111-111111111111", ASSET = "33333333-3333-4333-8333-333333333333";
const WEEK = "22222222-2222-4222-8222-222222222222", AT = "2026-11-04T00:00:00.000Z", SHA = "a".repeat(64);
const roots: string[] = [];
afterEach(async () => { for (const path of roots.splice(0)) await rm(path, { force: true, recursive: true }); });
async function folder(): Promise<{ root: string; dir: string }> {
  const root = await mkdtemp(join(tmpdir(), "made-before-")); roots.push(root);
  const dir = join(root, ACCOUNT, COURSE); await mkdir(dir, { recursive: true });
  return { root, dir };
}

test("a translated PDF is found without naming a language, and a missing or broken one is simply not there", async () => {
  const { root, dir } = await folder();
  let account: string | undefined = ACCOUNT, sha256: string | undefined = SHA;
  const copies = new PdfTranslations({ root, accountKey: () => account, sha256: async () => sha256 });
  const none = { languages: [], pages: [], skipped: [] };
  assert.deepEqual(await copies.get(COURSE, ASSET), none);
  await writeFile(join(dir, `${SHA}.en.json`), JSON.stringify({ pages: { 3: ["c"], 1: ["a"], 2: ["b"] }, skipped: { 2: "scanned" } }));
  assert.deepEqual(await copies.get(COURSE, ASSET), none, "the PDF itself is gone");
  await writeFile(join(dir, `${SHA}.en.pdf`), "english");
  await writeFile(join(dir, `${SHA}.ja.json`), "{ broken");
  const found = await copies.get(COURSE, ASSET);
  assert.deepEqual({ ...found, bytes: Buffer.from(found.bytes!).toString() }, { languages: ["en"], language: "en", pages: [1, 3], skipped: [{ page: 2, reason: "scanned" }], bytes: "english" });
  await writeFile(join(dir, `${SHA}.ja.json`), JSON.stringify({ pages: { 1: ["a"] } }));
  await writeFile(join(dir, `${SHA}.ja.pdf`), "japanese");
  assert.equal(Buffer.from((await copies.get(COURSE, ASSET, "ja")).bytes!).toString(), "japanese");
  sha256 = "b".repeat(64);
  assert.deepEqual(await copies.get(COURSE, ASSET), none, "the original changed: its old copy is not shown");
  sha256 = undefined;
  assert.deepEqual(await copies.get(COURSE, ASSET), none);
  account = undefined;
  await assert.rejects(copies.get(COURSE, ASSET), /no account/);
});

test("the course summary keeps its time and class meetings", async () => {
  const { root, dir } = await folder();
  const knowledge = new CourseKnowledgeService({ root, accountKey: () => ACCOUNT });
  assert.deepEqual(await knowledge.get(COURSE), { meetings: [] });
  const meetings = [{ day: "월", start: "10:30", end: "12:00", place: "101호" }];
  await writeFile(join(dir, "course.md"), "# 합성 과목");
  await writeFile(join(dir, "meta.json"), JSON.stringify({ generatedAt: AT, fingerprint: "old", meetings }));
  assert.deepEqual(await knowledge.get(COURSE), { markdown: "# 합성 과목", generatedAt: AT, meetings });
});

test("review, preview and exam notes are listed; a broken file does not hide the others", async () => {
  const { root, dir } = await folder();
  const study = new StudyNotes({ root, accountKey: () => ACCOUNT, manifest: async () => ({ weeks: [{ id: WEEK, label: "1주차", order: 0 }] }) as unknown as CollectionManifest });
  assert.deepEqual(await study.list(COURSE), []);
  assert.deepEqual(await study.exams(COURSE), []);
  await writeFile(join(dir, `${WEEK}.review.json`), JSON.stringify({ markdown: "# 복습", generatedAt: AT }));
  await writeFile(join(dir, `${WEEK}.preview.json`), "{ broken");
  await writeFile(join(dir, `exam-${"f".repeat(16)}.json`), JSON.stringify({ weekIds: [WEEK], markdown: "# 시험", generatedAt: AT }));
  assert.deepEqual(await study.list(COURSE), [{ weekId: WEEK, kind: "review", markdown: "# 복습", generatedAt: AT }]);
  assert.deepEqual(await study.exams(COURSE), [{ id: "f".repeat(16), weekIds: [WEEK], markdown: "# 시험", generatedAt: AT }]);
});
