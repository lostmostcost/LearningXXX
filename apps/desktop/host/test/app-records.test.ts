import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { test } from "node:test";
import { createDirectoryStore } from "@learningxxx/collector";
import type { CollectionManifest } from "@learningxxx/contracts";
import { AssignmentDirectory } from "../src/assignment-directory.ts";
import { DATA_FOLDER, dataTag, prepareRecords } from "../src/drive/app-records.ts";
import { DriveSync } from "../src/drive/drive-sync.ts";
import { DRIVE_SCOPE } from "../src/drive/google-auth.ts";
import { lostRecord } from "../src/drive/lost-records.ts";
import { projectCourse, type Category } from "../src/drive/projection.ts";
import { ExternalMaterials } from "../src/external-materials.ts";
import { LibraryService } from "../src/library-service.ts";
import { MemoService } from "../src/memos.ts";
import { StudyNotes } from "../src/study-notes.ts";
import { FakeDrive } from "./fake-google-drive.ts";

const A = "acct_0123456789abcdef01234567", C = "11111111-1111-4111-8111-000000000001", W1 = "22222222-2222-4222-8222-000000000001";
const ASSIGNMENT = "33333333-3333-4333-8333-000000000001", FILE = "33333333-3333-4333-8333-000000000002", ASSET = "44444444-4444-4444-8444-000000000001";
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(s), decrypt: (b: Buffer) => b.toString() };
const PDF = "%PDF-1.4 합성 강의 자료", stored = (s: string, ext: string) => `originals/${sha(s).slice(0, 2)}/${sha(s)}.${ext}`;
const manifest = {
  schemaVersion: 1, course: { id: C, accountKey: A, termId: "1", sourceCourseId: "1", title: "합성개론" }, revision: 1, syncRunId: C, generatedAt: "2026-10-01T00:00:00Z", tombstones: [],
  weeks: [{ id: W1, courseId: C, sourceWeekId: "1", label: "1주차", order: 0 }],
  items: [
    { resource: { id: FILE, courseId: C, weekId: W1, kind: "file", source: "lms", sourceId: "f1", title: "OT", revision: 1, updatedAt: "2026-10-01T00:00:00Z" }, assets: [{ id: ASSET, resourceId: FILE, mediaType: "application/pdf", bytes: Buffer.byteLength(PDF), sha256: sha(PDF), storageKey: stored(PDF, "pdf"), originalName: "OT.pdf" }] },
    { resource: { id: ASSIGNMENT, courseId: C, weekId: W1, kind: "assignment", source: "lms", sourceId: "a1", title: "1차 과제", revision: 1, updatedAt: "2026-10-01T00:00:00Z" }, assets: [], body: "<p>안내</p>", assignment: { resourceId: ASSIGNMENT, dueAt: "2026-10-20T00:00:00Z", timezone: "Asia/Seoul", timezoneBasis: "source_explicit" } },
  ],
};

