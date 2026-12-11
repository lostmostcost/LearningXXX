import assert from "node:assert/strict";
import test from "node:test";
import { draftFiles, Drafts, DraftError, MAX_FILE_BYTES } from "../src/drafts.ts";
import { Monitor } from "../src/monitor.ts";
import { setup, NOW } from "./fake-lms.ts";
import { GOOD } from "./fake-school.ts";

const refused = async (work: () => unknown, pattern: RegExp) => {
  await assert.rejects(async () => work(), (e: unknown) => e instanceof DraftError && pattern.test(e.message));
};

test("a draft is kept for an assignment the server has read, and is not sent anywhere by saving", async () => {
  const { monitor, drafts, sent } = setup();
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", text: "본문" }), /lms_collect_now/);
  await monitor.run("test");
  await refused(() => drafts.save({ courseId: "777", assignmentId: "99", text: "본문" }), /없습니다/);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10" }), /하나만/);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", text: "  " }), /비어/);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", file: { name: "noext", base64: "aGk=" } }), /확장자/);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", file: { name: "big.pdf", base64: Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64") } }), /20MB/);
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "첫 문단\n\n<둘째> 문단", note: "강의 14주차 근거" });
  assert.equal(d.course, "논리회로");
  assert.equal(d.assignment, "과제 1");
  assert.equal(drafts.get(d.id)?.text, "첫 문단\n\n<둘째> 문단");
  assert.deepEqual(sent, []);
  const [md] = draftFiles(drafts);
  assert.match(md!.text, /## 논리회로 · 과제 1/);
  assert.match(md!.text, /제출 전/);
  assert.match(md!.text, /> <둘째> 문단/);
});

test("a confirmed text draft goes in once, signed in with the owner's Canvas token, and is logged", async () => {
  const { monitor, drafts, sent, store } = setup();
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "첫 문단\n둘째 줄\n\n<b>셋째</b>" });
  const r = await drafts.submit(d.id);
  assert.equal(r.attempt, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0]!.auth, "Bearer owner-canvas-token");
  const body = new URLSearchParams(sent[0]!.body);
  assert.equal(body.get("submission[submission_type]"), "online_text_entry");
  assert.equal(body.get("submission[body]"), "<p>첫 문단<br>둘째 줄</p>\n<p>&lt;b&gt;셋째&lt;/b&gt;</p>");
  await refused(() => drafts.submit(d.id), /이미 제출했습니다/);
  assert.equal(sent.length, 1, "never twice");
  const change = store.changesSince(0, 10).at(-1)!;
  assert.equal(change.kind, "submitted");
  assert.equal(change.title, "과제 1");
  const [md, log] = draftFiles(drafts);
  assert.match(md!.text, /제출함/);
  assert.match(log!.text, /확인 제출 · 논리회로 · 과제 1 · 제출함 \(1번째\)/);
});

test("an assignment already handed in is not submitted again unless asked", async () => {
  const { monitor, drafts, sent } = setup({ attempt: 1 });
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "고친 본문" });
  await refused(() => drafts.submit(d.id), /이미 제출이 있습니다\(1번째/);
  assert.equal(sent.length, 0);
  assert.equal(drafts.log().length, 0, "a refusal before sending is not a failed submission");
  assert.equal((await drafts.submit(d.id, { resubmit: true })).attempt, 2);
});

test("a file draft is uploaded to the host Canvas names, without the sign-in", async () => {
  const { monitor, drafts, sent } = setup();
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", file: { name: "../보고서.pdf", base64: Buffer.from("%PDF-1").toString("base64") } });
  assert.equal(d.fileName, "보고서.pdf");
  await drafts.submit(d.id);
  assert.deepEqual(sent.map((s) => s.url), ["/api/v1/courses/777/assignments/10/submissions/self/files", "/up", "/api/v1/courses/777/assignments/10/submissions"]);
  assert.equal(sent[1]!.auth, null);
  assert.equal(new URLSearchParams(sent[2]!.body).get("submission[file_ids][]"), "9001");
});

