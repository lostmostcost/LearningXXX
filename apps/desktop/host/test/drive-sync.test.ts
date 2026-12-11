import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { CollectionManifest } from "@learningxxx/contracts";
import { FOLDER, GOOGLE_DOC, type Content, type DriveClient, type RemoteChange, type RemoteFile } from "../src/drive/drive-api.ts";
import { projectCourse, termLabel, type CourseProjection, type EditBack, type LocalEntry } from "../src/drive/projection.ts";
import { SyncEngine, emptyState, type Inbound, type SyncState } from "../src/drive/sync-engine.ts";
import type { ExternalEntry } from "../src/external-materials.ts";

/** Drive in memory: every change is logged for the changes feed, as Google does. */
class FakeDrive implements DriveClient {
  files = new Map<string, RemoteFile & { data: Buffer }>();
  log: RemoteChange[] = [];
  clock = Date.parse("2026-12-01T00:00:00Z");
  calls: string[] = [];
  constructor() { this.files.set("root", { id: "root", name: "내 드라이브", mimeType: FOLDER, parents: [], trashed: false, modifiedTime: this.#t(), appProperties: {}, data: Buffer.alloc(0) }); }
  #t() { this.clock += 1000; return new Date(this.clock).toISOString(); }
  #put(f: RemoteFile & { data: Buffer }) { this.files.set(f.id, f); this.log.push({ fileId: f.id, removed: false, file: this.#view(f) }); return this.#view(f); }
  #view(f: RemoteFile & { data: Buffer }): RemoteFile { const { data: _d, ...rest } = f; return structuredClone(rest); }
  #bytes(c: Content) { return c.kind === "bytes" ? Buffer.from(c.data) : readFileSync(c.path); }
  #md5(b: Buffer) { return createHash("md5").update(b).digest("hex"); }
  async about() { return { email: "student@example.com", usage: 10, limit: 100 }; }
  async findFolder(name: string, parentId: string) { const f = [...this.files.values()].find((x) => x.mimeType === FOLDER && x.name === name && x.parents.includes(parentId) && !x.trashed); return f ? this.#view(f) : undefined; }
  async createFolder(name: string, parentId: string) { this.calls.push(`folder ${name}`); return this.#put({ id: randomUUID(), name, mimeType: FOLDER, parents: [parentId], trashed: false, modifiedTime: this.#t(), appProperties: {}, data: Buffer.alloc(0) }); }
  async create(name: string, parentId: string, content: Content, appProperties: Record<string, string>) {
    this.calls.push(`create ${name}`);
    const data = this.#bytes(content);
    return this.#put({ id: randomUUID(), name, mimeType: content.mimeType, parents: [parentId], trashed: false, md5: this.#md5(data), size: data.length, modifiedTime: this.#t(), appProperties: { ...appProperties }, data });
  }
  async update(id: string, change: { name?: string; addParent?: string; removeParent?: string; content?: Content; appProperties?: Record<string, string>; trashed?: boolean }) {
    const f = this.files.get(id);
    if (!f) throw Object.assign(new (await import("../src/drive/drive-api.ts")).DriveError("missing", "missing", 404));
    this.calls.push(`update ${f.name}${change.content ? " content" : ""}${change.name ? ` name=${change.name}` : ""}${change.addParent ? " move" : ""}${change.trashed ? " trash" : ""}`);
    const data = change.content ? this.#bytes(change.content) : f.data;
    return this.#put({ ...f, name: change.name ?? f.name, parents: change.addParent ? [change.addParent] : f.parents, trashed: change.trashed ?? f.trashed, appProperties: { ...f.appProperties, ...change.appProperties }, data, md5: change.content ? this.#md5(data) : f.md5, size: data.length, modifiedTime: change.content || change.name || change.trashed ? this.#t() : f.modifiedTime });
  }
  async get(id: string) { const f = this.files.get(id); return f ? this.#view(f) : undefined; }
  async startPageToken() { return String(this.log.length); }
  async changes(token: string) { return { changes: this.log.slice(Number(token)), newStartPageToken: String(this.log.length) }; }
  async tagged(tag: string) { return { files: [...this.files.values()].filter((f) => f.appProperties.ya === tag && !f.trashed).map((f) => this.#view(f)) }; }
  async download(id: string, dest: string) { writeFileSync(dest, this.files.get(id)!.data); }
  // What the student (or a cloud AI) does in Drive:
  userEdit(id: string, text: string) { const f = this.files.get(id)!; const data = Buffer.from(text); this.#put({ ...f, data, md5: this.#md5(data), size: data.length, modifiedTime: this.#t() }); }
  userCreate(name: string, parent: string, text: string, mimeType = "application/pdf") { const data = Buffer.from(text); return this.#put({ id: randomUUID(), name, mimeType, parents: [parent], trashed: false, md5: mimeType === GOOGLE_DOC ? undefined : this.#md5(data), size: data.length, modifiedTime: this.#t(), appProperties: {}, data }).id; }
  userMove(id: string, change: { name?: string; parent?: string }) { const f = this.files.get(id)!; this.#put({ ...f, name: change.name ?? f.name, parents: change.parent ? [change.parent] : f.parents }); }
  userTrash(id: string) { const f = this.files.get(id)!; this.#put({ ...f, trashed: true, modifiedTime: this.#t() }); }
  byName(name: string) { return [...this.files.values()].filter((f) => f.name === name && !f.trashed); }
  folderOf(id: string) { const p = this.files.get(this.files.get(id)!.parents[0]!); return p?.name; }
}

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
  assert.deepEqual(inbound.calls, [`memo ${W1} drive later`]);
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