/** The app's real stores over one data folder, synced with the given Drive as main.ts does. */
function mac(drive: FakeDrive, dataRoot = mkdtempSync(join(tmpdir(), "mac-"))) {
  const put = (path: string, value: unknown) => { const file = join(dataRoot, path); mkdirSync(dirname(file), { recursive: true }); writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value)); };
  const start = async () => {
    prepareRecords(dataRoot);
    const library = new LibraryService({ root: join(dataRoot, "library"), client: () => { throw new Error("no LMS in this test"); } });
    await library.init();
    const store = createDirectoryStore(join(dataRoot, "library")), accountKey = () => library.accountKey(), raw = (id: string) => library.manifest(id);
    const externals = new ExternalMaterials({ root: join(dataRoot, "external-materials"), accountKey, store, collected: raw, chooseFiles: async () => undefined });
    const never = async () => { throw new Error("no AI in this test"); };
    const memos = new MemoService({ root: join(dataRoot, "memos"), accountKey, manifest: raw, notes: async () => [], summary: async () => undefined, write: never });
    const study = new StudyNotes({ root: join(dataRoot, "study-notes"), accountKey, manifest: raw, notes: async () => [], summary: async () => undefined, write: never });
    const assignments = new AssignmentDirectory({ root: join(dataRoot, "assignment-files"), libraryRoot: join(dataRoot, "library"), accountKey, store, manifest: raw, courses: () => library.courses(), choosePaths: async () => undefined, show: async () => undefined });
    const sync = new DriveSync({
      root: join(dataRoot, "drive-sync"), dataRoot, cipher, client: () => ({ clientId: "test.apps.googleusercontent.com" }), accountKey, drive: () => drive, now: () => new Date(drive.clock),
      fetch: async (url) => url.includes("/token") ? Response.json({ access_token: "a", refresh_token: "r", expires_in: 3600, scope: DRIVE_SCOPE }) : new Response(null, { status: 200 }),
      openExternal: async (url) => { const u = new URL(url); await globalThis.fetch(`${u.searchParams.get("redirect_uri")}/?code=abc&state=${u.searchParams.get("state")}`); },
      inbound: {
        saveMemo: async (c, w, text) => { await memos.save(c, w, text, (await memos.get(c, w)).updatedAt); },
        clearMemo: async (c, w) => { const m = await memos.get(c, w); await memos.save(c, w, "", m.updatedAt); return m.text; },
        replaceExternal: (c, r, p) => externals.replaceFile(c, r, p), importExternal: (i) => externals.importFile(i),
        removeExternal: async (c, r) => { const e = (await externals.entries(c)).find((x) => x.resourceId === r); if (e) await externals.change({ courseId: c, resourceId: r, remove: true }); return e; },
        reinstateExternal: (c, e) => externals.reinstate(c, e), supported: () => true,
        importAssignmentFile: (i) => assignments.importFromDrive(i), copyProtectedAssignmentEdit: (c, f, p, t) => assignments.copyProtectedEditFromDrive(c, f, p, t),
        replaceAssignmentFile: (c, f, p) => assignments.replaceFromDrive(c, f, p), removeAssignmentFile: (c, f) => assignments.removeFromDrive(c, f), reinstateAssignmentFile: (c, e) => assignments.reinstateFromDrive(c, e),
      },
      project: async ({ terms }) => {
        const courses = [], certain = new Set<string>();
        for (const course of await library.courses()) {
          const m = await externals.merge((await library.manifest(course.id))!), vault = await assignments.raw(course.id);
          courses.push(projectCourse({
            manifest: m, externals: await externals.entries(course.id), notes: [...await memos.notes(course.id), ...await study.weekNotes(course.id)], termLabel: terms["1"] ?? "2026-2학기",
            assignmentFiles: vault.files.map((file) => ({ file, folderTitle: vault.folders.get(file.folderId)?.title ?? "과제" })), storagePath: (k) => join(dataRoot, "library", k),
          }));
          certain.add(course.id);
        }
        return { courses, certain, keepRemote: new Set<Category>(["media"]), terms: { "1": terms["1"] ?? "2026-2학기" }, lost: (key: string, c: string) => lostRecord(dataRoot, A, key, c) };
      },
    });
    return { library, externals, memos, study, assignments, sync, stop: () => sync.stop() };
  };
  return { dataRoot, put, start };
}
/** Everything under the data folder except sync's own state and temporary folders. */
function snapshot(root: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const name of readdirSync(root, { recursive: true }) as string[]) {
    const path = join(root, name);
    if (/^(drive-sync|library\/(tmp|account\.json|sync-runs))/.test(relative(root, path)) || !statSync(path).isFile()) continue;
    out[name] = sha(readFileSync(path, "latin1"));
  }
  return out;
}
const signedIn = (m: ReturnType<typeof mac>) => m.put("library/account.json", { accountKey: A });

const M1 = "55555555-5555-4555-8555-000000000001", T1 = "66666666-6666-4666-8666-000000000001";
const audio = { schemaVersion: 1, id: M1, courseId: C, role: "original", source: { type: "recording", recordingId: M1 }, title: "1강 녹음", mediaType: "audio/mp4", bytes: 5, sha256: sha("audio"), storageKey: `media/originals/${sha("audio")}.m4a`, durationMs: 1000, createdAt: "2026-10-01T00:00:00Z" };

