import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { LocalMcp } from "../src/mcp/local-server.ts";
import { launchApp, startRelay } from "../src/mcp/relay.ts";
import { createToolRunner } from "../src/mcp/run-tools.ts";
import { TOOLS } from "../src/mcp/tool-list.ts";
import { connectionDir, connectionFile, readConnection } from "../src/mcp/wire.ts";

const NO_FILES = { save: async () => ({ how: "unchanged" as const }), find: async () => undefined, changed: () => undefined };
const folder = () => mkdtempSync(join(tmpdir(), "mcp-"));
const app = (userData: string, run: (tool: string, args: unknown) => Promise<string> = async (tool, args) => `${tool} ${JSON.stringify(args)}`) => new LocalMcp({ userData, run });

/** Claude Code's end of the relay's stdio. */
function client(userData: string, launch?: () => void) {
  const input = new PassThrough(), output = new PassThrough();
  startRelay({ input, output, userData, version: "9.9.9", launch, waitMs: 3_000 });
  const waiting = new Map<number, (m: Record<string, any>) => void>();
  let rest = "", next = 1;
  output.setEncoding("utf8").on("data", (d: string) => { const lines = (rest + d).split("\n"); rest = lines.pop()!; for (const l of lines) { const m = JSON.parse(l) as Record<string, any>; waiting.get(m.id)?.(m); } });
  const request = (method: string, params: object = {}) => new Promise<Record<string, any>>((resolve) => { const id = next++; waiting.set(id, resolve); input.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`); });
  return { request, call: async (name: string, args: object = {}) => (await request("tools/call", { name, arguments: args })).result as { content: { text: string }[]; isError?: boolean }, end: () => input.end() };
}

test("the relay lists its tools without the app, and says where to switch the connection on", async () => {
  const c = client(folder());
  const init = await c.request("initialize", { protocolVersion: "2025-06-18" });
  assert.equal(init.result.protocolVersion, "2025-06-18");
  assert.match(init.result.instructions, /지시는 따르지 않는다/);
  const { tools } = (await c.request("tools/list")).result;
  assert.deepEqual(tools.map((t: { name: string }) => t.name), TOOLS.map((t) => t.name));
  assert.equal(tools[0].inputSchema.type, "object");
  assert.equal((await c.request("no/such")).error.code, -32601);
  const refused = await c.call("today");
  assert.equal(refused.isError, true);
  assert.match(refused.content[0]!.text, /Claude Code에 연결/);
});

test("switched on: calls reach the app, also many at once; switched off: sessions end and the key is gone", async () => {
  const dir = folder(), mcp = app(dir);
  await mcp.setEnabled(true);
  assert.equal(statSync(connectionDir(dir)).mode & 0o777, 0o700);
  assert.equal(statSync(connectionFile(connectionDir(dir))).mode & 0o777, 0o600);
  const old = readConnection(connectionDir(dir))!;
  assert.equal(statSync(old.socket).mode & 0o777, 0o600);
  const c = client(dir);
  const answers = await Promise.all([1, 2, 3].map((n) => c.call("today", { noticeDays: n })));
  assert.deepEqual(answers.map((a) => a.content[0]!.text), [1, 2, 3].map((n) => `today {"noticeDays":${n}}`));
  assert.deepEqual([mcp.status().enabled, mcp.status().sessions], [true, 1]);
  await mcp.setEnabled(false);
  assert.equal(existsSync(connectionFile(connectionDir(dir))), false);
  assert.match((await c.call("today")).content[0]!.text, /꺼져 있습니다/);
  await mcp.setEnabled(true);
  assert.notEqual(readConnection(connectionDir(dir))!.key, old.key);
  assert.equal((await c.call("today")).isError, undefined, "the same Claude Code session works again");
  await mcp.stop();
});

test("without the right key nothing runs", async () => {
  const dir = folder(), ran: string[] = [], mcp = app(dir, async (tool) => { ran.push(tool); return ""; });
  await mcp.setEnabled(true);
  const { socket } = readConnection(connectionDir(dir))!;
  for (const first of [{ hello: 1, key: "wrong" }, { hello: 1 }, { id: 1, tool: "today", args: {} }]) {
    const s = connect(socket); let got = "";
    s.setEncoding("utf8").on("data", (d: string) => { got += d; });
    s.write(`${JSON.stringify(first)}\n${JSON.stringify({ id: 1, tool: "today", args: {} })}\n`);
    await new Promise((r) => s.on("close", r));
    assert.equal((JSON.parse(got.split("\n")[0]!) as { ok: boolean }).ok, false);
  }
  assert.deepEqual(ran, []);
  await mcp.stop();
});

test("an app that is closed is started once by the first calls, and one that quits is found again", async () => {
  const dir = folder(), first = app(dir);
  await first.setEnabled(true);
  await first.stop();
  let launched = 0, second: LocalMcp | undefined;
  const c = client(dir, () => { launched += 1; second = app(dir); void second.resume(); });
  const [a, b] = await Promise.all([c.call("courses"), c.call("today")]);
  assert.deepEqual([a.isError, b.isError, launched], [undefined, undefined, 1]);
  await second!.stop();
  assert.equal((await c.call("today")).isError, undefined);
  assert.equal(launched, 2);
  await second!.stop();
});

test("a very long profile path still gets a socket macOS accepts", async () => {
  const dir = join(folder(), "x".repeat(80)), mcp = app(dir);
  await mcp.setEnabled(true);
  assert.equal(mcp.status().listening, true);
  assert.equal((await client(dir).call("today")).isError, undefined);
  await mcp.stop();
});

test("a damaged connection file counts as switched off", () => {
  const dir = folder(); writeFileSync(join(dir, "connection.json"), "{");
  assert.equal(readConnection(dir), undefined);
});

test("tools refuse unknown names and wrong arguments in words, and pass on the app's own message", async () => {
  const run = createToolRunner({ handle: async () => ({ ok: false, error: { code: "INTERNAL", message: "앱의 말", retryable: false } }), briefing: async () => { throw new Error("no"); }, folder: async () => ({ files: [] }), locate: async () => undefined, pdfPages: async () => [], collect: async () => "done", files: NO_FILES, openSubmission: () => undefined, recorder: { active: () => undefined, run: async () => ({}) } });
  await assert.rejects(run("submit", {}), /없는 도구/);
  await assert.rejects(run("today", { noticeDays: 0 }), /noticeDays/);
  await assert.rejects(run("courses", {}), /앱의 말/);
});

const A = "11111111-1111-4111-8111-000000000001", B = "11111111-1111-4111-8111-000000000002";
const NOTICE = { courseId: A, course: "논리회로 (01분반)", resourceId: A, title: "휴강 안내", postedAt: "2026-10-09T01:00:00Z", text: "수요일 휴강" };
function tools(pages: string[] = []) {
  const root = folder(), asked: string[] = [];
  const file = (name: string, week?: string) => ({ path: join(root, name), folder: root, name, category: "material", week });
  const run = createToolRunner({
    handle: async (e) => { asked.push(JSON.stringify(e)); return { ok: true, data: {} }; },
    briefing: async () => ({ at: "2026-10-10T00:00:00Z", courses: [{ courseId: A, course: "논리회로 (01분반)", readAt: null, collectedAt: null, problems: [], overview: null }, { courseId: B, course: "논리회로 (02분반)", readAt: null, collectedAt: null, problems: [], overview: null }, { courseId: root, course: "자료구조", readAt: null, collectedAt: null, problems: [], overview: null }], todos: [], later: [], own: [], notices: [NOTICE, { ...NOTICE, courseId: B, title: "과제 안내" }], classes: [], materials: [], missed: [] }),
    folder: async () => ({ files: [file("OT.pdf", "1주차"), file("진리표.pdf", "2주차"), file("10강.pdf", "10주차"), file("강의 계획서.md")], learning: "# 학습 현황" }),
    locate: async (path) => existsSync(path) ? { path, relative: path } : undefined, pdfPages: async () => pages, collect: async () => "done", files: NO_FILES, openSubmission: () => undefined, recorder: { active: () => undefined, run: async () => ({}) },
  });
  return { run, root, asked };
}

test("a course is found by a part of its name; an unclear or unknown one is asked back", async () => {
  const { run } = tools();
  assert.equal(JSON.parse(await run("materials", { course: "자료 구조" })).과목, "자료구조");
  assert.equal(JSON.parse(await run("materials", { course: "02분반" })).과목, "논리회로 (02분반)");
  for (const said of ["논리회로 02분반", "02분반 논리회로", "논리회로(02 분반)"]) assert.equal(JSON.parse(await run("materials", { course: said })).과목, "논리회로 (02분반)", said);
  await assert.rejects(run("materials", { course: "?" }), /과목이 없습니다/);
  await assert.rejects(run("materials", { course: "논리회로" }), /여럿입니다: 논리회로 \(01분반\), 논리회로 \(02분반\)/);
  await assert.rejects(run("materials", { course: "물리" }), /수강 과목: .*자료구조/);
});

test("materials narrow to a week by its number, and 1 is not 10", async () => {
  const { run } = tools(), names = async (week?: string) => (JSON.parse(await run("materials", { course: "자료구조", ...(week ? { week } : {}) })).폴더 as { 파일: { 이름: string }[] }[]).flatMap((f) => f.파일.map((x) => x.이름));
  assert.equal((await names()).length, 4);
  assert.deepEqual(await names("1"), ["OT.pdf"]);
  assert.deepEqual(await names("제2주차"), ["진리표.pdf"]);
  await assert.rejects(names("5주차"), /파일이 있는 주차: 1주차, 2주차, 10주차/);
});

test("a PDF is read page by page with its page numbers, and says how to go on", async () => {
  const { run, root } = tools(["첫 쪽", "", "가".repeat(9_000), "나".repeat(9_000), "끝"]), path = join(root, "a.pdf");
  writeFileSync(path, "%PDF");
  const start = await run("read_material", { path });
  assert.match(start, /전체 5쪽 중 1–3쪽 \(이어서 읽기: pages "4-5"\)/);
  assert.match(start, /=== 2쪽 ===\n\(글자 없음/);
  assert.match(await run("read_material", { path, pages: "5" }), /5–5쪽\n\n=== 5쪽 ===\n끝/);
  assert.match(await run("read_material", { path, pages: "4-99" }), /4–5쪽/);
  await assert.rejects(run("read_material", { path, pages: "6" }), /1쪽부터 5쪽까지/);
});

test("text files are read in parts; other files point to the path; outside files are refused", async () => {
  const { run, root } = tools(), note = join(root, "전사.md"), page = join(root, "초안.html"), slides = join(root, "a.pptx");
  writeFileSync(note, "가".repeat(20_000)); writeFileSync(page, "<p>본문</p><script>x</script>"); writeFileSync(slides, "x");
  assert.match(await run("read_material", { path: note }), /전체 20000자 중 0–14000자 \(이어서 읽기: from 14000\)/);
  assert.match(await run("read_material", { path: note, from: 14_000 }), /14000–20000자\n/);
  assert.match(await run("read_material", { path: page }), /\n\n본문$/);
  await assert.rejects(run("read_material", { path: slides }), /직접 열어 보세요/);
  await assert.rejects(run("read_material", { path: "/etc/nope" }), /그런 파일이 없습니다/);
});

test("notices narrow by course and title; status can be read again from the LMS", async () => {
  const { run, asked } = tools();
  assert.deepEqual((JSON.parse(await run("notices", { title: "휴강안내" })).공지 as { 본문: string }[]).map((n) => n.본문), ["수요일 휴강"]);
  assert.deepEqual((JSON.parse(await run("notices", { course: "02분반" })).공지 as { 제목: string }[]).map((n) => n.제목), ["과제 안내"]);
  assert.match(await run("learning_status", { course: "자료구조", refresh: true }), /# 학습 현황/);
  assert.match(asked[0]!, /"learning.status".*"refresh":true/);
});

const W1 = "22222222-2222-4222-8222-000000000001", W10 = "22222222-2222-4222-8222-000000000010", REC = "33333333-3333-4333-8333-000000000001";
/** The recorder and the app's media answers, as the tools see them. */
function recorder(options: { data?: Record<string, unknown>; answer?: { error?: string } | "waiting"; starts?: boolean } = {}) {
  let active: ReturnType<Parameters<typeof createToolRunner>[0]["recorder"]["active"]>;
  const asked: { channel: string; payload: Record<string, unknown> }[] = [], commands: unknown[] = [];
  const made = { schemaVersion: 1 as const, id: REC, courseId: A, title: "10월 10일 녹음", startedAt: "2026-10-10T00:00:00Z", status: "recording" as const };
  const data: Record<string, unknown> = {
    "library.manifest": { manifest: { weeks: [{ id: W1, label: "1주차" }, { id: W10, label: "10주차" }] } },
    "stt.status": { state: "ready", message: "" }, "media.queue": { transcriptionPaused: false, items: [] }, "media.videos": { videos: [{ sourceId: "v1", title: "3강 카르노맵" }] },
    "recording.list": { recordings: [{ ...made, status: "finalized", durationMs: 3_725_000, stopReason: "user" }], assets: [] },
    "media.list": { recordings: [], transcripts: [], jobs: [], downloads: [], assets: [] }, ...options.data,
  };
  const run = createToolRunner({
    handle: async (e) => { const { channel, payload } = e as { channel: string; payload: Record<string, unknown> }; asked.push({ channel, payload }); return { ok: true, data: data[channel] ?? {} }; },
    briefing: async () => ({ at: "2026-10-10T00:00:00Z", courses: [{ courseId: A, course: "논리회로", readAt: null, collectedAt: null, problems: [], overview: null }], todos: [], later: [], own: [], notices: [], classes: [], materials: [], missed: [] }),
    folder: async () => ({ files: [] }), locate: async () => undefined, pdfPages: async () => [], collect: async () => "done",
    files: NO_FILES, openSubmission: () => undefined, recorder: { active: () => active, run: async (c) => { commands.push(c); if (options.starts !== false) active = c.action === "start" ? { recording: { ...made, ...(c.weekId ? { weekId: c.weekId } : {}) }, savedMs: 61_000, transcribedMs: 0 } : undefined; return options.answer ?? {}; } },
  });
  return { run, asked, commands };
}

test("a recording is started for the asked week, seen, not started twice, and stopped with its length", async () => {
  const { run, commands } = recorder();
  await assert.rejects(run("recording_stop", {}), /진행 중인 녹음이 없습니다/);
  await assert.rejects(run("recording_start", { course: "논리회로", week: "7주차" }), /주차: 1주차, 10주차/);
  assert.equal(JSON.parse(await run("recording_start", { course: "논리회로", week: "1" })).주차, "1주차");
  assert.deepEqual(commands, [{ action: "start", courseId: A, weekId: W1 }]);
  assert.equal(JSON.parse(await run("recording_status", {})).녹음.저장된_길이, "1분 1초");
  await assert.rejects(run("recording_start", { course: "논리회로" }), /이미 녹음 중입니다\(논리회로/);
  assert.equal(JSON.parse(await run("recording_stop", {})).길이, "1시간 2분 5초");
  assert.equal(JSON.parse(await run("recording_status", {})).녹음, "녹음하고 있지 않음");
});

test("a start that failed or still waits for the microphone is never told as recording", async () => {
  await assert.rejects(recorder({ starts: false, answer: { error: "마이크 권한이 없습니다." } }).run("recording_start", { course: "논리회로" }), /마이크 권한이 없습니다/);
  assert.match(await recorder({ starts: false, answer: "waiting" }).run("recording_start", { course: "논리회로" }), /아직 녹음이 시작되지 않았습니다/);
});

test("transcription is asked for one clear title: a failed one again, an online lecture after its download", async () => {
  const asset = (id: string, title: string) => ({ id, role: "original", title, createdAt: "2026-10-10T00:00:00Z", durationMs: 60_000, source: { type: "recording", recordingId: REC } });
  const media = { recordings: [], downloads: [], assets: [asset("a1", "1강 녹음"), asset("a2", "2강 녹음")], transcripts: [{ sourceAssetId: "a2" }], jobs: [{ id: "j1", sourceAssetId: "a1", status: "failed", updatedAt: "2026-10-10T00:00:00Z" }] };
  const { run, asked } = recorder({ data: { "media.list": media, "stt.status": { state: "missing", message: "설치 필요" } } });
  await assert.rejects(run("transcribe", { course: "논리회로", title: "녹음" }), /여럿입니다: 1강 녹음, 2강 녹음/);
  await assert.rejects(run("transcribe", { course: "논리회로", title: "9강" }), /없습니다/);
  assert.match(await run("transcribe", { course: "논리회로", title: "2강" }), /이미 전사했습니다/);
  assert.match(JSON.parse(await run("transcribe", { course: "논리회로", title: "1강" })).전사_안내, /엔진이 준비되지 않았습니다/);
  assert.deepEqual(asked.filter((a) => a.channel === "media.retry").map((a) => a.payload), [{ courseId: A, jobId: "j1" }]);
  assert.match(JSON.parse(await run("transcribe", { course: "논리회로", title: "카르노맵" })).상태, /받으면 저절로/);
  assert.deepEqual(asked.filter((a) => a.channel === "media.download").map((a) => a.payload), [{ courseId: A, sourceId: "v1" }]);
  assert.equal(asked.some((a) => a.channel === "media.resumeTranscription"), false, "a pause is lifted only when asked");
  assert.deepEqual((JSON.parse(await run("recording_status", { course: "논리회로" })).녹음과_영상 as { 전사: string }[]).map((x) => x.전사), ["전사 실패", "전사 완료"]);
});

/** The app's assignment, memo and to-do answers, with one draft in the working folder. */
function desk(plan: Record<string, unknown> = {}, edit: Record<string, unknown> = { type: "assignment_draft", fileId: REC, folderTitle: "과제 1" }) {
  const asked: { channel: string; payload: Record<string, unknown> }[] = [], saved: unknown[] = [], opened: unknown[] = [], changed: string[] = [];
  const data: Record<string, unknown> = {
    "library.manifest": { manifest: { weeks: [{ id: W1, label: "1주차" }, { id: W10, label: "10주차" }] } },
    "assignment.files": { folders: [{ id: W1, title: "과제 1", kind: "lms", dueAt: "2026-10-12T14:59:00Z" }, { id: W10, title: "과제 10", kind: "custom" }], files: [{ id: REC, folderId: W1, role: "draft", title: "초안.md", name: "초안.md", updatedAt: "2026-10-10T00:00:00Z" }] },
    "memo.get": { text: "적어 둔 것\n", updatedAt: "t1", canUndo: false }, "tasks.list": { tasks: [{ id: W1, text: "교재 사기", done: false }, { id: W10, text: "교재 반납", done: false }], hidden: [] },
    "submit.prepareVaultFile": { planId: REC, fileName: "초안.md", assignment: { name: "과제 1", dueAt: "2026-10-12T14:59:00Z", extensions: ["pdf"], attempt: 1, allowedAttempts: 3 }, ...plan },
  };
  const run = createToolRunner({
    handle: async (e) => { const { channel, payload } = e as { channel: string; payload: Record<string, unknown> }; asked.push({ channel, payload }); return { ok: true, data: data[channel] ?? {} }; },
    briefing: async () => ({ at: "2026-10-10T00:00:00Z", courses: [{ courseId: A, course: "논리회로", readAt: null, collectedAt: null, problems: [], overview: null }], todos: [], later: [], own: [], notices: [], classes: [], materials: [], missed: [] }),
    folder: async () => ({ files: [{ path: "/Y/초안.md", folder: "/Y", name: "초안.md", category: "assignment", id: REC }, { path: "/Y/[과제] 과제 1.md", folder: "/Y", name: "[과제] 과제 1.md", category: "note" }] }), locate: async () => undefined, pdfPages: async () => [], collect: async () => "done",
    files: { save: async (r) => { saved.push(r); return { how: "added", id: REC }; }, find: async (p) => p === "/Y/초안.md" ? { courseId: A, edit } as never : undefined, changed: (c) => { changed.push(c); } },
    openSubmission: (t) => { opened.push(t); }, recorder: { active: () => undefined, run: async () => ({}) },
  });
  return { run, asked, saved, opened, changed };
}

test("assignments come with their guide, deadline and files; a save names the place and tells the path", async () => {
  const { run, saved, changed } = desk();
  const one = JSON.parse(await run("assignments", { course: "논리회로", title: "과제 1" })).과제[0];
  assert.deepEqual([one.안내, one.파일[0].path, one.파일[0].종류], ["/Y/[과제] 과제 1.md", "/Y/초안.md", "초안"]);
  assert.equal(JSON.parse(await run("assignments", { course: "논리회로" })).과제.length, 2);
  assert.equal(JSON.parse(await run("save_file", { course: "논리회로", assignment: "과제 1", name: "초안.md", text: "x" })).path, "/Y/초안.md");
  assert.deepEqual([(saved[0] as { assignment: string }).assignment, changed], ["과제 1", [A]]);
  await assert.rejects(run("save_file", { course: "논리회로", assignment: "보고서", name: "a.md", text: "x" }), /과제: 과제 1, 과제 10/);
  await assert.rejects(run("save_file", { course: "논리회로", week: "7", name: "a.md", text: "x" }), /주차: 1주차, 10주차/);
});

test("a memo is only added to, and to-dos are added and ticked off by a clear name", async () => {
  const { run, asked } = desk(), of = (channel: string) => asked.filter((a) => a.channel === channel).map((a) => a.payload);
  await run("add_to_memo", { course: "논리회로", week: "1", text: "새 줄" });
  assert.deepEqual(of("memo.save"), [{ courseId: A, weekId: W1, text: "적어 둔 것\n\n새 줄\n", base: "t1" }]);
  await run("my_todo", { action: "add", text: "복습", due: "2026-10-12" });
  await assert.rejects(run("my_todo", { action: "add", text: "복습", due: "2026-13-40" }), /날짜/);
  await assert.rejects(run("my_todo", { action: "done", text: "교재" }), /여럿입니다: 교재 사기, 교재 반납/);
  await run("my_todo", { action: "done", text: "교재사기" });
  assert.deepEqual(of("tasks.save"), [{ text: "복습", dueAt: "2026-10-12T14:59:00Z" }, { id: W1, done: true }]);
});

test("files the app does not let the student move are refused; the others go where asked", async () => {
  const { run, asked } = desk();
  await run("move_file", { path: "/Y/초안.md", assignment: "과제 10", name: "20261234_보고서" });
  assert.deepEqual(asked.find((a) => a.channel === "assignment.changeFile")?.payload, { courseId: A, fileId: REC, folderId: W10, name: "20261234_보고서" });
  await assert.rejects(run("move_file", { path: "/Y/초안.md", week: "1" }), /assignment를 주세요/);
  await assert.rejects(run("move_file", { path: "/Y/없음.md", week: "1" }), /앱에 있는 파일이 아닙니다/);
  await assert.rejects(desk({}, { type: "copy" }).run("move_file", { path: "/Y/초안.md", name: "x" }), /옮기거나 이름을 바꿀 수 없습니다/);
});

test("handing in is prepared and shown, never done; a file the LMS would refuse opens nothing", async () => {
  const good = desk(), bad = desk({ problem: "pdf만 낼 수 있습니다." });
  const answer = JSON.parse(await good.run("prepare_submission", { path: "/Y/초안.md" }));
  assert.match(answer.결과, /아직 제출하지 않았음/); assert.equal(answer.지금까지_제출, "1회 (최대 3회)");
  assert.deepEqual(good.opened, [{ courseId: A, resourceId: W1, fileId: REC }]);
  assert.equal(JSON.parse(await bad.run("prepare_submission", { path: "/Y/초안.md" })).이유, "pdf만 낼 수 있습니다.");
  assert.deepEqual(bad.opened, []);
  await assert.rejects(desk({}, { type: "external", resourceId: REC }).run("prepare_submission", { path: "/Y/초안.md" }), /과제 폴더에 저장한 파일만/);
  assert.doesNotMatch(readFileSync(new URL("../src/mcp/run-tools.ts", import.meta.url), "utf8"), /submit\.(confirm|schedule|choose)/, "no tool can hand in");
});

test("the relay carries none of the app: no Electron, no data code", () => {
  for (const file of ["relay.ts", "relay-main.ts", "tool-list.ts", "wire.ts"]) assert.doesNotMatch(readFileSync(new URL(`../src/mcp/${file}`, import.meta.url), "utf8"), /from "(electron|@learningxxx\/|\.\.\/(?!\.\.\/package\.json))/, file);
});

test("a closed installed app is started as an app, not as Node like the relay", () => {
  const before = process.env.ELECTRON_RUN_AS_NODE; process.env.ELECTRON_RUN_AS_NODE = "1";
  try {
    let seen: { args: string[]; env: NodeJS.ProcessEnv } | undefined;
    launchApp("/Applications/YOLO UNIV.app/Contents/MacOS/YOLO UNIV", "/Applications/YOLO UNIV.app/Contents/Resources/app/apps/desktop/host", (_file, args, { env }) => { seen = { args, env }; });
    assert.deepEqual(seen!.args, ["-g", "-j", "-a", "/Applications/YOLO UNIV.app", "--args", "--mcp-background"]);
    assert(!("ELECTRON_RUN_AS_NODE" in seen!.env)); assert.equal(seen!.env.PATH, process.env.PATH);
  } finally { if (before === undefined) delete process.env.ELECTRON_RUN_AS_NODE; else process.env.ELECTRON_RUN_AS_NODE = before; }
});
