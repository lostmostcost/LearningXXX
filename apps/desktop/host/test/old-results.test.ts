import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, test } from "node:test";
import { CollectionManifest, Course } from "@learningxxx/contracts";
import { createDirectoryStore } from "@learningxxx/collector";
import { ArtifactWorkflows } from "../src/artifact-workflows.ts";
import { AssignmentDirectory } from "../src/assignment-directory.ts";
import { AssignmentWorkspaces } from "../src/assignment-workspaces.ts";
import { CourseKnowledgeService } from "../src/course-knowledge.ts";
import { courseFiles } from "../src/drive/course-files.ts";
import { SyncEngine, emptyState, type Inbound } from "../src/drive/sync-engine.ts";
import { MediaService } from "../src/media-service.ts";
import { MemoService } from "../src/memos.ts";
import { StudyNotes } from "../src/study-notes.ts";
import { FakeDrive } from "./fake-google-drive.ts";

/**
 * What earlier versions of the app made with Claude is the student's work.
 * Drive sync moves a file that is missing from the app's list to the Drive
 * trash, so every such file must stay in the list also after the app can no
 * longer make it. The files are written here as those versions left them on
 * disk; nothing in this test may call the code that made them.
 */
const roots: string[] = [];
afterEach(() => { for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true }); });

const ACCOUNT = "acct_synthetic01";
const id = (n: number) => `11111111-1111-4111-8111-${String(n).padStart(12, "0")}`;
const COURSE = id(1), WEEK = id(2), HOMEWORK = id(3), SLIDES = id(4), REC = id(5), AUDIO = id(6), TRANSCRIPT = id(7), DRAFT = id(8), VIDEO_JOB = id(9), SLIDE_JOB = id(10), KEPT_FILE = id(11);
const EXAM = "0123456789abcdef";
const sha = (data: string | Uint8Array) => createHash("sha256").update(data).digest("hex");
const AT = "2026-10-05T03:00:00Z";

