import assert from "node:assert/strict";
import { chmod, lstat, mkdir, mkdtemp, readFile, realpath, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ChatMaterialCopies, OldChats } from "../src/old-chats.ts";

const id = (n: number) => `33333333-3333-4333-8333-${String(n).padStart(12, "0")}`;
const COURSE = "11111111-1111-4111-8111-000000000001";

/** A profile as an earlier version left it: conversations, one of them with files, and records of other kinds. */
async function profile() {
  const dataRoot = await realpath(await mkdtemp(join(tmpdir(), "old-chats-")));
  const session = (n: number, more: object) => ({ appSessionId: id(n), mode: "independent", engine: "chat", workspaceKey: `native-sessions/${id(n)}`, title: `대화 ${n}`,
    createdAt: "2026-10-01T00:00:00Z", lastUsedAt: `2026-10-0${n}T00:00:00Z`, status: "idle", ...more });
  await writeFile(join(dataRoot, "app-state.json"), JSON.stringify({ schemaVersion: 1, sessions: [
    session(1, { mode: "course", courseId: COURSE, title: "진리표 질문" }), session(2, { archivedAt: "2026-10-03T00:00:00Z", aFieldOfItsTime: { x: 1 } }),
    session(3, {}), session(4, { engine: "structured" }), session(5, { title: undefined }), "not a session",
  ] }));
  const chat = async (n: number, messages: unknown) => {
    await mkdir(join(dataRoot, "native-sessions", id(n)), { recursive: true });
    await writeFile(join(dataRoot, "native-sessions", id(n), ".chat-ui.json"), typeof messages === "string" ? messages : JSON.stringify({ messages }));
  };
  const said = (role: string, text: string, tools: unknown = []) => ({ id: "m", role, text, tools, extra: true });
  await chat(1, [said("user", "진리표가 뭐야?"), said("assistant", ""), said("system", "세션 시작"), said("assistant", "입력과 출력을 모두 적은 표입니다.", [{ name: "Write", input: JSON.stringify({ file_path: "정리.md" }) }])]);
  await writeFile(join(dataRoot, "native-sessions", id(1), "정리.md"), "# 진리표");
  await chat(2, [said("user", "보관한 대화")]);
  await chat(3, []); await chat(4, [said("user", "더 오래된 방식")]);
  const opened: string[] = [], revealed: string[] = [];
  const chats = new OldChats({ dataRoot, courseTitle: async (c) => c === COURSE ? "디지털 논리" : undefined, openPath: async (p) => { opened.push(p); return ""; }, reveal: (p) => { revealed.push(p); } });
  return { dataRoot, chats, chat, opened, revealed };
}

test("conversations held in the app stay readable with the files they made", async () => {
  const p = await profile();
  const before = await readFile(join(p.dataRoot, "app-state.json"), "utf8");
  assert.deepEqual((await p.chats.list()).chats, [
    { id: id(2), title: "대화 2", lastUsedAt: "2026-10-02T00:00:00Z" },
    { id: id(1), title: "진리표 질문", courseTitle: "디지털 논리", lastUsedAt: "2026-10-01T00:00:00Z" },
  ], "newest first; an empty one, another kind and a broken record are left out");
  const read = await p.chats.read(id(1));
  assert.deepEqual(read.messages, [{ role: "user", text: "진리표가 뭐야?" }, { role: "assistant", text: "입력과 출력을 모두 적은 표입니다." }]);
  assert.deepEqual(read.files.map((f) => f.name), ["정리.md"]);
  assert.deepEqual(await p.chats.readFile(id(1), read.files[0]!.id), { text: "# 진리표" });
  await p.chats.showFile(id(1), read.files[0]!.id, "reveal");
  assert.deepEqual(p.revealed, [join(p.dataRoot, "native-sessions", id(1), "정리.md")]);
  assert.equal(await readFile(join(p.dataRoot, "app-state.json"), "utf8"), before, "nothing is rewritten");
});

test("a conversation that is not listed, or whose record is damaged, opens nothing else", async () => {
  const p = await profile();
  for (const other of [id(4), id(9), "../library"]) await assert.rejects(p.chats.read(other), /대화를 찾을 수 없습니다/);
  await p.chat(2, "{ cut off");
  assert.deepEqual((await p.chats.list()).chats.map((c) => c.id), [id(1)]);
  assert.deepEqual((await p.chats.read(id(2))).messages, []);
  const fresh = new OldChats({ dataRoot: join(p.dataRoot, "none"), courseTitle: async () => undefined, openPath: async () => "", reveal: () => undefined });
  assert.deepEqual(await fresh.list(), { chats: [] }, "a new student has none");
});

test("only the read-only course copies of the old chat are deleted", async () => {
  const p = await profile(), root = join(p.dataRoot, "course-workspaces"), copies = new ChatMaterialCopies(root);
  assert.deepEqual([await copies.size(), await copies.remove()], [{ bytes: 0 }, { freedBytes: 0 }], "nothing there yet");
  const library = join(p.dataRoot, "library"), week = join(root, id(1), "snapshot", "01 1주차");
  await mkdir(library); await writeFile(join(library, "lecture.pdf"), "original");
  await mkdir(week, { recursive: true }); await mkdir(join(root, "keep-me")); await writeFile(join(root, "keep-me", "a.txt"), "not ours");
  await writeFile(join(week, "lecture.pdf"), "12345"); await symlink(library, join(week, "link")); await symlink(library, join(root, id(2)));
  await chmod(join(week, "lecture.pdf"), 0o400); await chmod(week, 0o500); await chmod(join(root, id(1), "snapshot"), 0o500); await chmod(join(root, id(1)), 0o500);
  assert.deepEqual(await copies.size(), { bytes: 5 });
  assert.deepEqual(await copies.remove(), { freedBytes: 5 });
  await assert.rejects(lstat(join(root, id(1))));
  assert.equal(await readFile(join(library, "lecture.pdf"), "utf8"), "original", "links are never followed");
  assert.equal(await readFile(join(root, "keep-me", "a.txt"), "utf8"), "not ours");
  assert.deepEqual((await p.chats.read(id(1))).files.map((f) => f.name), ["정리.md"], "the conversation and its files stay");
  assert.deepEqual(await copies.size(), { bytes: 0 });
});
