import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CollectionManifest } from "@learningxxx/contracts";
import { FOLDER, GOOGLE_DOC } from "../src/drive/drive-api.ts";
import { FakeDrive } from "./fake-google-drive.ts";
import { projectCourse, termLabel, type CourseProjection, type EditBack, type LocalEntry } from "../src/drive/projection.ts";
import { SyncEngine, emptyState, type Inbound, type SyncState } from "../src/drive/sync-engine.ts";
import type { StoredAssignmentFile } from "../src/assignment-directory.ts";
import type { ExternalEntry } from "../src/external-materials.ts";


const C = "11111111-1111-4111-8111-000000000001";
const W1 = "22222222-2222-4222-8222-000000000001";
const W2 = "22222222-2222-4222-8222-000000000002";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const course = ["2026-2학기", "합성개론"];

function entry(key: string, week: string, name: string, text: string, edit: EditBack = { type: "copy" }, extra: Partial<LocalEntry> = {}): LocalEntry {
  const data = Buffer.from(text);
  return { key, courseId: C, weekId: week === "01 1주차" ? W1 : week === "02 2주차" ? W2 : undefined, category: edit.type === "memo" ? "memo" : edit.type === "external" ? "external" : "material", folder: [...course, week], name, title: name, fingerprint: sha(text), mimeType: "application/pdf", content: () => ({ kind: "bytes", data, mimeType: "application/pdf" }), edit, ...extra };
}
const view = (entries: LocalEntry[], certain = true) => ({ courses: [{ courseId: C, folder: course, weeks: new Map([["01 1주차", W1], ["02 2주차", W2]]), entries } satisfies CourseProjection], certain: new Set(certain ? [C] : []), keepRemote: new Set(["media" as const]) });

class FakeInbound implements Inbound {
  memos = new Map<string, string>();
  externals: (ExternalEntry & { text: string })[] = [];
  calls: string[] = [];
  async saveMemo(_c: string, weekId: string | undefined, text: string) { this.calls.push(`memo ${weekId} ${text}`); this.memos.set(weekId ?? "", text); }
  async clearMemo(_c: string, weekId: string | undefined) { const old = this.memos.get(weekId ?? "") ?? ""; this.memos.set(weekId ?? "", ""); this.calls.push(`clear ${weekId}`); return old; }
  #make(input: { weekId?: string | undefined; path: string; name: string; title?: string | undefined }): ExternalEntry & { text: string } {
    const text = readFileSync(input.path, "utf8");
    return { resourceId: randomUUID(), assetId: randomUUID(), ...(input.weekId ? { weekId: input.weekId } : {}), title: input.title ?? input.name, originalName: input.name, mediaType: "application/pdf", bytes: text.length, sha256: sha(text), storageKey: "x", addedAt: "2026-12-01T00:00:00Z", text };
  }
  async importExternal(input: { courseId: string; weekId?: string | undefined; path: string; name: string; title?: string | undefined }) { const e = this.#make(input); this.externals.push(e); this.calls.push(`import ${input.name} ${input.weekId ?? "-"} ${input.title ?? ""}`.trim()); return e; }
  async replaceExternal(_c: string, resourceId: string, path: string) { const i = this.externals.findIndex((e) => e.resourceId === resourceId); const text = readFileSync(path, "utf8"); this.externals[i] = { ...this.externals[i]!, text, sha256: sha(text) }; this.calls.push(`replace ${text}`); return this.externals[i]!; }
  async removeExternal(_c: string, resourceId: string) { const e = this.externals.find((x) => x.resourceId === resourceId); this.externals = this.externals.filter((x) => x.resourceId !== resourceId); this.calls.push(`remove ${e?.title}`); return e; }
  async reinstateExternal(_c: string, entry: ExternalEntry) { this.externals.push({ ...entry, text: "" }); this.calls.push(`reinstate ${entry.title}`); }
  supported(name: string) { return /\.(pdf|md|txt)$/i.test(name); }
  /** The student's own files, as the projection would show them. */
  entries(): LocalEntry[] { return this.externals.map((e) => entry(`external:${e.resourceId}`, e.weekId === W1 ? "01 1주차" : e.weekId === W2 ? "02 2주차" : "00 주차 없음", e.title.endsWith(".pdf") || e.title.endsWith(".md") ? e.title : `${e.title}${e.originalName.slice(e.originalName.lastIndexOf("."))}`, e.text, { type: "external", resourceId: e.resourceId })); }
}

function setup() {
  const drive = new FakeDrive(), inbound = new FakeInbound(), notices: string[] = [];
  const state: SyncState = emptyState("student@example.com", "tag1");
  const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(tmpdir(), "drive-")), now: () => new Date(drive.clock), notice: (t) => notices.push(t) });
  const run = (entries: LocalEntry[], certain = true) => engine.run(state, view(entries, certain), async () => undefined);
  return { drive, inbound, state, engine, notices, run };
}

test("first sync makes readable folders and uploads; a sync with no change does nothing", async () => {
  const { drive, state, run } = setup();
  const files = [entry("asset:1", "01 1주차", "OT.pdf", "ot"), entry("note:1", "01 1주차", "[녹음 전사] 1강.md", "전사")];
  await run(files);
  assert.equal(drive.byName("YOLO UNIV").length, 1);
  assert.equal(drive.folderOf(drive.byName("OT.pdf")[0]!.id), "01 1주차");
  assert.equal(drive.folderOf(drive.byName("01 1주차")[0]!.id), "합성개론");
  assert.equal(drive.folderOf(drive.byName("합성개론")[0]!.id), "2026-2학기");
  assert.equal(Object.keys(state.files).length, 2);
  drive.calls = [];
  await run(files);
  assert.deepEqual(drive.calls, []);
});

test("an app change updates the same Drive file; a rename or week move moves it, never a second copy", async () => {
  const { drive, run } = setup();
  await run([entry("note:1", "01 1주차", "정리.md", "v1")]);
  const id = drive.byName("정리.md")[0]!.id;
  await run([entry("note:1", "02 2주차", "정리본.md", "v2")]);
  assert.equal(drive.byName("정리본.md").length, 1);
  assert.equal(drive.byName("정리본.md")[0]!.id, id);
  assert.equal(drive.folderOf(id), "02 2주차");
  assert.equal(drive.files.get(id)!.data.toString(), "v2");
});

