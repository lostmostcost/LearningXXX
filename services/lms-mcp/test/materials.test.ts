import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { mapLearningX } from "@learningxxx/collector/learning-map";
import { AuthExpiredError } from "../src/lms.ts";
import { appKeys, Materials, stableId, termLabel, type MaterialSession } from "../src/materials.ts";
import { lectureMaterials, type Change, type CourseSnapshot } from "../src/snapshot.ts";
import { MemoryStore } from "./memory-store.ts";

const hex = (s: string) => createHash("sha256").update(s).digest("hex");
/** The collector's stableId as the app runs it (node:crypto). */
function nodeStableId(...parts: string[]): string {
  const h = hex(JSON.stringify(parts));
  const variant = ((Number.parseInt(h.charAt(16), 16) & 0x3) | 0x8).toString(16);
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

const item = (o: { id: number; module: number; title: string; type: string; contentId: string; completed?: boolean; period?: string; opened?: boolean }) => ({
  content_type: "attendance_item", module_item_id: o.module, content_id: o.id, title: o.title, completed: o.completed ?? false, completion_determinable: true,
  content_data: { opened: o.opened ?? true, lecture_period_status: o.period ?? "open", use_attendance: false, item_content_data: { content_type: o.type, content_id: o.contentId, file_name: `${o.title}.${o.type}` } },
});
const MODULES = [
  { title: "1주차", module_items: [
    item({ id: 9001, module: 501, title: "1장 슬라이드", type: "pdf", contentId: "abc123" }),
    item({ id: 9002, module: 502, title: "이미 본 자료", type: "pdf", contentId: "def456", completed: true }),
    item({ id: 9003, module: 503, title: "1강 영상", type: "movie", contentId: "vid001" }),
  ] },
  { title: "2주차: 부울 대수", module_items: [
    item({ id: 9004, module: 504, title: "실습.pptx", type: "pptx", contentId: "ppt001" }),
    item({ id: 9005, module: 505, title: "닫힌 자료", type: "pdf", contentId: "cls001", opened: false }),
  ] },
];

function course(): CourseSnapshot {
  return { id: "777", name: "논리회로 02분반", takenAt: "2026-12-11T00:00:00Z", items: mapLearningX(MODULES).items, announcements: [], details: {}, errors: [], termId: "122", materials: lectureMaterials(MODULES) };
}

function setup(o: { tagged?: string[]; driveOk?: boolean; fail?: string; report?: number; login?: string | null } = {}) {
  const store = new MemoryStore();
  const added: { segments: readonly string[]; name: string; mimeType: string; bytes: number; appProperties: Record<string, string> }[] = [];
  const reports: Parameters<MaterialSession["reportViewed"]>[0][] = [];
  const downloads: string[] = [];
  const changes: Change[] = [];
  let sessions = 0;
  const session: MaterialSession = {
    profile: async () => ({ id: "4242", login: o.login === null ? undefined : (o.login ?? "2026123456") }),
    materials: () => ({
      download: async (contentId, ext) => {
        downloads.push(contentId);
        if (o.fail === contentId) throw Object.assign(new Error("x"), { appError: { message: "강의 자료 파일을 받지 못했습니다." } });
        return { bytes: new TextEncoder().encode(`%PDF ${contentId}`), extension: ext || "pdf" };
      },
    }),
    reportViewed: async (r) => { reports.push(r); return o.report ?? 200; },
  };
  const materials = new Materials({
    store,
    courses: () => [course()],
    withSession: async (work) => { sessions += 1; return work(session); },
    drive: {
      usable: () => o.driveOk ?? true,
      taggedKeys: async () => new Set(o.tagged ?? []),
      addFile: async (segments, file) => { added.push({ segments, name: file.name, mimeType: file.mimeType, bytes: file.bytes.byteLength, appProperties: file.appProperties }); return `id${added.length}`; },
    },
    record: (c) => changes.push(c),
    now: () => new Date("2026-12-11T03:00:00Z"),
  });
  return { store, materials, added, reports, downloads, changes, sessions: () => sessions };
}

test("lecture files are read from the weekly page: open files only, never videos", () => {
  assert.deepEqual(lectureMaterials(MODULES).map((m) => [m.contentId, m.type, m.componentId, m.moduleItemId, m.weekNo, m.week]), [
    ["abc123", "pdf", "9001", "501", 1, "1주차"],
    ["def456", "pdf", "9002", "502", 1, "1주차"],
    ["ppt001", "pptx", "9004", "504", 2, "2주차: 부울 대수"],
  ]);
});

test("the keys are the app's: stableId, account key, Drive tag and file key", async () => {
  assert.equal(await stableId("course", "acct_x", "1", "2"), nodeStableId("course", "acct_x", "1", "2"));
  const keys = await appKeys("4242", "122", "777", "abc123");
  const accountKey = `acct_${hex("https://khcanvas.khu.ac.kr|4242").slice(0, 24)}`;
  const courseId = nodeStableId("course", accountKey, "122", "777");
  const resourceId = nodeStableId("resource", courseId, "file", "commons:abc123");
  const key = `asset:${nodeStableId("asset", resourceId, "abc123")}`;
  assert.deepEqual(keys, { accountKey, tag: hex(`drive|${accountKey}`).slice(0, 16), key, yk: hex(key).slice(0, 32) });
  assert.equal(termLabel(new Date("2026-12-11T00:00:00Z")), "2026-2학기");
  assert.equal(termLabel(new Date("2027-02-28T00:00:00Z")), "2026-2학기");
  assert.equal(termLabel(new Date("2027-03-01T00:00:00Z")), "2027-1학기");
});

test("files the app has not saved go to the week folder, tagged; an unviewed PDF gets the viewer's report", async () => {
  const keysDone = await appKeys("4242", "122", "777", "def456");
  const { materials, added, reports, downloads, changes, store } = setup({ tagged: [keysDone.yk] });
  assert.equal(await materials.pending(), true);
  const run = await materials.runSome(5);
  assert.equal(run.tried, 2);
  assert.equal(run.more, false);
  assert.equal(run.remaining, 0);
  assert.deepEqual(run.results.map((r) => [r.contentId, r.saved, r.viewed]), [["abc123", true, true], ["ppt001", true, false]]);
  assert.deepEqual(downloads, ["abc123", "ppt001"], "the file already in Drive and already viewed is left alone; videos never");
  const keys = await appKeys("4242", "122", "777", "abc123");
  const pdfBytes = new TextEncoder().encode("%PDF abc123");
  assert.deepEqual(added[0], {
    segments: ["2026-2학기", "논리회로 (02분반)", "01 1주차"], name: "1장 슬라이드.pdf", mimeType: "application/pdf", bytes: pdfBytes.byteLength,
    appProperties: { ya: keys.tag, yk: keys.yk, yf: hex(createHash("sha256").update(pdfBytes).digest("hex")).slice(0, 32) },
  });
  assert.deepEqual(added[1]!.segments, ["2026-2학기", "논리회로 (02분반)", "02 2주차 부울 대수"]);
  assert.equal(added[1]!.name, "실습.pptx");
  assert.deepEqual(reports, [{ courseId: "777", componentId: "9001", userId: "4242", login: "2026123456", contentId: "abc123", contentType: "pdf" }], "only the unviewed PDF is reported");
  assert.deepEqual(changes.map((c) => [c.kind, c.ref]), [["material_viewed", "commons:abc123"]]);
  assert.deepEqual(materials.summary(), { listed: 3, saved: 2, viewed: 1, failed: 0, lastCheck: { at: "2026-12-11T03:00:00.000Z", inDrive: 1 } });
  assert.equal(await materials.pending(), false);
  const idle = await materials.runSome();
  assert.equal(idle.tried, 0);
  assert.equal(idle.more, false);
  assert.deepEqual(idle.results, []);
  assert.ok(store.getValue("lmsProfile"));
});

test("a few files per run; the rest wait for the next, and courseId filter works", async () => {
  const { materials, sessions } = setup();
  const first = await materials.runSome({ courseId: "777", max: 2 });
  assert.equal(first.tried, 2);
  assert.equal(first.more, true);
  assert.equal(first.remaining, 1);
  assert.equal(first.results.length, 2);
  const second = await materials.runSome({ courseId: "777", max: 2 });
  assert.equal(second.tried, 1);
  assert.equal(second.more, false);
  assert.equal(second.remaining, 0);
  assert.equal(sessions(), 2);
  await assert.rejects(() => materials.runSome({ courseId: "999" }), /수강 과목/);
});

test("without Drive only the report is sent, after opening the file", async () => {
  const { materials, added, reports, downloads } = setup({ driveOk: false });
  await materials.runSome(5);
  assert.deepEqual(downloads, ["abc123"]);
  assert.equal(added.length, 0);
  assert.equal(reports.length, 1);
});

test("a file that cannot be opened is not reported, and is given up after three tries", async () => {
  const { materials, reports, store } = setup({ driveOk: false, fail: "abc123" });
  for (let i = 0; i < 4; i += 1) await materials.runSome(5);
  assert.equal(reports.length, 0);
  assert.deepEqual(store.getValue<Record<string, { tries: number; error: string }>>("materialState")!["abc123"], { tries: 3, error: "강의 자료 파일을 받지 못했습니다." });
  assert.equal(await materials.pending(), false);
  assert.equal(materials.summary().failed, 1);
});

test("a refused report or a missing student number counts as a failed try", async () => {
  const refused = setup({ driveOk: false, report: 403 });
  await refused.materials.runSome(5);
  assert.match(refused.materials.state()["abc123"]!.error!, /403/);
  assert.equal(refused.changes.length, 0);
  const noLogin = setup({ driveOk: false, login: null });
  await noLogin.materials.runSome(5);
  assert.equal(noLogin.reports.length, 0);
  assert.match(noLogin.materials.state()["abc123"]!.error!, /login_id/);
});

test("a run that cannot sign in is shown in the summary", async () => {
  const store = new MemoryStore();
  const materials = new Materials({
    store, courses: () => [course()], record: () => undefined, now: () => new Date("2026-12-11T03:00:00Z"),
    withSession: async () => { throw new Error("학교 로그인을 끝내지 못했습니다."); },
    drive: { usable: () => true, taggedKeys: async () => new Set(), addFile: async () => "x" },
  });
  await assert.rejects(materials.runSome(), /학교 로그인/);
  assert.deepEqual(materials.summary().lastCheck, { at: "2026-12-11T03:00:00.000Z", error: "학교 로그인을 끝내지 못했습니다." });
});

test("tries is persisted before download starts and rolled back on AuthExpiredError", async () => {
  const store = new MemoryStore();
  let triesDuringDownload = 0;
  let throwAuth = false;
  const materials = new Materials({
    store,
    courses: () => [course()],
    record: () => undefined,
    now: () => new Date("2026-12-11T03:00:00Z"),
    withSession: async (work) => work({
      profile: async () => ({ id: "42", login: "2026000000" }),
      materials: () => ({
        download: async (contentId) => {
          triesDuringDownload = store.getValue<Record<string, { tries?: number }>>("materialState")?.[contentId]?.tries ?? 0;
          if (throwAuth) throw new AuthExpiredError();
          return { bytes: new Uint8Array([0x25, 0x50, 0x44, 0x46]), extension: "pdf" };
        },
      }),
      reportViewed: async () => 200,
    }),
    drive: { usable: () => false, taggedKeys: async () => new Set(), addFile: async () => "x" },
  });
  throwAuth = true;
  await assert.rejects(materials.runSome(1), AuthExpiredError);
  assert.equal(triesDuringDownload, 1, "try is already recorded before download completes");
  assert.equal(materials.state()["abc123"]?.tries, 0, "AuthExpiredError rolls back tries");
  throwAuth = false;
  await materials.runSome(1);
  assert.equal(triesDuringDownload, 1);
  assert.equal(materials.state()["abc123"]?.tries, 0, "success resets tries to 0");
});
