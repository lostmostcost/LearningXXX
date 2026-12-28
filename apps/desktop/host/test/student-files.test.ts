import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import type { AssignmentFileRole } from "@learningxxx/contracts";
import type { CourseProjection, EditBack, LocalEntry } from "../src/drive/projection.ts";
import { StudentFiles, type StudentFilesOptions } from "../src/student-files.ts";
import { WorkingCopy } from "../src/working-copy.ts";

const C = "11111111-1111-4111-8111-000000000001", D = "11111111-1111-4111-8111-000000000002", W1 = "22222222-2222-4222-8222-000000000001", W2 = "22222222-2222-4222-8222-000000000002", HW = "44444444-4444-4444-8444-000000000001";
const ROLE = { reference: "참고·자료", draft: "AI 초안", submission: "제출물" } as const;
const course = ["2026-2학기", "논리회로"], weeks = new Map([["01 1주차", W1], ["02 2주차", W2]]);
type Own = { id: string; name: string; text: string; weekId?: string | undefined };
type Work = { id: string; name: string; text: string; role: AssignmentFileRole; folder: string };

/** The app's stores in memory, laid out in a real working copy. */
async function setup() {
  const base = realpathSync(mkdtempSync(join(tmpdir(), "files-"))), root = join(base, "YOLO UNIV");
  const state = { own: [] as Own[], work: [] as Work[], memo: "메모", lms: "강의 원본", calls: [] as string[] };
  let next = 0;
  const text = (path: string) => readFileSync(path, "utf8");
  const entry = (key: string, folder: string[], name: string, body: string, edit: EditBack, weekId?: string): LocalEntry => ({ key, courseId: C, ...(weekId ? { weekId } : {}), category: "material", folder: [...course, ...folder], name, title: name, fingerprint: body, mimeType: "text/plain", content: () => ({ kind: "bytes", data: Buffer.from(body), mimeType: "text/plain" }), edit });
  const weekDir = (id?: string) => [...weeks].find(([, w]) => w === id)?.[0] ?? "기타 자료";
  const project = async (courseId: string): Promise<CourseProjection | undefined> => courseId !== C ? undefined : ({ courseId: C, folder: course, weeks, entries: [
    entry("asset:1", ["01 1주차"], "OT.md", state.lms, { type: "copy" }, W1), entry("memo:1", ["01 1주차"], "내 메모.md", state.memo, { type: "memo", weekId: W1 }, W1),
    ...state.own.map((o) => entry(`external:${o.id}`, [weekDir(o.weekId)], o.name, o.text, { type: "external", resourceId: o.id }, o.weekId)),
    ...state.work.map((w) => entry(`assignment:${w.id}`, ["과제", w.folder, ROLE[w.role]], w.name, w.text, w.role === "reference" ? { type: "assignment_ref", fileId: w.id, folderId: HW } : w.role === "draft" ? { type: "assignment_draft", fileId: w.id, folderTitle: w.folder } as EditBack : { type: "assignment_submission", fileId: w.id, folderId: HW, folderTitle: w.folder })),
  ] });
  const copy = new WorkingCopy({ root, stateFile: join(base, "state.json") });
  const sync = async () => copy.sync([(await project(C))!], new Set([C]));
  const inbound = {
    saveMemo: async (_c: string, _w: string | undefined, t: string) => { state.memo = t; },
    replaceExternal: async (_c: string, id: string, path: string) => { const o = state.own.find((x) => x.id === id)!; o.text = text(path); return { resourceId: id }; },
    importExternal: async (i: { courseId: string; weekId?: string; path: string; name: string }) => { const id = `e${++next}`; state.calls.push(i.courseId); state.own.push({ id, name: i.name, text: text(i.path), weekId: i.weekId }); return { resourceId: id }; },
    supported: (n: string) => /\.(md|txt|pdf)$/.test(n), supportedAssignment: (n: string) => /\.(md|txt|pdf|py)$/.test(n),
    importAssignmentFile: async (i: { folderTitle: string; role: AssignmentFileRole; path: string; name: string }) => { const id = `a${++next}`; state.work.push({ id, name: i.name, text: text(i.path), role: i.role, folder: i.folderTitle }); return { id }; },
    replaceAssignmentFile: async (_c: string, id: string, path: string) => { state.work.find((x) => x.id === id)!.text = text(path); return { id }; },
    copyProtectedAssignmentEdit: async (_c: string, _id: string, path: string, title: string) => { const id = `a${++next}`; state.work.push({ id, name: title, text: text(path), role: "reference", folder: "과제 1" }); return { id }; },
  } as unknown as StudentFilesOptions["inbound"];
  const files = new StudentFiles({
    copy, temp: join(base, "incoming"), inbound, project,
    externals: async () => state.own.map((o) => ({ resourceId: o.id, title: o.name.replace(/\.\w+$/, ""), originalName: o.name, ...(o.weekId ? { weekId: o.weekId } : {}) })) as never,
    assignments: async () => ({ folders: [{ id: HW, title: "과제 1" }], files: state.work.map((w) => ({ id: w.id, folderId: HW, role: w.role, name: w.name })) }) as never,
  });
  await sync();
  return { base, root, state, files, sync, at: (...p: string[]) => join(root, ...course, ...p) };
}