function oldProfile(): string {
  const data = realpathSync(mkdtempSync(join(tmpdir(), "old-results-"))); roots.push(data);
  const put = (path: string, content: string | object) => { const file = join(data, path); mkdirSync(dirname(file), { recursive: true, mode: 0o700 }); writeFileSync(file, typeof content === "string" ? content : JSON.stringify(content)); };

  // A recording with its transcript, the app's 정리본, an imported 정리본, and what the lecture said about an exam.
  const audio = "synthetic original", audioSha = sha(audio);
  const asset = { schemaVersion: 1, id: AUDIO, courseId: COURSE, role: "original", source: { type: "recording", recordingId: REC }, title: "1강 녹음", mediaType: "audio/wav", bytes: audio.length, sha256: audioSha, storageKey: `media/originals/${audioSha}.wav`, createdAt: AT };
  put(asset.storageKey, audio);
  put(`media/accounts/${ACCOUNT}/catalog.json`, {
    assets: [asset], downloads: [], imports: [{ sha256: audioSha, transcriptId: TRANSCRIPT, docs: ["readable_app", "readable"], createdAt: AT }],
    mentions: [{ id: id(20), courseId: COURSE, assetId: AUDIO, kind: "exam", title: "중간고사", detail: "3장까지", transcriptId: TRANSCRIPT, startMs: 0, quote: "중간고사는 3장까지", confirmedAt: AT }],
  });
  put(`media/accounts/${ACCOUNT}/imports/${audioSha}/transcript.json`, { schemaVersion: 1, id: TRANSCRIPT, sourceAssetId: AUDIO, kind: "engine", engine: { name: "synthetic", version: "1" }, parametersHash: sha("p"), language: "ko", createdAt: AT, segments: [{ startMs: 0, endMs: 1000, text: "중간고사는 3장까지입니다." }] });
  put(`media/accounts/${ACCOUNT}/imports/${audioSha}/readable_app.txt`, "## 앱이 만든 정리본");
  put(`media/accounts/${ACCOUNT}/imports/${audioSha}/readable.txt`, "## 가져온 정리본");

  // Review and preview notes, the course summary, the student's memo.
  put(`study-notes/${ACCOUNT}/${COURSE}/${WEEK}.review.json`, { markdown: "# 복습 노트\n내용", generatedAt: AT });
  put(`study-notes/${ACCOUNT}/${COURSE}/${WEEK}.preview.json`, { markdown: "# 예습 노트\n내용", generatedAt: AT });
  put(`study-notes/${ACCOUNT}/${COURSE}/exam-${EXAM}.json`, { weekIds: [WEEK], markdown: "# 시험 대비 노트\n내용", generatedAt: AT });
  put(`course-knowledge/${ACCOUNT}/${COURSE}/course.md`, "# 합성 과목\n과목 정리 파일의 내용입니다.\n");
  put(`course-knowledge/${ACCOUNT}/${COURSE}/meta.json`, { generatedAt: AT, fingerprint: "old", meetings: [] });
  put(`memos/${ACCOUNT}/${COURSE}/${WEEK}.json`, { text: "내 메모", updatedAt: AT });

  // An assignment draft (HTML and PDF) and the chat session it belonged to, which no longer exists.
  const key = sha(`${ACCOUNT}\n${COURSE}\n${HOMEWORK}`), html = "<html><body>과제 초안</body></html>";
  put(`assignment-workspaces/${key}.json`, { account: ACCOUNT, courseId: COURSE, assignmentId: HOMEWORK, sessionId: id(30), past: [], versions: [{ id: DRAFT, createdAt: AT, hash: sha(html), pdf: true }], error: "" });
  put(`assignment-workspaces/${key}/${DRAFT}.html`, html);
  put(`assignment-workspaces/${key}/${DRAFT}.pdf`, "%PDF-1.7 synthetic");

  // A finished explanation video and slides.
  const job = (jobId: string, scope: object, title: string, files: Record<string, string>) => {
    const directory = join(data, "artifact-workflows/outputs", sha(ACCOUNT), sha(COURSE), jobId);
    for (const [kind, text] of Object.entries(files)) put(join("artifact-workflows/outputs", sha(ACCOUNT), sha(COURSE), jobId, `out.${kind}`), text);
    put(`artifact-workflows/index/${jobId}.json`, {
      id: jobId, scope, createdAt: AT, phase: "completed", error: "", files: Object.keys(files), account: ACCOUNT, directory,
      plan: { title, reviewedSourceIds: [], requirements: [], openQuestions: [], slides: [], scenes: [] },
      paths: Object.fromEntries(Object.entries(files).map(([kind, text]) => [kind, { relative: `out.${kind}`, sha256: sha(text) }])),
    });
  };
  job(VIDEO_JOB, { courseId: COURSE, kind: "video", weekId: WEEK }, "1주차 설명", { mp4: "synthetic video" });
  job(SLIDE_JOB, { courseId: COURSE, kind: "slides", assignmentId: SLIDES }, "발표", { pptx: "synthetic pptx", pdf: "synthetic slide pdf" });

  // A draft an earlier version already mirrored into the assignment folder.
  const stored = "synthetic stored draft";
  put(`library/originals/${sha(stored)}.docx`, stored);
  put(`assignment-files/${ACCOUNT}/${COURSE}.json`, { version: 1, folders: [], files: [{ id: KEPT_FILE, folderId: SLIDES, role: "draft", name: "대본 초안.docx", title: "대본 초안", mediaType: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", bytes: stored.length, sha256: sha(stored), storageKey: `originals/${sha(stored)}.docx`, origin: "ai_draft", createdAt: AT, updatedAt: AT }] });
  return data;
}

/** The stores as the app opens them, with nothing that could make a new result. */
function openStores(data: string) {
  const course = Course.parse({ id: COURSE, accountKey: ACCOUNT, termId: "t", sourceCourseId: "1", title: "합성 과목" });
  const item = (resourceId: string, title: string) => ({ resource: { id: resourceId, courseId: COURSE, weekId: WEEK, kind: "assignment", source: "lms", sourceId: resourceId, title, revision: 1, updatedAt: AT }, assets: [], assignment: { resourceId, dueAt: null, timezone: "Asia/Seoul", timezoneBasis: "assumed_asia_seoul", submissionTypes: [], url: "https://khcanvas.khu.ac.kr/x" }, body: "<p>합성 안내</p>" });
  const manifest = CollectionManifest.parse({
    schemaVersion: 1, course, weeks: [{ id: WEEK, courseId: COURSE, sourceWeekId: "a", label: "1주차", order: 0 }],
    revision: 1, syncRunId: id(40), generatedAt: AT, tombstones: [], items: [item(HOMEWORK, "보고서"), item(SLIDES, "발표 과제")],
  });
  const accountKey = () => ACCOUNT, read = async () => manifest;
  const never = async (): Promise<never> => { throw new Error("옛 결과를 읽을 때는 새로 만들지 않습니다"); };
  const media = new MediaService({
    dataRoot: data, accountKey, courses: async () => [course], originals: () => [],
    recordings: () => [{ schemaVersion: 1, id: REC, courseId: COURSE, weekId: WEEK, title: "1강 녹음", startedAt: AT, status: "finalized", durationMs: 1000, originalAssetId: AUDIO }],
    engine: { info: { name: "synthetic", version: "1" }, parameters: {}, transcribe: never }, videos: async () => [], video: () => { throw new Error("no video"); }, openOriginal: async () => {},
  });
  const libraryRoot = join(data, "library");
  const stores = {
    manifest: read, media,
    memos: new MemoService({ root: join(data, "memos"), accountKey, manifest: read, notes: async () => [], summary: async () => undefined, write: never }),
    study: new StudyNotes({ root: join(data, "study-notes"), accountKey, manifest: read, notes: async () => [], summary: async () => undefined, write: never }),
    knowledge: new CourseKnowledgeService({ root: join(data, "course-knowledge"), accountKey, sources: async () => undefined, write: never }),
    drafts: new AssignmentWorkspaces({ root: join(data, "assignment-workspaces"), sessionsRoot: join(data, "native-sessions"), accountKey, manifest: read, getSession: () => { throw new Error("no session"); }, createSession: () => { throw new Error("no session"); }, busy: () => false, sources: async () => [], generate: never, print: never, show: async () => {} }),
    artifacts: new ArtifactWorkflows({ root: join(data, "artifact-workflows"), accountKey, manifest: read, sources: async () => [], engine: () => { throw new Error("no engine"); }, beforeExport: never, show: async () => {} }),
    assignmentFiles: new AssignmentDirectory({ root: join(data, "assignment-files"), libraryRoot, accountKey, store: createDirectoryStore(libraryRoot), manifest: read, courses: async () => [{ id: COURSE }], choosePaths: async () => undefined, show: async () => {} }),
    externals: async () => [], learning: async () => undefined, syllabus: { get: async () => ({ course: undefined }) as never }, meetings: async () => [],
    storagePath: (key: string) => join(libraryRoot, key),
  };
  return { media, list: async () => (await courseFiles(stores, course, {}, { recordings: false, videos: false }))! };
}

/** Key → where the student finds it in the course folder. */
const EXPECTED: Record<string, string> = {
  [`transcript:${AUDIO}`]: "01 1주차/[녹음 전사] 1강 녹음.md",
  [`doc:${AUDIO}:readable_app`]: "01 1주차/[정리본] 1강 녹음.md",
  [`doc:${AUDIO}:readable`]: "01 1주차/[정리본] 1강 녹음 (가져온 정리본).md",
  [`mentions:${WEEK}`]: "01 1주차/강의에서 언급된 과제·시험.md",
  [`study:${WEEK}:review`]: "01 1주차/[정리본] 복습 노트.md",
  [`study:${WEEK}:preview`]: "01 1주차/[정리본] 예습 노트.md",
  [`study:exam:${EXAM}`]: "00 주차 없음/[정리본] 시험 대비 노트 (1주차).md",
  [`course:${COURSE}`]: "과목 정리.md",
  [`draft:${HOMEWORK}:html`]: "과제/보고서/AI 초안/과제 초안.html",
  [`draft:${HOMEWORK}:pdf`]: "과제/보고서/AI 초안/과제 초안.pdf",
  [`artifact:${VIDEO_JOB}:mp4`]: "01 1주차/[설명 영상] 1주차 설명.mp4",
  [`artifact:${SLIDE_JOB}:pptx`]: "과제/발표 과제/AI 초안/[발표 초안] 발표.pptx",
  [`artifact:${SLIDE_JOB}:pdf`]: "과제/발표 과제/AI 초안/[발표 초안] 발표.pdf",
  [`assignment:${KEPT_FILE}`]: "과제/발표 과제/AI 초안/대본 초안.docx",
};

test("results made by earlier versions stay in the list of course files, in the same place", async () => {
  const { media, list } = openStores(oldProfile());
  const { projection, sure } = await list();
  await media.stop();
  assert.equal(sure, true, "every part could be read");
  const found = new Map(projection.entries.map((e) => [e.key, [...e.folder.slice(2), e.name].join("/")]));
  for (const [key, path] of Object.entries(EXPECTED)) {
    assert.ok(found.has(key), `${key} is missing; sync would move it to the Drive trash`);
    assert.equal(found.get(key), path, key);
  }
  for (const e of projection.entries) { const c = e.content(); assert.ok(c.kind === "file" ? c.path : c.data.length, e.name); }
});

test("a restarted app sends old results to Drive once and never to the trash", async () => {
  const data = oldProfile(), drive = new FakeDrive(), state = emptyState("student@example.com", "tag");
  const inbound = new Proxy({}, { get: (_t, name) => name === "supported" || name === "supportedAssignment" ? () => true : () => { throw new Error(`unexpected ${String(name)}`); } }) as Inbound;
  const run = async () => {
    const { media, list } = openStores(data), { projection, sure } = await list();
    await media.stop();
    const engine = new SyncEngine({ drive, inbound, tmpDir: mkdtempSync(join(data, "sync-")), now: () => new Date(drive.clock), notice: () => undefined });
    await engine.run(state, { courses: [projection], certain: new Set(sure ? [COURSE] : []), keepRemote: new Set() }, async () => undefined);
  };
  await run();
  const sent = [...drive.files.values()].filter((f) => f.id !== "root");
  assert.ok(sent.length > Object.keys(EXPECTED).length);
  drive.calls.length = 0;
  await run();
  assert.deepEqual(drive.calls, [], "nothing sent, moved or trashed the second time");
  assert.deepEqual([...drive.files.values()].filter((f) => f.trashed).map((f) => f.name), []);
});