async function filled(drive: FakeDrive) {
  const first = mac(drive);
  signedIn(first);
  first.put(`library/courses/${C}/current.json`, manifest);
  first.put(`library/${stored(PDF, "pdf")}`, PDF);
  first.put(`study-notes/${A}/${C}/${W1}.review.json`, { markdown: "# 복습", generatedAt: "2026-10-02T00:00:00Z" });
  first.put(`course-knowledge/${A}/${C}/course.md`, "# 과목 정리\n");
  first.put(`course-knowledge/${A}/${C}/meta.json`, { generatedAt: "2026-10-02T00:00:00Z", fingerprint: "f", meetings: [] });
  first.put(`timetable/${A}.json`, { courses: { [C]: [] } });
  first.put(`own-tasks/${A}.json`, { tasks: [{ id: T1, text: "교재 사기", done: false, dueAt: null, updatedAt: "2026-10-02T00:00:00Z" }], hidden: ["c:1"] });
  first.put("media/recordings.json", { recordings: [{ id: M1, courseId: C }], assets: [audio] });
  first.put(`media/accounts/${A}/catalog.json`, { assets: [audio], downloads: [], imports: [{ sha256: sha("audio"), transcriptId: T1, docs: ["readable_app"], createdAt: "x" }], corrections: [], mentions: [], removed: [] });
  first.put(`media/accounts/${A}/imports/${sha("audio")}/transcript.json`, { id: T1, segments: [{ startMs: 0, endMs: 1, text: "전사" }] });
  first.put(`media/accounts/${A}/imports/${sha("audio")}/readable_app.txt`, "정리본");
  const app = await first.start();
  await app.memos.save(C, W1, "시험에 나온다", null);
  const mine = join(mkdtempSync(join(tmpdir(), "mine-")), "논문.pdf");
  writeFileSync(mine, "논문 내용");
  await app.externals.importFile({ courseId: C, weekId: W1, path: mine, name: "논문.pdf" });
  await app.assignments.importFromDrive({ courseId: C, folderTitle: "1차 과제", role: "reference", path: mine, name: "참고.pdf" });
  await app.sync.connect(); await app.sync.trigger();
  assert.equal(app.sync.status().lastError, undefined);
  return { first, app };
}

test("a wiped Mac gets every record and original back from Drive, and nothing in Drive changes", async () => {
  const drive = new FakeDrive();
  const { first, app } = await filled(drive);
  await app.stop();
  const before = snapshot(first.dataRoot), remote = () => [...drive.files.values()].filter((f) => !f.trashed).map((f) => `${f.id} ${f.name} ${f.md5 ?? ""}`).sort();
  const inDrive = remote();
  assert.ok(Object.keys(before).length >= 14);

  // Another Mac (or the same one wiped): only the school sign-in has been done.
  const second = mac(drive);
  signedIn(second);
  let again = await second.start();
  await again.sync.connect(); await again.sync.trigger();
  assert.equal(again.sync.status().lastError, undefined);
  assert.equal((await again.memos.get(C, W1)).text, "시험에 나온다");
  assert.deepEqual((await again.externals.entries(C)).map((e) => e.title), ["논문.pdf"]);
  assert.match(again.sync.status().notices.map((n) => n.text).join("\n"), /앱을 다시 열면/);
  await again.stop();

  again = await second.start(); // The recordings and transcript lists come back at the next start.
  await again.sync.trigger();
  assert.deepEqual(snapshot(second.dataRoot), before);
  assert.deepEqual(remote(), inDrive, "nothing uploaded twice, renamed or trashed");
  await again.stop();
});