test("a text is saved in its week; the same name is refused until a replacement is asked for", async () => {
  const { base, state, files, sync, at } = await setup();
  assert.deepEqual(await files.save({ courseId: C, weekId: W2, name: "3.2 정리", text: "# 하나" }), { how: "added", id: "e1" });
  assert.deepEqual([state.own[0]!.name, state.own[0]!.weekId], ["3.2 정리.md", W2]);
  await sync();
  assert.equal(readFileSync(at("02 2주차", "3.2 정리.md"), "utf8"), "# 하나");
  await assert.rejects(files.save({ courseId: C, weekId: W2, name: "3.2 정리.md", text: "# 둘" }), /이미 있습니다.*replace/);
  assert.equal((await files.save({ courseId: C, weekId: W1, name: "3.2 정리.md", text: "다른 주차" })).how, "added");
  assert.equal((await files.save({ courseId: C, weekId: W2, name: "3.2 정리.md", text: "# 둘", replace: true })).how, "replaced");
  assert.equal(state.own[0]!.text, "# 둘");
  assert.deepEqual(readdirSync(join(base, "incoming")), [], "nothing is left behind");
  for (const wrong of [{ name: "a.md" }, { name: "a.md", text: "x", path: "/x" }, { name: "a.md", text: "  " }, { text: "x" }]) await assert.rejects(files.save({ courseId: C, ...wrong }));
  assert.equal(state.own.length, 2);
});

test("two saves of one name at once: the second sees the first", async () => {
  const { files, state } = await setup();
  const done = await Promise.allSettled([1, 2].map((n) => files.save({ courseId: C, name: "a.md", text: `${n}` })));
  assert.deepEqual(done.map((d) => d.status), ["fulfilled", "rejected"]);
  assert.equal(state.own.length, 1);
});

test("a draft goes to the assignment's folder, never among what was handed in", async () => {
  const { files, state } = await setup();
  assert.equal((await files.save({ courseId: C, assignment: "과제 1", name: "main.py", text: "print(1)" })).how, "added");
  assert.deepEqual([state.work[0]!.role, state.work[0]!.name], ["draft", "main.py"]);
  await assert.rejects(files.save({ courseId: C, assignment: "과제 1", role: "submission", name: "a.md", text: "x" }), /LMS에 낸 파일만/);
  await assert.rejects(files.save({ courseId: C, assignment: "과제 1", name: "main.py", text: "x" }), /이미 있습니다/);
});

test("an app file edited in the folder reaches the app: the student's own changes, the LMS original stays", async () => {
  const { files, state, sync, at } = await setup();
  await files.save({ courseId: C, weekId: W1, name: "노트.md", text: "처음" });
  await files.save({ courseId: C, assignment: "과제 1", name: "초안.md", text: "처음" });
  state.work.push({ id: "s1", name: "낸 것.md", text: "낸 것", role: "submission", folder: "과제 1" });
  await sync();
  const note = at("01 1주차", "노트.md");
  assert.equal((await files.save({ courseId: C, path: note })).how, "unchanged");
  const edit = async (path: string, how: string) => { writeFileSync(path, "고침!"); assert.equal((await files.save({ courseId: C, path })).how, how, path); };
  await edit(note, "edited"); await edit(at("01 1주차", "내 메모.md"), "memo"); await edit(at("과제", "과제 1", "AI 초안", "초안.md"), "edited");
  assert.deepEqual([state.own[0]!.text, state.memo, state.work[0]!.text], ["고침!", "고침!", "고침!"]);
  await edit(at("01 1주차", "OT.md"), "copied"); await edit(at("과제", "과제 1", "제출물", "낸 것.md"), "copied");
  assert.equal(state.lms, "강의 원본");
  assert.deepEqual([state.own[1]!.name, state.own[1]!.weekId, state.work[2]!.role, state.work[1]!.text], ["OT (내가 고침).md", W1, "reference", "낸 것"]);
  await sync();
  assert.deepEqual(readdirSync(at("01 1주차")).sort(), ["OT (내가 고침).md", "OT.md", "내 메모.md", "노트.md"].sort(), "no stray copies");
  assert.equal(readFileSync(at("01 1주차", "OT.md"), "utf8"), "강의 원본");
});

