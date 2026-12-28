import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import type { CollectionManifest } from "@learningxxx/contracts";
import { AssignmentDrafts } from "../src/assignment-drafts.ts";
import { CourseKnowledgeService } from "../src/course-knowledge.ts";
import { MadeArtifacts } from "../src/made-artifacts.ts";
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

const HOMEWORK = "44444444-4444-4444-8444-444444444444", FIRST = "55555555-5555-4555-8555-555555555551", SECOND = "55555555-5555-4555-8555-555555555552";
const sha = (text: string) => createHash("sha256").update(text).digest("hex");

test("every saved version of an old assignment draft can be read, and an edit from Drive becomes the newest one", async () => {
  const root = await mkdtemp(join(tmpdir(), "made-before-")); roots.push(root);
  let account: string | undefined = ACCOUNT; const shown: string[] = [];
  const drafts = new AssignmentDrafts({ root, accountKey: () => account, show: async (path, how) => { shown.push(`${how}:${path}`); } });
  const scope = { courseId: COURSE, assignmentId: HOMEWORK }, key = sha(`${ACCOUNT}\n${COURSE}\n${HOMEWORK}`);
  assert.deepEqual(drafts.list(scope), { drafts: [] });
  assert.equal(await drafts.importExternalDraft(COURSE, HOMEWORK, "<p>edit</p>"), false, "no old draft, nothing to update");
  // An app that was closed while it was making a draft left its phase behind.
  const record = { account: ACCOUNT, courseId: COURSE, assignmentId: HOMEWORK, sessionId: FIRST, past: [SECOND], phase: "generating", error: "", versions: [
    { id: FIRST, createdAt: "2026-11-01T00:00:00.000Z", hash: sha("<p>first</p>"), pdf: true }, { id: SECOND, createdAt: "2026-11-02T00:00:00.000Z", hash: sha("<p>second</p>"), pdf: false }] };
  await mkdir(join(root, key));
  await writeFile(join(root, `${key}.json`), JSON.stringify(record));
  await writeFile(join(root, key, `${FIRST}.html`), "<p>first</p>"); await writeFile(join(root, key, `${FIRST}.pdf`), "%PDF-"); await writeFile(join(root, key, `${SECOND}.html`), "<p>second</p>");
  assert.deepEqual(drafts.list(scope).drafts.map((d) => [d.id, d.pdf]), [[SECOND, false], [FIRST, true]]);
  assert.equal(await drafts.preview({ ...scope, revision: FIRST }), "<p>first</p>");
  await drafts.showPdf({ ...scope, revision: FIRST, how: "open" });
  assert.deepEqual(shown, [`open:${join(root, key, `${FIRST}.pdf`)}`]);
  await assert.rejects(drafts.showPdf({ ...scope, revision: SECOND, how: "open" }), /PDF/);

  assert.equal(await drafts.importExternalDraft(COURSE, HOMEWORK, "<p>second</p>"), false, "unchanged");
  assert.equal(await drafts.importExternalDraft(COURSE, HOMEWORK, "<p>from Drive</p>"), true);
  const now = drafts.list(scope).drafts;
  assert.equal(now.length, 3);
  assert.equal(await drafts.preview({ ...scope, revision: now[0]!.id }), "<p>from Drive</p>");
  assert.equal(drafts.driveFiles(COURSE)[0]?.html.sha256, sha("<p>from Drive</p>"));
  const kept = JSON.parse(await readFile(join(root, `${key}.json`), "utf8"));
  assert.deepEqual([kept.sessionId, kept.past], [FIRST, [SECOND]], "what an older app needs is still there");

  await writeFile(join(root, key, `${FIRST}.html`), "tampered");
  await assert.rejects(drafts.preview({ ...scope, revision: FIRST }), /변경/);
  await rm(join(root, key, `${FIRST}.html`)); await writeFile(join(root, "private"), "<p>first</p>"); await symlink(join(root, "private"), join(root, key, `${FIRST}.html`));
  await assert.rejects(drafts.preview({ ...scope, revision: FIRST }), /경계/);
  account = "acct_other"; assert.deepEqual(drafts.list(scope), { drafts: [] }); assert.deepEqual(drafts.driveFiles(COURSE), []);
});

test("finished videos and slides are listed and open; unfinished, changed or foreign ones do not", async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), "made-before-"))); roots.push(root);
  const directory = join(root, "outputs", sha(ACCOUNT), sha(COURSE), "job"); await mkdir(directory, { recursive: true }); await mkdir(join(root, "index"));
  await writeFile(join(directory, "explanation.mp4"), "video");
  const job = (id: string, more: object) => writeFile(join(root, "index", `${id}.json`), JSON.stringify({ id, scope: { courseId: COURSE, kind: "video", weekId: WEEK }, createdAt: AT, phase: "completed", error: "", account: ACCOUNT, directory,
    plan: { title: "1주차 설명", scenes: [] }, files: ["mp4"], paths: { mp4: { relative: "explanation.mp4", sha256: sha("video") } }, ...more }));
  await job(FIRST, {}); await job(SECOND, { phase: "needs_review", files: [], paths: {} }); await writeFile(join(root, "index", `${HOMEWORK}.json`), "{ broken");
  let account = ACCOUNT; const shown: string[] = [];
  const made = new MadeArtifacts({ root, accountKey: () => account, show: async (path) => { shown.push(path); } });
  assert.deepEqual(made.list(COURSE), [{ id: FIRST, scope: { courseId: COURSE, kind: "video", weekId: WEEK }, createdAt: AT, title: "1주차 설명", files: ["mp4"] }]);
  await made.show(COURSE, FIRST, "mp4", "open");
  assert.deepEqual(shown, [join(directory, "explanation.mp4")]);
  await assert.rejects(made.show(COURSE, FIRST, "pdf", "open"), /만든 파일이 아닙니다/);
  await writeFile(join(directory, "explanation.mp4"), "changed");
  await assert.rejects(made.show(COURSE, FIRST, "mp4", "open"), /변경/);
  account = "acct_other"; assert.deepEqual(made.list(COURSE), []);
  await assert.rejects(made.show(COURSE, FIRST, "mp4", "open"), /만든 파일이 아닙니다/);
});