test("a large file is kept in parts and sent whole; a Drive file is read by id or link", async () => {
  const big = new Uint8Array(2_500_000).fill(7);
  const asked: { id: string; max: number }[] = [];
  const { monitor, drafts, store, sent } = setup({
    driveFile: async (id, max) => { asked.push({ id, max }); return { name: "최종 보고서.pdf", mimeType: "application/pdf", bytes: big }; },
  });
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", file: { driveFileId: "https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing" } });
  assert.deepEqual(asked, [{ id: "1AbCdEfGhIjKlMnOp", max: MAX_FILE_BYTES }]);
  assert.equal(d.fileName, "최종 보고서.pdf");
  assert.equal(d.bytes, big.byteLength);
  assert.equal(store.getValue<{ base64?: string }>(`draft:${d.id}`)?.base64, undefined, "the bytes are not kept as base64");
  await drafts.submit(d.id);
  assert.equal(sent[1]!.body, `bytes:${big.byteLength}`);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", file: { driveFileId: "x y" } }), /드라이브 파일 ID/);
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", file: { name: "huge.pdf", base64: Buffer.alloc(2_000_001, 65).toString("base64") } }), /2MB/);
  const plain = setup();
  await plain.monitor.run("test");
  await refused(() => plain.drafts.save({ courseId: "777", assignmentId: "10", file: { driveFileId: "1AbCdEfGhIjKlMnOp" } }), /drive\/connect/);
});

test("a file draft saved before parts (base64 in the draft) is still sent", async () => {
  const { monitor, drafts, store, sent } = setup();
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", file: { name: "a.pdf", base64: Buffer.from("%PDF-1").toString("base64") } });
  store.deleteBytes(`draft:${d.id}`);
  store.setValue(`draft:${d.id}`, { base64: Buffer.from("%PDF-1.4").toString("base64"), contentType: "application/pdf" });
  await drafts.submit(d.id);
  assert.equal(sent[1]!.body, "bytes:8");
});

test("what the LMS does not accept is refused before anything is sent; a failure is logged", async () => {
  const closed = setup({ types: ["online_upload"] });
  await closed.monitor.run("test");
  const t = await closed.drafts.save({ courseId: "777", assignmentId: "10", text: "본문" });
  await refused(() => closed.drafts.submit(t.id), /텍스트 입력 제출을 받지 않습니다/);
  const late = setup({ lockAt: "2026-12-10T00:00:00Z" });
  await late.monitor.run("test");
  await refused(async () => late.drafts.submit((await late.drafts.save({ courseId: "777", assignmentId: "10", text: "x" })).id), /기간이 끝났습니다/);
  const broken = setup();
  await broken.monitor.run("test");
  broken.failSubmit();
  const b = await broken.drafts.save({ courseId: "777", assignmentId: "10", text: "x" });
  await refused(() => broken.drafts.submit(b.id), /500/);
  assert.equal(broken.drafts.log()[0]?.outcome, "실패");
  assert.equal(broken.drafts.list()[0]?.submitted, undefined, "a failed draft can be tried again");
});

test("concurrent submits of the same draft with resubmit=true only submit once", async () => {
  const { monitor, drafts, sent } = setup({ attempt: 1 });
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "재제출 초안" });
  const results = await Promise.allSettled([
    drafts.submit(d.id, { resubmit: true }),
    drafts.submit(d.id, { resubmit: true }),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.equal(results.filter((r) => r.status === "rejected").length, 1);
  assert.equal(sent.filter((s) => s.url.endsWith("/submissions")).length, 1, "only one submission POST went to Canvas");
});

test("a refused school login stops submissions too, without trying again", async () => {
  const { monitor, drafts, store, school } = setup();
  await monitor.run("test");
  const d = await drafts.save({ courseId: "777", assignmentId: "10", text: "x" });
  store.setValue("loginBlock", { fingerprint: "other", at: "x" });
  store.deleteValue("cookies");
  const m2 = new Monitor({ store, credentials: () => ({ schoolId: GOOD.schoolId, password: "wrong" }), fetch: school.fetch, now: () => new Date(NOW) });
  const d2 = new Drafts({ store, courses: () => store.courses(), withLms: (w) => m2.withLms(w), record: () => undefined, now: () => new Date(NOW) });
  await refused(() => d2.submit(d.id), /거절했습니다/);
  const posts = school.calls.filter((c) => c.startsWith("POST")).length;
  await refused(() => d2.submit(d.id), /멈춰 있습니다/);
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, posts);
});