test("a file gone from the app goes to Drive's trash — only for a course read in full, never for originals", async () => {
  const { drive, run } = setup();
  const media = { ...entry("media:1", "01 1주차", "[녹음] 1강.m4a", "audio"), category: "media" as const };
  await run([entry("asset:1", "01 1주차", "OT.pdf", "ot"), media]);
  await run([], false);
  assert.equal(drive.byName("OT.pdf").length, 1, "a course whose sources failed keeps its Drive files");
  await run([]);
  assert.equal(drive.byName("OT.pdf").length, 0);
  assert.equal(drive.byName("[녹음] 1강.m4a").length, 1, "originals stay in Drive after the app tidies them");
});

test("a memo edited in Drive is saved into the app, and is not uploaded back", async () => {
  const { drive, inbound, run } = setup();
  await run([entry("memo:w1", "01 1주차", "내 메모.md", "first", { type: "memo", weekId: W1 })]);
  drive.userEdit(drive.byName("내 메모.md")[0]!.id, "phone edit");
  await run([entry("memo:w1", "01 1주차", "내 메모.md", "first", { type: "memo", weekId: W1 })]);
  assert.deepEqual(inbound.calls, [`memo ${W1} phone edit`]);
  drive.calls = [];
  await run([entry("memo:w1", "01 1주차", "내 메모.md", "phone edit", { type: "memo", weekId: W1 })]);
  assert.deepEqual(drive.calls, []);
});

test("an LMS file edited in Drive comes in as the student's own copy; the original is kept in the app but no longer uploaded", async () => {
  const { drive, inbound, state, run, notices } = setup();
  const lms = entry("asset:1", "01 1주차", "OT.pdf", "ot");
  await run([lms]);
  const id = drive.byName("OT.pdf")[0]!.id;
  drive.userEdit(id, "annotated");
  await run([lms]);
  assert.deepEqual(inbound.calls, [`import OT.pdf ${W1} OT (Drive에서 고침)`]);
  assert.ok(state.tombstones.includes("asset:1"));
  assert.equal(drive.byName("OT.pdf").length, 1, "the original is not uploaded a second time");
  assert.match(notices.join("\n"), /직접 추가한 자료/);
  await run([lms, ...inbound.entries()]);
  assert.equal(drive.byName("OT.pdf").length, 0);
  assert.equal(drive.byName("OT (Drive에서 고침).pdf")[0]!.id, id, "the Drive file is renamed, not duplicated");
  assert.equal(state.removed[0]?.reason, "replaced");
});

test("a file put into a week folder in Drive becomes the student's own file in that week; other kinds stay in Drive", async () => {
  const { drive, inbound, state, run } = setup();
  await run([entry("asset:1", "02 2주차", "OT.pdf", "ot")]);
  const week = drive.byName("02 2주차")[0]!.id;
  drive.userCreate("요약.pdf", week, "ai summary");
  drive.userCreate("video.mov", week, "x", "video/quicktime");
  const doc = drive.userCreate("AI 노트", week, "# 노트", GOOGLE_DOC);
  await run([entry("asset:1", "02 2주차", "OT.pdf", "ot")]);
  assert.deepEqual(inbound.calls.sort(), [`import AI 노트.md ${W2}`, `import 요약.pdf ${W2}`].sort());
  assert.equal(Object.keys(state.ignored).length, 1);
  drive.calls = [];
  await run([entry("asset:1", "02 2주차", "OT.pdf", "ot"), ...inbound.entries()]);
  assert.ok(!drive.calls.some((c) => c.startsWith("create")), "imported files are not uploaded again");
  assert.equal(drive.files.get(doc)!.name, "AI 노트", "a Google Doc keeps its name");
});

