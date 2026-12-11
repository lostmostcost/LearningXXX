import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { test } from "node:test";
import { CollectionManifest } from "@learningxxx/contracts";
import { CanvasClient, createDirectoryStore } from "@learningxxx/collector";
import { AssignmentDirectory } from "../src/assignment-directory.ts";
import { assignmentSources } from "../src/assignment-sources.ts";
import { CourseWorkspaceService } from "../src/course-workspace.ts";
import { Submissions } from "../src/submissions.ts";

const COURSE_ID = "11111111-1111-4111-8111-000000000001";
const ASSIGN_1 = "22222222-2222-4222-8222-000000000001";
const ASSIGN_2 = "22222222-2222-4222-8222-000000000002";
const QUIZ_1 = "22222222-2222-4222-8222-000000000003";
const WEEK_1 = "33333333-3333-4333-8333-000000000001";
const ACCT_A = "acct_aaaaaaaaaaaaaaaaaaaaaaaa";
const ACCT_B = "acct_bbbbbbbbbbbbbbbbbbbbbbbb";

function makeManifest(accountKey = ACCT_A): CollectionManifest {
  return CollectionManifest.parse({
    schemaVersion: 1,
    revision: 1,
    syncRunId: "44444444-4444-4444-8444-000000000001",
    generatedAt: "2026-12-01T00:00:00Z",
    tombstones: [],
    course: {
      id: COURSE_ID,
      accountKey,
      termId: "2026-2",
      sourceCourseId: "95899",
      title: "데이터베이스 00분반",
    },
    weeks: [{ id: WEEK_1, courseId: COURSE_ID, sourceWeekId: "1", label: "1주차", order: 1 }],
    items: [
      {
        resource: {
          id: ASSIGN_1, courseId: COURSE_ID, weekId: WEEK_1, kind: "assignment",
          source: "lms", sourceId: "501", title: "ERD 실습 과제", updatedAt: "2026-12-01T00:00:00Z", revision: 1,
        },
        body: "<p>ERD를 작성하고 PDF로 제출하세요.</p>",
        assets: [],
        assignment: { resourceId: ASSIGN_1, dueAt: "2026-12-20T14:59:00Z", timezone: "Asia/Seoul", timezoneBasis: "source_explicit" },
      },
      {
        resource: {
          id: ASSIGN_2, courseId: COURSE_ID, weekId: WEEK_1, kind: "assignment",
          source: "lms", sourceId: "502", title: "SQL 서술형 과제", updatedAt: "2026-12-01T00:00:00Z", revision: 1,
        },
        body: "<p>정규화 과정을 설명하세요.</p>",
        assets: [],
        assignment: { resourceId: ASSIGN_2, dueAt: "2026-12-25T14:59:00Z", timezone: "Asia/Seoul", timezoneBasis: "source_explicit" },
      },
      {
        resource: {
          id: QUIZ_1, courseId: COURSE_ID, weekId: WEEK_1, kind: "assignment",
          source: "lms", sourceId: "quiz:77", title: "1주차 퀴즈", updatedAt: "2026-12-01T00:00:00Z", revision: 1,
        },
        body: "<p>퀴즈</p>",
        assets: [],
        assignment: { resourceId: QUIZ_1, dueAt: "2026-12-26T14:59:00Z", timezone: "Asia/Seoul", timezoneBasis: "source_explicit" },
      },
    ],
  });
}

function setupDir(opts?: {
  account?: string;
  choosePaths?: (mode: "files" | "folder") => Promise<string[] | undefined>;
  canvasClient?: () => CanvasClient;
  fetch?: typeof globalThis.fetch;
}) {
  const base = mkdtempSync(join(tmpdir(), "assign-dir-"));
  const libraryRoot = join(base, "library");
  const root = join(base, "assignment-files");
  let currentAccount: string | undefined = opts?.account ?? ACCT_A;
  const manifest = makeManifest(currentAccount);
  const opened: Array<{ path: string; how: "open" | "reveal" }> = [];
  const changed: string[] = [];
  const store = createDirectoryStore(libraryRoot);
  const dir = new AssignmentDirectory({
    root,
    libraryRoot,
    accountKey: () => currentAccount,
    store,
    manifest: async (courseId) => (courseId === COURSE_ID && currentAccount === manifest.course.accountKey ? manifest : undefined),
    courses: async () => (currentAccount === manifest.course.accountKey ? [{ id: COURSE_ID }] : []),
    choosePaths: opts?.choosePaths ?? (async () => undefined),
    show: async (path, how) => { opened.push({ path, how }); },
    ...(opts?.canvasClient ? { canvasClient: opts.canvasClient } : {}),
    ...(opts?.fetch ? { fetch: opts.fetch } : {}),
    onChanged: (c) => changed.push(c),
  });
  return {
    base, root, libraryRoot, manifest, dir, opened, changed,
    setAccount: (a: string | undefined) => { currentAccount = a; },
  };
}