test("changed in the app and in the folder: neither is lost", async () => {
  const { files, state, sync, at } = await setup();
  await files.save({ courseId: C, weekId: W1, name: "노트.md", text: "처음" }); await sync();
  writeFileSync(at("01 1주차", "노트.md"), "여기서 고침"); state.own[0]!.text = "앱에서 고침";
  await assert.rejects(files.save({ courseId: C, path: at("01 1주차", "노트.md") }), /앱에서도 이 파일이 바뀌었습니다/);
  assert.equal(state.own[0]!.text, "앱에서 고침");
  await sync();
  assert.equal(readFileSync(at("01 1주차", "노트 (내가 고침).md"), "utf8"), "여기서 고침");
});

test("an app file asked to go elsewhere is copied there; naming its own place is still an edit", async () => {
  const { files, state, sync, at } = await setup(), ot = at("01 1주차", "OT.md");
  assert.equal((await files.save({ courseId: C, path: ot, assignment: "과제 1", role: "reference" })).how, "added");
  assert.deepEqual([state.work[0]!.name, state.work[0]!.text, state.lms], ["OT.md", "강의 원본", "강의 원본"]);
  await files.save({ courseId: C, weekId: W1, name: "노트.md", text: "처음" }); await sync();
  writeFileSync(at("01 1주차", "노트.md"), "고친 노트");
  assert.equal((await files.save({ courseId: C, path: at("01 1주차", "노트.md"), weekId: W1, name: "노트.md" })).how, "edited");
  await files.save({ courseId: D, path: ot });
  assert.equal(state.calls.at(-1), D, "another course gets its own copy");
});

test("a new file written into a course folder is filed where it lies, without a second copy", async () => {
  const { files, state, sync, at } = await setup();
  writeFileSync(at("01 1주차", "새 정리.md"), "새 글");
  mkdirSync(at("과제", "과제 1", "참고·자료"), { recursive: true }); writeFileSync(at("과제", "과제 1", "참고·자료", "표.txt"), "표");
  await files.save({ courseId: C, path: at("01 1주차", "새 정리.md") }); await files.save({ courseId: C, path: at("과제", "과제 1", "참고·자료", "표.txt") });
  assert.deepEqual([state.own[0]!.weekId, state.work[0]!.folder, state.work[0]!.role], [W1, "과제 1", "reference"]);
  await sync();
  assert.deepEqual(readdirSync(at("01 1주차")).filter((n) => n.startsWith("새")), ["새 정리.md"]);
  assert.equal((await files.find(at("01 1주차", "새 정리.md")))?.key, "external:e1");
});

test("hidden files, folders and relative paths are refused; an ordinary file on the Mac is taken in", async () => {
  const { base, files, state } = await setup();
  mkdirSync(join(base, ".ssh")); mkdirSync(join(base, "문서"));
  for (const p of [join(base, ".ssh", "key.txt"), join(base, ".env.txt"), join(base, "문서", "보고서.pdf")]) writeFileSync(p, "x");
  await assert.rejects(files.save({ courseId: C, path: join(base, ".ssh", "key.txt") }), /숨은/);
  await assert.rejects(files.save({ courseId: C, path: join(base, ".env.txt") }), /숨은/);
  await assert.rejects(files.save({ courseId: C, path: join(base, "문서") }), /폴더가 아니라/);
  await assert.rejects(files.save({ courseId: C, path: "보고서.pdf" }), /전체 경로/);
  await assert.rejects(files.save({ courseId: C, path: join(base, "없음.pdf") }), /파일이 없습니다/);
  assert.equal((await files.save({ courseId: C, path: join(base, "문서", "보고서.pdf") })).how, "added");
  assert.equal(state.own.length, 1); assert(existsSync(join(base, "문서", "보고서.pdf")), "the original stays");
});
