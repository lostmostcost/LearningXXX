import assert from "node:assert/strict";
import test from "node:test";
import { draftFiles, Drafts, DraftError, MAX_FILE_BYTES } from "../src/drafts.ts";
import type { LmsSources } from "../src/lms.ts";
import { Monitor } from "../src/monitor.ts";
import { GOOD, fakeSchool } from "./fake-school.ts";
import { MemoryStore } from "./memory-store.ts";

const NOW = Date.parse("2026-12-11T03:00:00Z");

/** The school sign-in, plus the Canvas calls for handing in work and an upload host. */
function setup(options: { types?: string[]; attempt?: number; lockAt?: string } = {}) {
  const school = fakeSchool({ now: () => NOW });
  const assignment = {
    id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", lock_at: options.lockAt ?? null,
    submission_types: options.types ?? ["online_text_entry", "online_upload"], allowed_extensions: [] as string[],
    submission: { workflow_state: options.attempt ? "submitted" : "unsubmitted", attempt: options.attempt ?? null, submitted_at: options.attempt ? "2026-12-10T00:00:00Z" : null } as Record<string, unknown>,
  };
  const sent: { url: string; auth: string | null; body: string }[] = [];
  let failSubmit = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("authorization");
    if (url.host === "upload.example") {
      sent.push({ url: url.pathname, auth, body: "" });
      return Response.json({ id: 9001 }, { status: 201 });
    }
    if (url.pathname === "/api/v1/courses/777/assignments/10") return Response.json(assignment);
    if (url.pathname === "/api/v1/courses/777/assignments/10/submissions/self/files" && init?.method === "POST") {
      sent.push({ url: url.pathname, auth, body: String(init.body) });
      return Response.json({ upload_url: "https://upload.example/up", upload_params: { key: "k" } });
    }
    if (url.pathname === "/api/v1/courses/777/assignments/10/submissions" && init?.method === "POST") {
      sent.push({ url: url.pathname, auth, body: String(init.body) });
      if (failSubmit) return new Response("boom", { status: 500 });
      const attempt = Number(assignment.submission.attempt ?? 0) + 1;
      assignment.submission = { workflow_state: "submitted", attempt, submitted_at: new Date(NOW).toISOString() };
      return Response.json({ id: 1 });
    }
    return school.fetch(input, init);
  };
  const sources: LmsSources = {
    courses: async () => [{ id: 777, name: "논리회로" }],
    modules: async () => [],
    assignments: async () => [{ id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", submission: { workflow_state: "unsubmitted" } }],
    quizzes: async () => [],
    enrollments: async () => [],
    announcements: async () => [],
  };
  const store = new MemoryStore();
  const monitor = new Monitor({ store, credentials: () => ({ ...GOOD, canvasToken: "owner-canvas-token" }), fetch, now: () => new Date(NOW), sources: () => sources });
  const drafts = new Drafts({ store, courses: () => store.courses(), withLms: (w) => monitor.withLms(w), record: (c) => monitor.record(c), now: () => new Date(NOW) });
  return { monitor, drafts, store, sent, assignment, school, failSubmit: () => { failSubmit = true; } };
}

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
  await refused(() => drafts.save({ courseId: "777", assignmentId: "10", file: { name: "big.pdf", base64: Buffer.alloc(MAX_FILE_BYTES + 1).toString("base64") } }), /1MB/);
  const d = drafts.save({ courseId: "777", assignmentId: "10", text: "첫 문단\n\n<둘째> 문단", note: "강의 14주차 근거" });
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
  const d = drafts.save({ courseId: "777", assignmentId: "10", text: "첫 문단\n둘째 줄\n\n<b>셋째</b>" });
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
  const d = drafts.save({ courseId: "777", assignmentId: "10", text: "고친 본문" });
  await refused(() => drafts.submit(d.id), /이미 제출이 있습니다\(1번째/);
  assert.equal(sent.length, 0);
  assert.equal(drafts.log().length, 0, "a refusal before sending is not a failed submission");
  assert.equal((await drafts.submit(d.id, true)).attempt, 2);
});

test("a file draft is uploaded to the host Canvas names, without the sign-in", async () => {
  const { monitor, drafts, sent } = setup();
  await monitor.run("test");
  const d = drafts.save({ courseId: "777", assignmentId: "10", file: { name: "../보고서.pdf", base64: Buffer.from("%PDF-1").toString("base64") } });
  assert.equal(d.fileName, "보고서.pdf");
  await drafts.submit(d.id);
  assert.deepEqual(sent.map((s) => s.url), ["/api/v1/courses/777/assignments/10/submissions/self/files", "/up", "/api/v1/courses/777/assignments/10/submissions"]);
  assert.equal(sent[1]!.auth, null);
  assert.equal(new URLSearchParams(sent[2]!.body).get("submission[file_ids][]"), "9001");
});

test("what the LMS does not accept is refused before anything is sent; a failure is logged", async () => {
  const closed = setup({ types: ["online_upload"] });
  await closed.monitor.run("test");
  const t = closed.drafts.save({ courseId: "777", assignmentId: "10", text: "본문" });
  await refused(() => closed.drafts.submit(t.id), /텍스트 입력 제출을 받지 않습니다/);
  const late = setup({ lockAt: "2026-12-10T00:00:00Z" });
  await late.monitor.run("test");
  await refused(() => late.drafts.submit(late.drafts.save({ courseId: "777", assignmentId: "10", text: "x" }).id), /기간이 끝났습니다/);
  const broken = setup();
  await broken.monitor.run("test");
  broken.failSubmit();
  const b = broken.drafts.save({ courseId: "777", assignmentId: "10", text: "x" });
  await refused(() => broken.drafts.submit(b.id), /500/);
  assert.equal(broken.drafts.log()[0]?.outcome, "실패");
  assert.equal(broken.drafts.list()[0]?.submitted, undefined, "a failed draft can be tried again");
});

test("a refused school login stops submissions too, without trying again", async () => {
  const { monitor, drafts, store, school } = setup();
  await monitor.run("test");
  const d = drafts.save({ courseId: "777", assignmentId: "10", text: "x" });
  store.setValue("loginBlock", { fingerprint: "other", at: "x" });
  store.deleteValue("cookies");
  const m2 = new Monitor({ store, credentials: () => ({ schoolId: GOOD.schoolId, password: "wrong" }), fetch: school.fetch, now: () => new Date(NOW) });
  const d2 = new Drafts({ store, courses: () => store.courses(), withLms: (w) => m2.withLms(w), record: () => undefined, now: () => new Date(NOW) });
  await refused(() => d2.submit(d.id), /거절했습니다/);
  const posts = school.calls.filter((c) => c.startsWith("POST")).length;
  await refused(() => d2.submit(d.id), /멈춰 있습니다/);
  assert.equal(school.calls.filter((c) => c.startsWith("POST")).length, posts);
});