test("deleting a memo or own file in Drive takes it off the app, restorable; deleting an LMS file stops its upload", async () => {
  const { drive, inbound, state, engine, run } = setup();
  inbound.memos.set(W1, "keep me");
  await run([entry("memo:w1", "01 1주차", "내 메모.md", "keep me", { type: "memo", weekId: W1 }), entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  drive.userTrash(drive.byName("내 메모.md")[0]!.id);
  drive.userTrash(drive.byName("OT.pdf")[0]!.id);
  await run([entry("memo:w1", "01 1주차", "내 메모.md", "keep me", { type: "memo", weekId: W1 }), entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  assert.ok(inbound.calls.includes(`clear ${W1}`));
  assert.ok(state.tombstones.includes("asset:1"));
  assert.equal(drive.byName("OT.pdf").length + drive.byName("내 메모.md").length, 0, "the same sync does not put them back");
  await run([entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  assert.equal(drive.byName("OT.pdf").length, 0, "not uploaded again");
  assert.ok(await engine.restore(state, "memo:w1"));
  assert.equal(inbound.memos.get(W1), "keep me");
  assert.ok(await engine.restore(state, "asset:1"));
  await run([entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  assert.equal(drive.byName("OT.pdf").length, 1);
});

test("changed on both sides: the later edit wins", async () => {
  const { drive, inbound, run } = setup();
  const memo = (text: string, modifiedAt: string) => entry("memo:w1", "01 1주차", "내 메모.md", text, { type: "memo", weekId: W1 }, { modifiedAt });
  await run([memo("v1", "2026-11-01T00:00:00Z")]);
  const id = drive.byName("내 메모.md")[0]!.id;
  drive.userEdit(id, "drive later");
  await run([memo("app earlier", "2026-11-02T00:00:00Z")]);
  assert.deepEqual(inbound.calls.filter((c) => c.startsWith("memo")), [`memo ${W1} drive later`]);
  drive.userEdit(id, "drive earlier");
  await run([memo("app later", "2030-01-01T00:00:00Z")]);
  assert.equal(drive.files.get(id)!.data.toString(), "app later");
});

test("after a reinstall the same Drive folder and files are found again, not uploaded twice", async () => {
  const { drive, state, run } = setup();
  const files = [entry("asset:1", "01 1주차", "OT.pdf", "ot")];
  await run(files);
  const fresh = emptyState(state.email, state.tag);
  const engine = new SyncEngine({ drive, inbound: new FakeInbound(), tmpDir: mkdtempSync(join(tmpdir(), "drive-")) });
  drive.calls = [];
  await engine.run(fresh, view(files), async () => undefined);
  assert.ok(!drive.calls.some((c) => c.startsWith("create") || c.startsWith("folder")), drive.calls.join());
  assert.equal(drive.byName("OT.pdf").length, 1);
});

test("deleting the whole YOLO UNIV folder starts a new one and keeps the app's data", async () => {
  const { drive, inbound, run, notices } = setup();
  inbound.memos.set(W1, "memo");
  const files = [entry("memo:w1", "01 1주차", "내 메모.md", "memo", { type: "memo", weekId: W1 })];
  await run(files);
  drive.userTrash(drive.byName("YOLO UNIV")[0]!.id);
  await run(files);
  assert.equal(inbound.memos.get(W1), "memo");
  assert.equal(drive.byName("YOLO UNIV").length, 1);
  // Real Drive trashes the children with the folder; the fake keeps them, so count only the live tree.
  const live = (id: string): boolean => { const f = drive.files.get(id)!; return !f.trashed && (id === "root" || f.parents.some(live)); };
  assert.equal(drive.byName("내 메모.md").filter((f) => live(f.id)).length, 1);
  assert.match(notices.join(), /새 폴더/);
});

test("projection: term/course/week folders, notes as Markdown, the student's files editable", () => {
  const T = "2026-10-02T00:00:00Z";
  const body = "pdf";
  const manifest = CollectionManifest.parse({
    schemaVersion: 1, course: { id: C, accountKey: "acct_synthetic01", termId: "122", sourceCourseId: "1", title: "합성개론 02분반" },
    weeks: [{ id: W1, courseId: C, sourceWeekId: "1", label: "1주차", order: 1 }], revision: 1, syncRunId: "44444444-4444-4444-8444-000000000001", generatedAt: T, tombstones: [],
    items: [{ resource: { id: "33333333-3333-4333-8333-000000000001", courseId: C, weekId: W1, kind: "file", source: "lms", sourceId: "s1", title: "OT", revision: 1, updatedAt: T }, assets: [{ id: "55555555-5555-4555-8555-000000000001", resourceId: "33333333-3333-4333-8333-000000000001", mediaType: "application/pdf", bytes: 3, sha256: sha(body), storageKey: `objects/${sha(body)}`, originalName: "ot.pdf" }] }],
  });
  assert.equal(termLabel(manifest), "2026-2학기");
  const p = projectCourse({ manifest, externals: [], notes: [{ weekId: W1, kind: "memo", key: "memo:w1", title: "내 메모", text: "m" }, { weekId: W1, kind: "transcript", key: "transcript:a", title: "1강", text: "t" }], knowledge: "# 과목", syllabus: { text: "# 계획서\n", stable: "# 계획서" }, learning: { text: "# 현황\n---\n시각\n", stable: "# 현황" }, termLabel: "2026-2학기", storagePath: (k) => `/lib/${k}` });
  assert.deepEqual(p.folder, ["2026-2학기", "합성개론 (02분반)"]);
  assert.deepEqual(p.entries.map((e) => `${e.folder.slice(2).join("/")}|${e.name}|${e.edit.type}`), ["01 1주차|OT.pdf|copy", "01 1주차|내 메모.md|memo", "01 1주차|[녹음 전사] 1강.md|copy", "|강의 계획서.md|copy", "|학습 현황.md|copy", "|과목 정리.md|copy"]);
  assert.equal(p.entries.find((e) => e.key === `learning:${C}`)!.fingerprint, sha("# 현황"));
  const said = projectCourse({ manifest, externals: [], notes: [{ weekId: W1, kind: "mentions", key: "mentions:w1", title: "강의에서 언급된 과제·시험", text: "- 중간고사" }], termLabel: "2026-2학기", storagePath: (k) => `/lib/${k}` });
  assert.equal(said.entries[1]!.name, "강의에서 언급된 과제·시험.md");
  // Every key is unique across courses: a second course gets its own course-level files.
  const other = projectCourse({ manifest: { ...manifest, course: { ...manifest.course, id: "77777777-7777-4777-8777-000000000001" } }, externals: [], notes: [], knowledge: "# 다른 과목", syllabus: { text: "x", stable: "x" }, termLabel: "2026-2학기", storagePath: (k) => `/lib/${k}` });
  const keys = new Set(p.entries.map((e) => e.key));
  assert.deepEqual(other.entries.filter((e) => e.category === "course" && keys.has(e.key)), []);
  assert.equal(p.weeks.get("01 1주차"), W1);
});

test("renaming a week folder in Drive is not a deletion: its files go back where the app keeps them", async () => {
  const { drive, inbound, state, run } = setup();
  const files = [entry("asset:1", "01 1주차", "OT.pdf", "ot"), entry("memo:w1", "01 1주차", "내 메모.md", "m", { type: "memo", weekId: W1 })];
  await run(files);
  drive.userMove(drive.byName("01 1주차")[0]!.id, { name: "week one" });
  await run(files);
  assert.deepEqual(inbound.calls, []);
  assert.deepEqual(state.tombstones, []);
  assert.equal(drive.folderOf(drive.byName("OT.pdf")[0]!.id), "01 1주차");
  assert.equal(drive.byName("OT.pdf").length, 1);
});

test("a file moved out of YOLO UNIV stays where the student put it; the app's copy is uploaded again, nothing in the app changes", async () => {
  const { drive, inbound, run } = setup();
  const files = [entry("memo:w1", "01 1주차", "내 메모.md", "m", { type: "memo", weekId: W1 })];
  await run(files);
  const id = drive.byName("내 메모.md")[0]!.id;
  drive.userMove(id, { parent: "root" });
  await run(files);
  assert.deepEqual(inbound.calls, []);
  assert.equal(drive.byName("내 메모.md").length, 2);
  assert.equal(drive.folderOf(id), "내 드라이브");
});

test("notices pick the Korean particle from the name's last sound", async () => {
  const { josa } = await import("../src/drive/sync-engine.ts");
  assert.equal(josa("테스트", "을", "를"), "를");
  assert.equal(josa("1주차 실습 안내.pdf", "을", "를"), "를");
  assert.equal(josa("0001_푸드트랜드_202601.pdf", "을", "를"), "을");
  assert.equal(josa("내 메모.md", "이", "가"), "가");
});

test("assignment directory projects 참고·자료 / AI 초안 / 제출물 / 이전 제출 and syncs two-way with submission protection", async () => {
  const T = "2026-12-01T00:00:00Z";
  const A1 = "66666666-6666-4666-8666-000000000001";
  const F_REF = "77777777-7777-4777-8777-000000000001";
  const F_DRAFT = "77777777-7777-4777-8777-000000000002";
  const F_SUB = "77777777-7777-4777-8777-000000000003";
  const F_OLD = "77777777-7777-4777-8777-000000000004";
  const manifest = CollectionManifest.parse({
    schemaVersion: 1, course: { id: C, accountKey: "acct_synthetic01", termId: "122", sourceCourseId: "1", title: "합성개론" },
    weeks: [{ id: W1, courseId: C, sourceWeekId: "1", label: "1주차", order: 1 }], revision: 1, syncRunId: "44444444-4444-4444-8444-000000000001", generatedAt: T, tombstones: [],
    items: [],
  });
  const stored: Array<StoredAssignmentFile & { text: string; folderTitle: string }> = [
    { id: F_REF, folderId: A1, folderTitle: "ERD 과제", role: "reference", name: "자료.md", title: "자료.md", mediaType: "text/markdown", bytes: 4, sha256: sha("ref1"), storageKey: "k1", origin: "student", createdAt: T, updatedAt: T, text: "ref1" },
    { id: F_DRAFT, folderId: A1, folderTitle: "ERD 과제", role: "draft", name: "과제 초안.html", title: "과제 초안 (HTML)", mediaType: "text/html", bytes: 6, sha256: sha("draft1"), storageKey: "k2", origin: "ai_draft", sourceKey: `draft:${A1}:html`, createdAt: T, updatedAt: T, text: "draft1" },
    { id: F_SUB, folderId: A1, folderTitle: "ERD 과제", role: "submission", name: "최종제출.pdf", title: "최종제출.pdf", mediaType: "application/pdf", bytes: 4, sha256: sha("sub2"), storageKey: "k3", origin: "lms_submission", attempt: 2, archived: false, createdAt: T, updatedAt: T, text: "sub2" },
    { id: F_OLD, folderId: A1, folderTitle: "ERD 과제", role: "submission", name: "1차제출.pdf", title: "1차제출.pdf", mediaType: "application/pdf", bytes: 4, sha256: sha("sub1"), storageKey: "k4", origin: "lms_submission", attempt: 1, archived: true, createdAt: T, updatedAt: T, text: "sub1" },
  ];

  // Projection maps each role to its dedicated subfolder and preserves stable draft key.
  const proj = projectCourse({
    manifest, externals: [], notes: [], termLabel: "2026-2학기", storagePath: (k) => `/lib/${k}`,
    assignmentFiles: stored.map((f) => ({ file: f, folderTitle: f.folderTitle })),
  });
  assert.deepEqual(
    proj.entries.map((e) => `${e.folder.slice(2).join("/")}|${e.name}|${e.key}|${e.edit.type}`),
    [
      `과제/ERD 과제/참고·자료|자료.md|assignment:${F_REF}|assignment_ref`,
      `과제/ERD 과제/AI 초안|과제 초안.html|draft:${A1}:html|assignment_draft`,
      `과제/ERD 과제/제출물|최종제출.pdf|assignment:${F_SUB}|assignment_submission`,
      `과제/ERD 과제/제출물/이전 제출|1차제출.pdf|assignment:${F_OLD}|assignment_submission`,
    ],
  );

  // Two-way sync with Drive: reference edits in place, draft edits in place, submission edit creates protected reference copy, new Drive file in 과제/<custom> imports!
  const drive = new FakeDrive();
  const state: SyncState = emptyState("student@example.com", "tag-assign");
  const notices: string[] = [];
  const draftUpdates: string[] = [];
  let vault = stored.map((x) => ({ ...x }));
  const inbound: Inbound = {
    async saveMemo() {},
    async clearMemo() { return ""; },
    async replaceExternal() { throw new Error("unused"); },
    async importExternal() { throw new Error("unused"); },
    async removeExternal() { return undefined; },
    async reinstateExternal() {},
    supported: (name) => /\.(pdf|md|txt)$/i.test(name),
    supportedAssignment: (name) => /\.(pdf|md|txt|html|py|sql)$/i.test(name),
    async importAssignmentFile(input) {
      const text = readFileSync(input.path, "utf8");
      const entry: StoredAssignmentFile & { text: string; folderTitle: string } = {
        id: randomUUID(), folderId: A1, folderTitle: input.folderTitle, role: input.role,
        name: input.name, title: input.title ?? input.name, mediaType: "text/plain", bytes: text.length,
        sha256: sha(text), storageKey: "k-new", origin: input.origin ?? "drive_import", createdAt: T, updatedAt: T, text,
      };
      vault.push(entry);
      return entry;
    },
    async replaceAssignmentFile(_c, fileId, path, meta) {
      const text = readFileSync(path, "utf8");
      if (meta?.htmlDraft) draftUpdates.push(text);
      const i = vault.findIndex((x) => x.id === fileId);
      vault[i] = { ...vault[i]!, text, sha256: sha(text), bytes: text.length };
      return vault[i]!;
    },
    async copyProtectedAssignmentEdit(_c, fileId, path, title) {
      const orig = vault.find((x) => x.id === fileId)!;
      const text = readFileSync(path, "utf8");
      const copy: StoredAssignmentFile & { text: string; folderTitle: string } = {
        id: randomUUID(), folderId: orig.folderId, folderTitle: orig.folderTitle, role: "reference",
        name: `${title}.pdf`, title, mediaType: orig.mediaType, bytes: text.length,
        sha256: sha(text), storageKey: "k-copy", origin: "drive_edit", createdAt: T, updatedAt: T, text,
      };
      vault.push(copy);
      return copy;
    },
    async removeAssignmentFile(_c, fileId) {
      const found = vault.find((x) => x.id === fileId);
      vault = vault.filter((x) => x.id !== fileId);
      return found;
    },
    async reinstateAssignmentFile(_c, entry) {
      vault.push({ ...entry, text: "ref-restored", folderTitle: "ERD 과제" });
    },
  };
  const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(tmpdir(), "drive-assign-")), now: () => new Date(drive.clock), notice: (m) => notices.push(m) });
  const buildView = () => {
    const p = projectCourse({
      manifest, externals: [], notes: [], termLabel: "2026-2학기", storagePath: () => "",
      assignmentFiles: vault.map((f) => ({ file: f, folderTitle: f.folderTitle })),
    });
    // Replace file content readers with in-memory bytes for FakeDrive.
    for (const e of p.entries) {
      const match = vault.find((f) => e.key === `assignment:${f.id}` || e.key === f.sourceKey)!;
      const data = Buffer.from(match.text, "utf8");
      e.content = () => ({ kind: "bytes", data, mimeType: e.mimeType });
    }
    return { courses: [p], certain: new Set([C]), keepRemote: new Set(["media" as const]) };
  };

  await engine.run(state, buildView(), async () => undefined);
  assert.equal(drive.folderOf(drive.byName("자료.md")[0]!.id), "참고·자료");
  assert.equal(drive.folderOf(drive.byName("과제 초안.html")[0]!.id), "AI 초안");
  assert.equal(drive.folderOf(drive.byName("최종제출.pdf")[0]!.id), "제출물");
  assert.equal(drive.folderOf(drive.byName("1차제출.pdf")[0]!.id), "이전 제출");

  // 1. Edit reference in Drive → updates in place.
  drive.userEdit(drive.byName("자료.md")[0]!.id, "ref2");
  // 2. Edit AI draft in Drive → updates in place and notifies htmlDraft hook.
  drive.userEdit(drive.byName("과제 초안.html")[0]!.id, "draft2");
  // 3. Edit submission in Drive → protects original in 제출물/ and creates reference copy!
  drive.userEdit(drive.byName("최종제출.pdf")[0]!.id, "sub2-edited");
  // 4. Add a new Python script inside `과제/팀 프로젝트/참고·자료/` in Drive → imports into custom folder!
  const assignRoot = drive.byName("과제")[0]!.id;
  const teamDir = (await drive.createFolder("팀 프로젝트", assignRoot)).id;
  const teamRefDir = (await drive.createFolder("참고·자료", teamDir)).id;
  drive.userCreate("analyze.py", teamRefDir, "print('ok')", "text/x-python");

  await engine.run(state, buildView(), async () => undefined);
  assert.equal(vault.find((f) => f.id === F_REF)?.text, "ref2");
  assert.equal(vault.find((f) => f.id === F_DRAFT)?.text, "draft2");
  assert.deepEqual(draftUpdates, ["draft2"]);
  // Original submission is untouched!
  assert.equal(vault.find((f) => f.id === F_SUB)?.text, "sub2");
  // Protected copy landed in 참고·자료!
  assert.ok(vault.some((f) => f.role === "reference" && f.origin === "drive_edit" && f.text === "sub2-edited"));
  // New .py file landed in custom folder "팀 프로젝트" under 참고·자료!
  assert.ok(vault.some((f) => f.folderTitle === "팀 프로젝트" && f.name === "analyze.py" && f.role === "reference"));

  // Next sync places the protected copy into 참고·자료 and re-uploads untouched original submission to 제출물!
  await engine.run(state, buildView(), async () => undefined);
  assert.equal(drive.folderOf(drive.byName("최종제출.pdf")[0]!.id), "제출물");
  assert.equal(drive.files.get(drive.byName("최종제출.pdf")[0]!.id)!.data.toString("utf8"), "sub2");

  // 5. Deleting submission in Drive preserves app submission original; deleting reference removes & restores cleanly.
  drive.userTrash(drive.byName("최종제출.pdf")[0]!.id);
  drive.userTrash(drive.byName("자료.md")[0]!.id);
  await engine.run(state, buildView(), async () => undefined);
  assert.ok(vault.some((f) => f.id === F_SUB), "LMS submission original must stay in app after Drive delete");
  assert.ok(!vault.some((f) => f.id === F_REF), "Reference file removed from app after Drive delete");
  assert.equal(await engine.restore(state, `assignment:${F_REF}`), true);
  assert.ok(vault.some((f) => f.id === F_REF), "Reference file restored via settings");
});

test("an assignment file moved in Drive to another assignment folder of the same course is filed there in the app, not moved back", async () => {
  const T = "2026-12-01T00:00:00Z";
  const ERD = "66666666-6666-4666-8666-000000000011";
  const ETC = "66666666-6666-4666-8666-000000000012";
  const F_A = "77777777-7777-4777-8777-000000000011";
  const F_B = "77777777-7777-4777-8777-000000000012";
  const F_C = "77777777-7777-4777-8777-000000000013";
  const F_D = "77777777-7777-4777-8777-000000000014";
  const F_SUB = "77777777-7777-4777-8777-000000000015";
  const manifest = CollectionManifest.parse({
    schemaVersion: 1, course: { id: C, accountKey: "acct_synthetic01", termId: "122", sourceCourseId: "1", title: "합성개론" },
    weeks: [{ id: W1, courseId: C, sourceWeekId: "1", label: "1주차", order: 1 }], revision: 1, syncRunId: "44444444-4444-4444-8444-000000000001", generatedAt: T, tombstones: [],
    items: [],
  });
  const file = (id: string, folderId: string, folderTitle: string, role: StoredAssignmentFile["role"], name: string, text: string) =>
    ({ id, folderId, folderTitle, role, name, title: name, mediaType: "application/pdf", bytes: text.length, sha256: sha(text), storageKey: id, origin: role === "submission" ? "lms_submission" : "student", createdAt: T, updatedAt: T, text }) as StoredAssignmentFile & { text: string; folderTitle: string };
  const vault = [
    file(F_A, ETC, "기타 과제", "reference", "팀플 자료.pdf", "a"),
    file(F_B, ETC, "기타 과제", "reference", "조사.pdf", "b"),
    file(F_C, ETC, "기타 과제", "reference", "메모.pdf", "c"),
    file(F_D, ETC, "기타 과제", "reference", "사진.pdf", "d"),
    file(F_SUB, ERD, "ERD 과제", "submission", "최종제출.pdf", "sub"),
    file("77777777-7777-4777-8777-000000000016", ERD, "ERD 과제", "reference", "ERD 안내.pdf", "erd"),
  ];
  const moves: string[] = [];
  const inbound: Inbound = {
    async saveMemo() {}, async clearMemo() { return ""; },
    async replaceExternal() { throw new Error("unused"); }, async importExternal() { throw new Error("unused"); },
    async removeExternal() { return undefined; }, async reinstateExternal() {},
    supported: (name) => /\.(pdf|md|txt)$/i.test(name),
    async importAssignmentFile() { throw new Error("unused"); },
    async moveAssignmentFile(_c, fileId, folderTitle, role) {
      moves.push(`${fileId} ${folderTitle} ${role}`);
      const f = vault.find((x) => x.id === fileId)!;
      Object.assign(f, { folderTitle, folderId: folderTitle === "ERD 과제" ? ERD : randomUUID(), role, updatedAt: T });
    },
  };
  const drive = new FakeDrive();
  const state: SyncState = emptyState("student@example.com", "tag-move");
  const notices: string[] = [];
  const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(tmpdir(), "drive-move-")), now: () => new Date(drive.clock), notice: (m) => notices.push(m) });
  const buildView = () => {
    const p = projectCourse({ manifest, externals: [], notes: [], termLabel: "2026-2학기", storagePath: () => "", assignmentFiles: vault.map((f) => ({ file: f, folderTitle: f.folderTitle })) });
    for (const e of p.entries) { const data = Buffer.from(vault.find((f) => e.key === `assignment:${f.id}`)!.text); e.content = () => ({ kind: "bytes", data, mimeType: e.mimeType }); }
    return { courses: [p], certain: new Set([C]), keepRemote: new Set(["media" as const]) };
  };
  const run = () => engine.run(state, buildView(), async () => undefined);
  await run();
  const id = (name: string) => drive.byName(name)[0]!.id;
  const erdDir = drive.files.get(id("ERD 과제"))!.id;
  const erdRef = drive.files.get(id("ERD 안내.pdf"))!.parents[0]!;
  const erdSub = drive.files.get(id("최종제출.pdf"))!.parents[0]!;
  const assignRoot = id("과제");

  // Into another assignment's 참고·자료: the app follows. Into a brand-new folder 과제/중간 발표/AI 초안: a custom folder, role draft.
  drive.userMove(id("팀플 자료.pdf"), { parent: erdRef });
  const talk = (await drive.createFolder("중간 발표", assignRoot)).id;
  const talkDraft = (await drive.createFolder("AI 초안", talk)).id;
  drive.userMove(id("조사.pdf"), { parent: talkDraft });
  // Into 제출물, or out of 과제 into the course folder: moved back.
  drive.userMove(id("메모.pdf"), { parent: erdSub });
  drive.userMove(id("사진.pdf"), { parent: drive.byName("합성개론")[0]!.id });
  // A submission moved to 참고·자료: moved back, the app keeps it as a submission.
  drive.userMove(id("최종제출.pdf"), { parent: erdRef });
  drive.calls = [];
  await run();
  assert.deepEqual(moves.sort(), [`${F_A} ERD 과제 reference`, `${F_B} 중간 발표 draft`].sort());
  assert.equal(drive.folderOf(id("팀플 자료.pdf")), "참고·자료");
  assert.equal(drive.files.get(id("팀플 자료.pdf"))!.parents[0], erdRef);
  assert.equal(drive.files.get(id("조사.pdf"))!.parents[0], talkDraft);
  assert.equal(drive.files.get(id("메모.pdf"))!.parents[0], drive.files.get(id("사진.pdf"))!.parents[0], "both went back to 기타 과제/참고·자료");
  assert.equal(drive.files.get(id("최종제출.pdf"))!.parents[0], erdSub);
  assert.equal(vault.find((f) => f.id === F_SUB)!.role, "submission");
  assert.ok(!drive.calls.some((c) => c.startsWith("update 팀플 자료.pdf") || c.startsWith("update 조사.pdf")), "the moved files are not moved back");
  assert.ok(notices.some((n) => n.includes("'팀플 자료.pdf'를 앱에서도 합성개론 › ERD 과제 (참고·자료)로 옮겼습니다")));
  assert.ok(notices.some((n) => n.includes("'메모.pdf'는 그 자리로 옮길 수 없어")));
  assert.ok(erdDir);

  // The next sync finds the app and Drive in the same place: nothing moves.
  drive.calls = [];
  await run();
  assert.deepEqual(drive.calls.filter((c) => c.includes(" move")), []);

  // Changed in the app since the last sync: the app's place wins over a move in Drive.
  Object.assign(vault.find((f) => f.id === F_A)!, { text: "a2", sha256: sha("a2") });
  const etcRef = drive.files.get(id("메모.pdf"))!.parents[0]!;
  drive.userMove(id("팀플 자료.pdf"), { parent: etcRef });
  moves.length = 0;
  await run();
  assert.deepEqual(moves, []);
  assert.equal(drive.files.get(id("팀플 자료.pdf"))!.parents[0], erdRef);
});

test("an assignment file moved in Drive to another course's assignment folder goes to that course in the app, and stays there", async () => {
  const T = "2026-12-01T00:00:00Z";
  const C2 = "11111111-1111-4111-8111-000000000002";
  const FINAL = "66666666-6666-4666-8666-000000000021";
  const SHOOT = "66666666-6666-4666-8666-000000000022";
  const F_A = "77777777-7777-4777-8777-000000000021";
  const F_B = "77777777-7777-4777-8777-000000000022";
  const F_SUB = "77777777-7777-4777-8777-000000000023";
  const F_THERE = "77777777-7777-4777-8777-000000000024";
  const manifestOf = (id: string, title: string, src: string) => CollectionManifest.parse({
    schemaVersion: 1, course: { id, accountKey: "acct_synthetic01", termId: "122", sourceCourseId: src, title },
    weeks: [], revision: 1, syncRunId: "44444444-4444-4444-8444-000000000001", generatedAt: T, tombstones: [], items: [],
  });
  const manifests = [manifestOf(C, "외식메뉴", "1"), manifestOf(C2, "웨스턴", "2")];
  const file = (id: string, courseId: string, folderId: string, folderTitle: string, role: StoredAssignmentFile["role"], name: string, text: string) =>
    ({ id, courseId, folderId, folderTitle, role, name, title: name, mediaType: "application/pdf", bytes: text.length, sha256: sha(text), storageKey: id, origin: role === "submission" ? "lms_submission" : "student", createdAt: T, updatedAt: T, text }) as StoredAssignmentFile & { text: string; folderTitle: string; courseId: string };
  const vault = [
    file(F_A, C, FINAL, "기말고사자료", "reference", "촬영 일정.pdf", "a"),
    file(F_B, C, FINAL, "기말고사자료", "reference", "시안.pdf", "b"),
    file(F_SUB, C, FINAL, "기말고사자료", "submission", "최종제출.pdf", "sub"),
    file(F_THERE, C2, SHOOT, "기말 촬영", "reference", "촬영 안내.pdf", "there"),
  ];
  const moves: string[] = [];
  const inbound: Inbound = {
    async saveMemo() {}, async clearMemo() { return ""; },
    async replaceExternal() { throw new Error("unused"); }, async importExternal() { throw new Error("unused"); },
    async removeExternal() { return undefined; }, async reinstateExternal() {},
    supported: (name) => /\.(pdf|md|txt)$/i.test(name),
    async importAssignmentFile() { throw new Error("unused"); },
    async moveAssignmentFile(courseId, fileId, folderTitle, role, toCourseId) {
      moves.push(`${courseId} ${fileId} ${folderTitle} ${role} ${toCourseId ?? "-"}`);
      const f = vault.find((x) => x.id === fileId)!;
      Object.assign(f, { courseId: toCourseId ?? courseId, folderTitle, folderId: folderTitle === "기말 촬영" ? SHOOT : randomUUID(), role, updatedAt: T });
    },
  };
  const drive = new FakeDrive();
  const state: SyncState = emptyState("student@example.com", "tag-cross");
  const notices: string[] = [];
  const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(tmpdir(), "drive-cross-")), now: () => new Date(drive.clock), notice: (m) => notices.push(m) });
  const buildView = () => {
    const courses = manifests.map((manifest) => {
      const mine = vault.filter((f) => f.courseId === manifest.course.id);
      const p = projectCourse({ manifest, externals: [], notes: [], termLabel: "2026-2학기", storagePath: () => "", assignmentFiles: mine.map((f) => ({ file: f, folderTitle: f.folderTitle })) });
      for (const e of p.entries) { const data = Buffer.from(vault.find((f) => e.key === `assignment:${f.id}`)!.text); e.content = () => ({ kind: "bytes", data, mimeType: e.mimeType }); }
      return p;
    });
    return { courses, certain: new Set([C, C2]), keepRemote: new Set(["media" as const]) };
  };
  const run = () => engine.run(state, buildView(), async () => undefined);
  await run();
  const id = (name: string) => drive.byName(name)[0]!.id;
  const shootRef = drive.files.get(id("촬영 안내.pdf"))!.parents[0]!;
  const westernAssign = drive.files.get(drive.files.get(shootRef)!.parents[0]!)!.parents[0]!;
  const finalSub = drive.files.get(id("최종제출.pdf"))!.parents[0]!;

  // Into the other course's existing assignment (참고·자료), and into a new folder there with no role subfolder.
  drive.userMove(id("촬영 일정.pdf"), { parent: shootRef });
  const fresh = (await drive.createFolder("새 과제", westernAssign)).id;
  drive.userMove(id("시안.pdf"), { parent: fresh });
  // A submission never leaves its course.
  drive.userMove(id("최종제출.pdf"), { parent: shootRef });
  drive.calls = [];
  await run();
  assert.deepEqual(moves.sort(), [`${C} ${F_A} 기말 촬영 reference ${C2}`, `${C} ${F_B} 새 과제 reference ${C2}`].sort());
  assert.equal(drive.files.get(id("촬영 일정.pdf"))!.parents[0], shootRef);
  assert.equal(drive.files.get(id("시안.pdf"))!.parents[0], fresh);
  assert.equal(drive.files.get(id("최종제출.pdf"))!.parents[0], finalSub, "the submission went back");
  assert.equal(state.files[`assignment:${F_A}`]!.courseId, C2);
  assert.ok(notices.some((n) => n.includes("'촬영 일정.pdf'을 앱에서도 웨스턴 › 기말 촬영 (참고·자료)로 옮겼습니다")), JSON.stringify(notices));
  assert.ok(notices.some((n) => n.includes("'최종제출.pdf'은 그 자리로 옮길 수 없어")));

  // The next sync tidies the file put straight into 새 과제 into its 참고·자료, in the new course; then nothing moves.
  drive.calls = [];
  moves.length = 0;
  await run();
  assert.deepEqual(moves, []);
  assert.deepEqual(drive.calls.filter((c) => !c.startsWith("changes")), ["folder 참고·자료", "update 시안.pdf move"]);
  assert.equal(drive.folderOf(drive.files.get(id("시안.pdf"))!.parents[0]!), "새 과제");
  drive.calls = [];
  await run();
  assert.deepEqual(moves, []);
  assert.deepEqual(drive.calls.filter((c) => !c.startsWith("changes")), [], "nothing is moved, trashed or uploaded twice");
  assert.equal(drive.byName("촬영 일정.pdf").length, 1);
  assert.equal(drive.files.get(id("촬영 일정.pdf"))!.trashed ?? false, false);
});