test("one store lost while the app is closed comes back, even after a service has made an empty one", async () => {
  const drive = new FakeDrive();
  const { first, app } = await filled(drive);
  await app.stop();
  const file = join(first.dataRoot, `media/accounts/${A}/catalog.json`), before = snapshot(first.dataRoot);
  rmSync(join(first.dataRoot, "memos"), { recursive: true });
  rmSync(file);
  writeFileSync(join(first.dataRoot, `external-materials/${A}/${C}.json`), "{ broken");
  let again = await first.start();
  first.put(`media/accounts/${A}/catalog.json`, { assets: [], downloads: [], imports: [], corrections: [], mentions: [], removed: [] }); // what the media service does on ENOENT
  await again.sync.trigger();
  assert.equal(again.sync.status().lastError, undefined);
  assert.equal((await again.memos.get(C, W1)).text, "시험에 나온다");
  assert.equal(drive.byName("내 메모.md").length, 1);
  assert.equal(drive.byName("논문.pdf").length, 1);
  await again.sync.trigger();
  await again.stop();
  again = await first.start();
  assert.equal((JSON.parse(readFileSync(file, "utf8")) as { assets: unknown[] }).assets.length, 1);
  await again.sync.trigger();
  await again.stop();
  const after = snapshot(first.dataRoot);
  for (const [name, hash] of Object.entries(before)) if (!name.endsWith("catalog.json")) assert.equal(after[name], hash, name);
});

test("two Macs with their own content: lists are joined, and the other memo is kept as a copy", async () => {
  const drive = new FakeDrive();
  const { app } = await filled(drive);
  await app.stop();
  const second = mac(drive);
  signedIn(second);
  second.put(`library/courses/${C}/current.json`, manifest);
  const other = await second.start();
  await other.memos.save(C, W1, "두 번째 Mac에서 쓴 메모", null);
  const file = join(second.dataRoot, "강의노트.txt"); writeFileSync(file, "둘째 자료");
  await other.externals.importFile({ courseId: C, path: file, name: "강의노트.txt" });
  await other.sync.connect(); await other.sync.trigger(); await other.sync.trigger();
  assert.equal(other.sync.status().lastError, undefined);
  assert.equal((await other.memos.get(C, W1)).text, "두 번째 Mac에서 쓴 메모", "the later one");
  assert.deepEqual((await other.externals.entries(C)).map((e) => e.title).sort(), ["강의노트.txt", "내 메모 (충돌 사본)", "논문.pdf"].sort());
  const copy = (await other.externals.entries(C)).find((e) => e.title.includes("충돌"))!;
  assert.equal(readFileSync(join(second.dataRoot, "library", copy.storageKey), "utf8"), "시험에 나온다");
  await other.stop();
});

test("only named records are uploaded, and a tampered record from Drive is not used", async () => {
  const drive = new FakeDrive();
  const { first, app } = await filled(drive);
  for (const path of ["preferences.json", "app-state.json", "credentials.bin", `media/accounts/${A}/transcription/paused`, "native-sessions/x/chat.json", `memos/acct_other/${C}/none.json`]) first.put(path, { secret: "비밀" });
  await app.sync.trigger();
  const folder = drive.byName(DATA_FOLDER)[0]!, names = [...drive.files.values()].filter((f) => f.parents.includes(folder.id)).map((f) => f.name);
  assert.ok(names.includes(`memos~@~${C}~${W1}.json`));
  assert.ok(names.every((n) => /^(library~courses|memos~@|study-notes~@|course-knowledge~@|external-materials~@|assignment-files~@|timetable~@|own-tasks~@|media~|sync\.json)/.test(n)), names.join());
  assert.ok(![...drive.files.values()].some((f) => f.data.includes("비밀")));

  // Someone with access to the Drive points a record at a file outside the app, and adds an unknown one.
  const index = [...drive.files.values()].find((f) => f.name === `external-materials~@~${C}.json`)!;
  drive.userEdit(index.id, JSON.stringify({ items: [{ resourceId: randomUUID(), storageKey: "../../../.ssh/id_rsa", sha256: sha("x") }] }));
  const evil = await drive.create("..~..~evil.json", folder.id, { kind: "bytes", data: Buffer.from("{}"), mimeType: "application/json" }, { ya: dataTag([...drive.files.values()].find((f) => f.appProperties.yk)!.appProperties.ya!) });
  assert.ok(evil.id);
  const before = snapshot(first.dataRoot);
  await app.sync.trigger();
  assert.deepEqual(snapshot(first.dataRoot), before);
  assert.match(app.sync.status().notices[0]!.text, /읽을 수 없어/);
  assert.equal(existsSync(join(first.dataRoot, "..", "..", "evil.json")), false);
  await app.stop();
});