test("lists LMS assignments (excluding quizzes) and manages custom folders with account isolation", async () => {
  const { dir, setAccount } = setupDir();
  const initial = await dir.list(COURSE_ID);
  assert.deepEqual(initial.folders.map((f) => [f.id, f.kind, f.title]), [
    [ASSIGN_1, "lms", "ERD 실습 과제"],
    [ASSIGN_2, "lms", "SQL 서술형 과제"],
  ]);

  const created = await dir.createFolder(COURSE_ID, "팀 프로젝트 발표");
  assert.equal(created.folder.kind, "custom");
  assert.equal(created.folder.title, "팀 프로젝트 발표");

  // Rejects duplicate titles against both custom and LMS folders.
  await assert.rejects(() => dir.createFolder(COURSE_ID, "팀 프로젝트 발표"), /이미 있습니다/);
  await assert.rejects(() => dir.createFolder(COURSE_ID, "ERD 실습 과제"), /이미 있습니다/);

  // Cannot rename or delete LMS folders.
  await assert.rejects(() => dir.renameFolder(COURSE_ID, ASSIGN_1, "바꾸기"), /변경할 수 없습니다/);
  await assert.rejects(() => dir.deleteFolder(COURSE_ID, ASSIGN_1), /삭제할 수 없습니다/);

  const renamed = await dir.renameFolder(COURSE_ID, created.folder.id, "2조 발표 자료");
  assert.equal(renamed.folder.title, "2조 발표 자료");

  // Account switch blocks access to another account's course.
  setAccount(ACCT_B);
  await assert.rejects(() => dir.list(COURSE_ID), /현재 계정의 과목/);
  setAccount(ACCT_A);

  await dir.deleteFolder(COURSE_ID, created.folder.id);
  assert.equal((await dir.list(COURSE_ID)).folders.length, 2);
});

test("recursively scans a chosen folder, imports code & documents, deduplicates, and opens with human filename", async () => {
  const srcDir = mkdtempSync(join(tmpdir(), "khu-src-"));
  mkdirSync(join(srcDir, "sub"), { recursive: true });
  writeFileSync(join(srcDir, "query.sql"), "SELECT * FROM students;\n");
  writeFileSync(join(srcDir, "sub", "notes.md"), "# ERD 메모\n엔티티 정리\n");
  writeFileSync(join(srcDir, ".DS_Store"), "hidden");
  writeFileSync(join(srcDir, "unsupported.exe"), "binary");
  symlinkSync(join(srcDir, "query.sql"), join(srcDir, "link.sql"));

  const { dir, opened } = setupDir({ choosePaths: async () => [srcDir] });
  const chosen = await dir.choose("folder");
  assert.ok(chosen.planId);
  assert.deepEqual(chosen.files.map((f) => [f.name, !!f.problem]), [
    ["query.sql", false],
    ["notes.md", false],
    ["unsupported.exe", true],
  ]);

  const okFiles = chosen.files.filter((f) => !f.problem);
  const imported = await dir.importChosen({
    planId: chosen.planId!,
    courseId: COURSE_ID,
    items: okFiles.map((f) => ({ id: f.id, folderId: ASSIGN_1, role: "reference", title: f.name })),
  });
  assert.equal(imported.added, 2);
  assert.equal(imported.skipped, 0);
  assert.equal(imported.failed.length, 0);

  // Originals in srcDir remain completely untouched.
  assert.equal(readFileSync(join(srcDir, "query.sql"), "utf8"), "SELECT * FROM students;\n");

  // Importing identical content again in the same folder+role is skipped cleanly.
  const second = await dir.importLocalFile({ courseId: COURSE_ID, folderId: ASSIGN_1, role: "reference", path: join(srcDir, "query.sql") });
  assert.equal(second.duplicate, true);

  // Opening creates a verified readable copy with the original filename (not sha256 hash).
  const listed = await dir.list(COURSE_ID);
  assert.equal(listed.files.length, 2);
  const sqlFile = listed.files.find((f) => f.name === "query.sql")!;
  await dir.openFile(COURSE_ID, sqlFile.id, "open");
  assert.equal(opened.length, 1);
  assert.equal(basename(opened[0]!.path), "query.sql");
  assert.equal(readFileSync(opened[0]!.path, "utf8"), "SELECT * FROM students;\n");

  // Reorganizing role & removing works cleanly.
  await dir.changeFile({ courseId: COURSE_ID, fileId: sqlFile.id, role: "draft", title: "SQL 초안" });
  assert.equal((await dir.list(COURSE_ID)).files.find((f) => f.id === sqlFile.id)?.role, "draft");
  await dir.changeFile({ courseId: COURSE_ID, fileId: sqlFile.id, remove: true });
  assert.equal((await dir.list(COURSE_ID)).files.length, 1);
});