test("the LMS server's folders (서버, 받은 녹음) are never taken in as the student's files, and raise no notice", async () => {
  const { drive, inbound, state, notices, run } = setup();
  await run([entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  const root = state.rootId!;
  const server = await drive.createFolder("서버", root);
  const inbox = await drive.createFolder("받은 녹음", root);
  drive.userCreate("LMS 현황.md", server.id, "# LMS 현황", "text/markdown");
  drive.userCreate("녹음.m4a", inbox.id, "audio", "audio/mp4");
  notices.length = 0;
  await run([entry("asset:1", "01 1주차", "OT.pdf", "ot")]);
  assert.deepEqual(inbound.calls, []);
  assert.equal(Object.keys(state.ignored).length, 0);
  assert.deepEqual(notices, []);
});

const memoEntry = (text: string, modifiedAt?: string) => entry("memo:w1", "01 1주차", "내 메모.md", text, { type: "memo", weekId: W1 }, modifiedAt ? { modifiedAt } : {});

test("a file whose record on this Mac is lost (not deleted by the student) stays in Drive", async () => {
  const { drive, engine, state, notices } = setup();
  const save = async () => undefined;
  await engine.run(state, view([memoEntry("소중한 메모"), entry("external:e1", "01 1주차", "논문.pdf", "p")]), save);
  // The memo's own store file is gone from the disk; the list of added files is there and no longer has the paper.
  await engine.run(state, { ...view([]), lost: async (key) => key.startsWith("memo:") }, save);
  assert.equal(drive.byName("내 메모.md").length, 1, "lost on this Mac, kept in Drive");
  assert.equal(drive.byName("논문.pdf").length, 0, "taken off by the student in the app");
  await engine.run(state, { ...view([]), lost: async () => true }, save);
  assert.equal(notices.filter((n) => n.includes("기록을 찾지 못한")).length, 1, "said once");
  drive.calls = [];
  await engine.run(state, view([memoEntry("소중한 메모")]), save);
  assert.deepEqual(drive.calls, [], "the same Drive file is used again once the record is back");
});

test("changed on both sides: the later edit stays and the other one is kept as a copy", async () => {
  // Drive is later: what was written in the app becomes the copy.
  const a = setup();
  await a.run([memoEntry("처음")]);
  a.drive.userEdit(a.drive.byName("내 메모.md")[0]!.id, "휴대폰에서 고침");
  await a.run([memoEntry("앱에서 고침", "2026-11-01T00:00:00Z")]);
  assert.equal(a.inbound.memos.get(W1), "휴대폰에서 고침");
  assert.deepEqual(a.inbound.externals.map((e) => [e.title, e.text, e.weekId]), [["내 메모 (충돌 사본)", "앱에서 고침", W1]]);
  assert.match(a.notices.join("\n"), /충돌 사본/);

  // The app is later: what was written in Drive becomes the copy.
  const b = setup();
  await b.run([memoEntry("처음")]);
  b.drive.userEdit(b.drive.byName("내 메모.md")[0]!.id, "휴대폰에서 고침");
  await b.run([memoEntry("앱에서 고침", "2027-01-01T00:00:00Z")]);
  assert.equal(b.drive.files.get(b.drive.byName("내 메모.md")[0]!.id)!.data.toString(), "앱에서 고침");
  assert.deepEqual(b.inbound.externals.map((e) => [e.title, e.text]), [["내 메모 (충돌 사본)", "휴대폰에서 고침"]]);
});

test("the same change on both sides is not a conflict", async () => {
  const { drive, inbound, run } = setup();
  await run([memoEntry("처음")]);
  drive.userEdit(drive.byName("내 메모.md")[0]!.id, "같은 내용");
  await run([memoEntry("같은 내용", "2027-01-01T00:00:00Z")]);
  assert.deepEqual(inbound.externals, []);
  drive.calls = [];
  await run([memoEntry("같은 내용", "2027-01-01T00:00:00Z")]);
  assert.deepEqual(drive.calls, []);
});

test("an LMS file replaced by the professor while the student wrote on it in Drive: both are kept", async () => {
  const { drive, inbound, run } = setup();
  await run([entry("asset:1", "01 1주차", "OT.pdf", "v1")]);
  drive.userEdit(drive.byName("OT.pdf")[0]!.id, "v1 + 필기");
  await run([entry("asset:1", "01 1주차", "OT.pdf", "v2", { type: "copy" }, { modifiedAt: "2027-01-01T00:00:00Z" })]);
  assert.equal(drive.files.get(drive.byName("OT.pdf")[0]!.id)!.data.toString(), "v2");
  assert.deepEqual(inbound.externals.map((e) => [e.title, e.text]), [["OT (충돌 사본)", "v1 + 필기"]]);
});

test("taken off in the app but edited in Drive since: the edited file comes back as the student's own", async () => {
  const { drive, inbound, run } = setup();
  await run([entry("external:e1", "01 1주차", "논문.pdf", "p", { type: "external", resourceId: "e1" })]);
  const id = drive.byName("논문.pdf")[0]!.id;
  drive.userEdit(id, "p + 필기");
  await run([]);
  assert.equal(drive.files.get(id)!.trashed, false);
  assert.deepEqual(inbound.externals.map((e) => [e.title, e.text]), [["논문.pdf", "p + 필기"]]);
});

test("a transcript deleted in Drive stays deleted there, though the app has no way to delete it", async () => {
  const { drive, engine, state } = setup();
  const save = async () => undefined, local = { ...view([entry("transcript:1", "01 1주차", "[녹음 전사] 1강.md", "전사")]), lost: async () => true };
  await engine.run(state, local, save);
  drive.userTrash(drive.byName("[녹음 전사] 1강.md")[0]!.id);
  for (let i = 0; i < 3; i++) { await engine.run(state, local, save); assert.equal(drive.byName("[녹음 전사] 1강.md").length, 0); }
});

test("with access only to the app's own files: edits, deletions and a reinstall still work; a file put in by hand stays in Drive, unseen", async () => {
  const { drive, inbound, state, run } = setup();
  drive.access = "file";
  const local = () => [entry("memo:w1", "01 1주차", "내 메모.md", inbound.memos.get(W1) ?? "처음", { type: "memo", weekId: W1 }), entry("asset:1", "01 1주차", "OT.pdf", "ot")];
  await run(local());
  const week = drive.byName("01 1주차")[0]!.id;
  const put = drive.userCreate("요약.pdf", week, "ai summary");
  drive.userEdit(drive.byName("내 메모.md")[0]!.id, "드라이브에서 고침");
  await run(local());
  assert.equal(inbound.memos.get(W1), "드라이브에서 고침");
  assert.ok(!inbound.calls.some((c) => c.startsWith("import")));
  assert.deepEqual([drive.files.get(put)!.trashed, drive.files.get(put)!.parents], [false, [week]]);

  // A new install (no state) finds the folder and its files again instead of making a second set.
  const again = emptyState("student@example.com", "tag1");
  const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(tmpdir(), "drive-")), now: () => new Date(drive.clock), notice: () => undefined });
  await engine.run(again, view(local()), async () => undefined);
  assert.equal(again.rootId, state.rootId);
  assert.deepEqual([drive.byName("YOLO UNIV").length, drive.byName("OT.pdf").length, drive.byName("내 메모.md").length], [1, 1, 1]);

  drive.userTrash(drive.byName("OT.pdf")[0]!.id);
  await run(local());
  assert.ok(state.tombstones.includes("asset:1"));
});

test("with access only to the app's own files: one moved into a folder the student made is left there and uploaded again in place", async () => {
  const { drive, inbound, run } = setup();
  drive.access = "file";
  const local = [entry("asset:1", "01 1주차", "OT.pdf", "ot")];
  await run(local);
  const first = drive.byName("OT.pdf")[0]!.id, mine = drive.userCreate("내 폴더", drive.byName("01 1주차")[0]!.id, "", "application/vnd.google-apps.folder");
  drive.userMove(first, { parent: mine });
  await run(local);
  assert.deepEqual(inbound.calls, []);
  assert.deepEqual(drive.files.get(first)!.parents, [mine]);
  assert.equal(drive.byName("OT.pdf").filter((f) => !f.trashed).length, 2);
});