test("a file deleted in Drive is not uploaded again after a wipe, and a file edited meanwhile comes in", async () => {
  const drive = new FakeDrive();
  const { app } = await filled(drive);
  drive.userTrash(drive.byName("OT.pdf")[0]!.id);
  await app.sync.trigger();
  await app.stop();
  drive.userEdit(drive.byName("내 메모.md")[0]!.id, "휴대폰에서 이어 씀");
  const second = mac(drive);
  signedIn(second);
  const again = await second.start();
  await again.sync.connect(); await again.sync.trigger();
  assert.equal(drive.byName("OT.pdf").length, 0);
  await again.sync.trigger();
  assert.equal((await again.memos.get(C, W1)).text, "휴대폰에서 이어 씀");
  assert.deepEqual((await again.externals.entries(C)).map((e) => e.title), ["논문.pdf"], "one side changed: not a conflict");
  await again.stop();
});

test("another school account's recordings on the same Mac are neither uploaded nor dropped by a restore", async () => {
  const drive = new FakeDrive();
  const { app } = await filled(drive);
  await app.stop();
  const second = mac(drive), OTHER = "11111111-1111-4111-8111-000000000099", R2 = "55555555-5555-4555-8555-000000000099";
  signedIn(second);
  second.put(`library/courses/${OTHER}/current.json`, { ...manifest, course: { ...manifest.course, id: OTHER, accountKey: "acct_ffffffffffffffffffffffff" }, weeks: [], items: [] });
  second.put("media/recordings.json", { recordings: [{ id: R2, courseId: OTHER }], assets: [] });
  let again = await second.start();
  await again.sync.connect(); await again.sync.trigger(); await again.stop();
  again = await second.start();
  await again.sync.trigger(); await again.stop();
  const ids = (text: string) => (JSON.parse(text) as { recordings: { id: string }[] }).recordings.map((r) => r.id).sort();
  assert.deepEqual(ids(readFileSync(join(second.dataRoot, "media/recordings.json"), "utf8")), [M1, R2].sort());
  assert.deepEqual(ids(drive.byName("media~recordings.json")[0]!.data.toString()), [M1], "only this account's part is in its Drive");
});

test("a restore cut off by the network finishes at the next sync, without a second conflict copy", async () => {
  const drive = new FakeDrive();
  const { app } = await filled(drive);
  await app.stop();
  const second = mac(drive);
  signedIn(second);
  second.put(`library/courses/${C}/current.json`, manifest);
  second.put(`media/accounts/${A}/catalog.json`, { assets: [], downloads: [], imports: [], corrections: [], mentions: [], removed: [] });
  let again = await second.start();
  await again.memos.save(C, W1, "이 Mac의 메모", null);
  const download = drive.download.bind(drive);
  drive.download = async (id: string, to: string) => { if (drive.files.get(id)!.name.startsWith("study-notes")) throw new Error("network"); return download(id, to); };
  await again.sync.connect(); await again.sync.trigger();
  assert.ok(again.sync.status().lastError);
  assert.equal(drive.byName("내 메모.md").length, 1, "nothing in Drive was touched");
  drive.download = download;
  await again.sync.trigger();
  assert.equal(again.sync.status().lastError, undefined);
  assert.equal((await again.externals.entries(C)).filter((e) => e.title.includes("충돌")).length, 1);
  await again.stop();
  again = await second.start();
  assert.equal((JSON.parse(readFileSync(join(second.dataRoot, `media/accounts/${A}/catalog.json`), "utf8")) as { assets: unknown[] }).assets.length, 1);
  await again.stop();
});