test("syncSubmissions downloads LMS attachments & online text, protects credentials cross-origin, and archives earlier attempts", async () => {
  const cdnRequests: Array<{ url: string; authHeader: string | null }> = [];
  let attemptNumber = 1;
  let pdfPayload = "%PDF-1.4 attempt-1";

  const fakeFetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url);
    const headers = new Headers(init?.headers);
    if (url.origin === "https://khcanvas.khu.ac.kr" && url.pathname === "/api/v1/courses/95899/assignments") {
      return new Response(
        `while(1);${JSON.stringify([
          {
            id: 501,
            name: "ERD 실습 과제",
            submission_types: ["online_upload"],
            submission: {
              workflow_state: "submitted",
              attempt: attemptNumber,
              submitted_at: attemptNumber === 1 ? "2026-12-10T09:00:00Z" : "2026-12-11T10:00:00Z",
              submission_type: "online_upload",
              attachments: [
                {
                  id: attemptNumber === 1 ? 9001 : 9002,
                  display_name: attemptNumber === 1 ? "erd_v1.pdf" : "erd_v2.pdf",
                  filename: attemptNumber === 1 ? "erd_v1.pdf" : "erd_v2.pdf",
                  url: `https://khcanvas.khu.ac.kr/courses/95899/files/${attemptNumber === 1 ? 9001 : 9002}/download?download_frd=1`,
                  "content-type": "application/pdf",
                  size: Buffer.byteLength(pdfPayload),
                },
              ],
            },
          },
          {
            id: 502,
            name: "SQL 서술형 과제",
            submission_types: ["online_text_entry"],
            submission: {
              workflow_state: "submitted",
              attempt: 1,
              submitted_at: "2026-12-10T11:00:00Z",
              submission_type: "online_text_entry",
              body: "<p>제3정규형은 이행적 함수 종속을 제거합니다.</p>",
              attachments: [],
            },
          },
          {
            id: 77,
            name: "1주차 퀴즈",
            submission_types: ["online_quiz"],
            submission: { workflow_state: "graded", attempt: 1 },
          },
        ])}`,
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }
    if (url.origin === "https://khcanvas.khu.ac.kr" && url.pathname.includes("/files/")) {
      return new Response(null, { status: 302, headers: { location: "https://cdn.example.net/signed/erd.pdf" } });
    }
    if (url.origin === "https://cdn.example.net") {
      cdnRequests.push({ url: url.toString(), authHeader: headers.get("authorization") ?? headers.get("cookie") });
      return new Response(pdfPayload, { status: 200, headers: { "content-type": "application/pdf" } });
    }
    return new Response("not found", { status: 404 });
  };

  const client = new CanvasClient({
    getAuthHeaders: async () => ({ Authorization: "Bearer synthetic-secret-token" }),
    fetch: fakeFetch,
  });
  const { dir } = setupDir({ canvasClient: () => client, fetch: fakeFetch });

  // First sync: downloads attempt 1 PDF + online text Markdown.
  const r1 = await dir.syncSubmissions(COURSE_ID);
  assert.equal(r1.checked, 2);
  assert.equal(r1.downloaded, 2);
  assert.equal(r1.errors.length, 0);
  // Cross-origin CDN hop NEVER receives LMS auth headers.
  assert.equal(cdnRequests.length, 1);
  assert.equal(cdnRequests[0]!.authHeader, null);

  let listed = await dir.list(COURSE_ID);
  const sub1 = listed.files.find((f) => f.folderId === ASSIGN_1 && f.role === "submission")!;
  assert.equal(sub1.name, "erd_v1.pdf");
  assert.equal(sub1.attempt, 1);
  assert.equal(sub1.archived, false);

  const textSub = listed.files.find((f) => f.folderId === ASSIGN_2 && f.role === "submission")!;
  assert.equal(textSub.name, "제출 내용.md");
  const textBytes = await dir.readFileBytes(COURSE_ID, textSub.id);
  assert.match(Buffer.from(textBytes.bytes).toString("utf8"), /이행적 함수 종속/);

  // Second sync with no LMS changes downloads nothing.
  const r2 = await dir.syncSubmissions(COURSE_ID);
  assert.equal(r2.downloaded, 0);

  // Resubmission (attempt 2): downloads v2 and preserves v1 as archived (never overwritten!).
  attemptNumber = 2;
  pdfPayload = "%PDF-1.4 attempt-2-final";
  const r3 = await dir.syncSubmissions(COURSE_ID);
  assert.equal(r3.downloaded, 1);
  listed = await dir.list(COURSE_ID);
  const erdSubs = listed.files.filter((f) => f.folderId === ASSIGN_1 && f.role === "submission");
  assert.equal(erdSubs.length, 2);
  assert.equal(erdSubs.find((f) => f.name === "erd_v1.pdf")?.archived, true);
  assert.equal(erdSubs.find((f) => f.name === "erd_v2.pdf")?.archived, false);
});

test("assignment directory feeds AssignmentSources, CourseWorkspace snapshots, and Submissions.prepareVaultFile", async () => {
  const { base, libraryRoot, manifest, dir } = setupDir();
  const srcFile = join(base, "schema.sql");
  writeFileSync(srcFile, "CREATE TABLE Course (id INT PRIMARY KEY);\n");
  const { entry } = await dir.importLocalFile({ courseId: COURSE_ID, folderId: ASSIGN_1, role: "reference", path: srcFile });
  await dir.upsertGenerated({
    courseId: COURSE_ID, folderId: ASSIGN_1, sourceKey: `draft:${ASSIGN_1}:html`,
    name: "과제 초안.html", title: "과제 초안 (HTML)", mediaType: "text/html", origin: "ai_draft",
    bytes: Buffer.from("<html><body><h1>ERD 초안</h1></body></html>", "utf8"),
  });

  // 1. AssignmentSources includes vault files cleanly (current assignment first, not marked required LMS instructions).
  const raw = await dir.raw(COURSE_ID);
  const sources = await assignmentSources(manifest, {
    asset: async () => new Uint8Array(),
    pdf: async () => [],
    notes: [],
    currentAssignmentId: ASSIGN_1,
    assignmentFiles: raw.files.map((f) => ({
      id: f.id, folderId: f.folderId, folderTitle: raw.folders.get(f.folderId)?.title ?? "과제",
      role: f.role, archived: f.archived, name: f.name, title: f.title, mediaType: f.mediaType,
      bytes: async () => (await dir.readFileBytes(COURSE_ID, f.id)).bytes,
    })),
  });
  const sqlSource = sources.find((s) => s.title.includes("schema.sql"));
  assert.ok(sqlSource && sqlSource.status === "available");
  assert.match(sqlSource.title, /\[이 과제 · 참고·자료\]/);
  assert.equal(sqlSource.assignmentId, undefined);
  assert.match(sqlSource.text ?? "", /CREATE TABLE Course/);
  assert.ok(sources.some((s) => s.title.includes("과제 초안") && s.status === "available" && /ERD 초안/.test(s.text ?? "")));

  // 2. CourseWorkspace copies assignment files into `course/과제/<과제명>/<역할>/` and lists them in INDEX.md.
  const sessionsRoot = join(base, "sessions");
  const sessionId = randomUUID();
  const cwd = join(sessionsRoot, sessionId);
  mkdirSync(cwd, { recursive: true });
  const ws = new CourseWorkspaceService({
    root: join(base, "course-workspaces"),
    sessionsRoot,
    source: {
      accountKey: () => ACCT_A,
      manifest: async () => manifest,
      materials: async () => ({ manifest, entries: [] }),
    },
    getSession: () => ({
      appSessionId: sessionId, mode: "course", engine: "chat", courseId: COURSE_ID, workspaceKey: sessionId, status: "idle",
      title: "테스트 대화", createdAt: "2026-12-01T00:00:00Z", lastUsedAt: "2026-12-01T00:00:00Z",
    }),
    assignmentFiles: async (courseId) => (await dir.workspaceEntries(courseId)).map((e) => ({
      relativePath: e.relativePath, folderTitle: e.folderTitle, role: e.role, archived: e.archived,
      title: e.title, mediaType: e.mediaType, path: join(libraryRoot, e.storageKey), sha256: e.sha256,
    })),
  });
  const binding = await ws.prepare(sessionId, cwd);
  assert.ok(binding);
  const indexMd = readFileSync(join(cwd, "course", "INDEX.md"), "utf8");
  assert.match(indexMd, /## 과제별 파일/);
  assert.match(indexMd, /schema\.sql/);
  assert.ok(existsSync(join(cwd, "course", "과제", "ERD 실습 과제", "참고·자료", "schema.sql")));
  assert.ok(existsSync(join(cwd, "course", "과제", "ERD 실습 과제", "AI 초안", "과제 초안.html")));

  // 3. Submissions.prepareVaultFile uses the real display filename (not the content-addressed sha256 filename).
  const resolved = await dir.resolveStoredFile(COURSE_ID, entry.id);
  const submissions = new Submissions({
    root: join(base, "submissions"),
    accountKey: () => ACCT_A,
    manifest: async () => manifest,
    chooseFile: async () => undefined,
    http: () => ({
      request: async () => new Response(JSON.stringify({
        id: 501, name: "ERD 실습 과제", due_at: "2026-12-20T14:59:00Z", lock_at: null, unlock_at: null,
        submission_types: ["online_upload"], allowed_extensions: ["sql", "pdf"], locked_for_user: false, allowed_attempts: 3,
        submission: { workflow_state: "unsubmitted", attempt: null, submitted_at: null, attachments: [] },
      }), { status: 200 }),
    }),
  });
  const plan = await submissions.prepareVaultFile(COURSE_ID, ASSIGN_1, { path: resolved.path, fileName: resolved.entry.name, contentType: resolved.entry.mediaType });
  assert.ok(plan.planId);
  assert.equal(plan.fileName, "schema.sql");
  assert.equal(plan.problem, undefined);
});

test("moveFromDrive files a Drive move under the assignment folder of that name (or a new one), keeps submissions put", async () => {
  const { dir } = setupDir();
  const srcDir = mkdtempSync(join(tmpdir(), "khu-move-"));
  writeFileSync(join(srcDir, "팀플.pdf"), "%PDF-1.4 team");
  writeFileSync(join(srcDir, "조사.pdf"), "%PDF-1.4 research");
  const etc = await dir.importFromDrive({ courseId: COURSE_ID, folderTitle: "기타 과제", role: "reference", path: join(srcDir, "팀플.pdf"), name: "팀플.pdf" });
  const other = await dir.importFromDrive({ courseId: COURSE_ID, folderTitle: "기타 과제", role: "reference", path: join(srcDir, "조사.pdf"), name: "조사.pdf" });

  await dir.moveFromDrive(COURSE_ID, etc.id, "ERD 실습 과제", "reference");
  await dir.moveFromDrive(COURSE_ID, other.id, "중간 발표", "draft");
  const listed = await dir.list(COURSE_ID);
  const custom = listed.folders.find((f) => f.title === "중간 발표");
  assert.equal(custom?.kind, "custom");
  const files = await dir.workspaceEntries(COURSE_ID);
  const at = (id: string) => { const f = files.find((x) => x.id === id)!; return `${f.folderTitle}/${f.role}`; };
  assert.equal(at(etc.id), "ERD 실습 과제/reference");
  assert.equal(at(other.id), "중간 발표/draft");

  await assert.rejects(() => dir.moveFromDrive(COURSE_ID, etc.id, "ERD 실습 과제", "submission"), /제출물/);
  await assert.rejects(() => dir.moveFromDrive(COURSE_ID, randomUUID(), "ERD 실습 과제", "reference"), /찾지 못했습니다/);
});

test("moveFromDrive to another course moves the record there (bytes shared), keeps submissions and LMS-linked files put", async () => {
  const COURSE_2 = "11111111-1111-4111-8111-000000000002";
  const base = mkdtempSync(join(tmpdir(), "assign-cross-"));
  const libraryRoot = join(base, "library");
  const first = makeManifest();
  const second = CollectionManifest.parse(JSON.parse(JSON.stringify(makeManifest())
    .replaceAll(COURSE_ID, COURSE_2)
    .replaceAll("22222222-2222-4222-8222-00000000000", "22222222-2222-4222-8222-00000000001")
    .replaceAll("ERD 실습 과제", "기말 촬영 과제")));
  const changed: string[] = [];
  const dir = new AssignmentDirectory({
    root: join(base, "assignment-files"), libraryRoot, accountKey: () => ACCT_A, store: createDirectoryStore(libraryRoot),
    manifest: async (courseId) => (courseId === COURSE_ID ? first : courseId === COURSE_2 ? second : undefined),
    courses: async () => [{ id: COURSE_ID }, { id: COURSE_2 }],
    choosePaths: async () => undefined, show: async () => {}, onChanged: (c) => changed.push(c),
  });
  const srcDir = mkdtempSync(join(tmpdir(), "khu-cross-"));
  writeFileSync(join(srcDir, "촬영 일정.pdf"), "%PDF-1.4 shoot");
  writeFileSync(join(srcDir, "시안.pdf"), "%PDF-1.4 draft");
  const a = await dir.importFromDrive({ courseId: COURSE_ID, folderTitle: "기말고사자료", role: "reference", path: join(srcDir, "촬영 일정.pdf"), name: "촬영 일정.pdf" });
  const b = await dir.importFromDrive({ courseId: COURSE_ID, folderTitle: "기말고사자료", role: "reference", path: join(srcDir, "시안.pdf"), name: "시안.pdf" });
  changed.length = 0;

  await dir.moveFromDrive(COURSE_ID, a.id, "기말 촬영 과제", "reference", COURSE_2);
  await dir.moveFromDrive(COURSE_ID, b.id, "새 과제", "draft", COURSE_2);
  assert.deepEqual((await dir.workspaceEntries(COURSE_ID)).map((e) => e.id), []);
  const there = await dir.workspaceEntries(COURSE_2);
  const at = (fid: string) => { const f = there.find((x) => x.id === fid)!; return `${f.folderTitle}/${f.role}`; };
  assert.equal(at(a.id), "기말 촬영 과제/reference");
  assert.equal(at(b.id), "새 과제/draft");
  assert.equal((await dir.list(COURSE_2)).folders.find((f) => f.title === "새 과제")?.kind, "custom");
  const resolved = await dir.resolveStoredFile(COURSE_2, a.id);
  assert.equal(readFileSync(resolved.path, "utf8"), "%PDF-1.4 shoot", "the stored bytes still open from the new course");
  assert.ok(changed.includes(COURSE_ID) && changed.includes(COURSE_2));

  await assert.rejects(() => dir.moveFromDrive(COURSE_2, a.id, "ERD 실습 과제", "submission", COURSE_ID), /제출물/);
  await assert.rejects(() => dir.moveFromDrive(COURSE_ID, a.id, "기말 촬영 과제", "reference", COURSE_2), /찾지 못했습니다/);
});
