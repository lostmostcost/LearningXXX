import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { FIRST_QUESTION, setupScript } from "../src/claude-readiness.ts";
import { ClaudeConnection, notInstalled, PluginFolder } from "../src/mcp/connection.ts";

const files = (version: string, extra: Record<string, string> = {}) => new Map(Object.entries({ ".mcp.json": `{"at":"${version}"}`, "skills/today/SKILL.md": `today ${version}`, ...extra }));
function place() {
  const skills = join(mkdtempSync(join(tmpdir(), "connect-")), "claude", "skills"), dir = join(skills, "yolo-univ");
  return { skills, dir, folder: new PluginFolder(dir), read: (p: string) => readFileSync(join(dir, p), "utf8") };
}
function connection(folder: PluginFolder, now: () => ReadonlyMap<string, string>, blocked?: () => string | undefined) {
  let enabled = false; const steps: string[] = [];
  const mcp = { status: () => ({ enabled, listening: enabled, sessions: 0, used: false }), setEnabled: async (on: boolean) => { steps.push(`${on ? "on" : "off"}:${existsSync(folder.dir)}`); enabled = on; }, resume: async () => undefined };
  return { steps, it: new ClaudeConnection({ mcp, folder, files: async () => now(), ...(blocked ? { blocked } : {}) }) };
}

test("connecting puts the plugin in place, disconnecting closes the door first and leaves nothing", async () => {
  const { skills, dir, folder, read } = place(), { it, steps } = connection(folder, () => files("1"));
  mkdirSync(join(skills, "mine"), { recursive: true }); writeFileSync(join(skills, "mine/SKILL.md"), "학생의 다른 스킬");
  assert.deepEqual([(await it.status()).installed, (await it.status()).folder], [false, dir]);
  await it.connect();
  assert.equal(read("skills/today/SKILL.md"), "today 1");
  assert.deepEqual([(await it.status()).enabled, (await it.status()).installed], [true, true]);
  await it.disconnect();
  assert.deepEqual(steps, ["on:true", "off:true"]);
  assert.deepEqual(readdirSync(skills), ["mine"]);
});

test("an updated app writes its new files at start, takes away old ones and keeps what the student changed", async () => {
  const { dir, folder, read } = place(); let now = files("1", { "skills/old/SKILL.md": "old" });
  const { it } = connection(folder, () => now);
  await it.connect();
  writeFileSync(join(dir, "skills/today/SKILL.md"), "내 말투로 고침");
  now = files("2"); await it.resume();
  assert.equal(read(".mcp.json"), '{"at":"2"}'); assert.equal(read("skills/today/SKILL.md"), "today 2");
  assert.equal(existsSync(join(dir, "skills/old")), false);
  assert.equal(read("skills/today/SKILL.md.내가-고친-것"), "내 말투로 고침");
  writeFileSync(join(dir, "skills/today/SKILL.md"), "또 고침");
  await it.disconnect();
  assert.equal(existsSync(join(dir, ".mcp.json")), false);
  assert.equal(read("skills/today/SKILL.md.내가-고친-것-2"), "또 고침");
});

test("a folder the student deleted is not made again until they connect", async () => {
  const { folder, skills } = place(), { it } = connection(folder, () => files("1"));
  await it.connect(); await folder.remove(); await it.resume();
  assert.deepEqual(readdirSync(skills), []);
  const s = await it.status(); assert.deepEqual([s.enabled, s.installed, s.problem], [true, false, undefined]);
  await it.connect(); assert.equal((await it.status()).installed, true);
});

test("something of the student's with the same name is never written over, and nothing is switched on", async () => {
  for (const make of [(d: string) => { mkdirSync(d); writeFileSync(join(d, "SKILL.md"), "내 것"); }, (d: string) => symlinkSync(tmpdir(), d), (d: string) => writeFileSync(d, "파일")]) {
    const { skills, dir, folder } = place(); mkdirSync(skills, { recursive: true }); make(dir);
    const { it, steps } = connection(folder, () => files("1"));
    await it.connect();
    const s = await it.status();
    assert.match(s.problem!, /이름이 같은 다른 항목/); assert.deepEqual([s.enabled, s.installed, steps.length], [false, false, 0]);
    await it.disconnect(); assert(existsSync(dir));
  }
});

test("a record that points outside the folder removes nothing there", async () => {
  const { skills, dir, folder } = place(); mkdirSync(dir, { recursive: true }); writeFileSync(join(skills, "keep.md"), "x");
  writeFileSync(join(dir, ".yolo-univ.json"), JSON.stringify({ files: { "../keep.md": "2d711642b726b04401627ca9fbac32f5c8530fb1903cc4db02258717921a4881" } }));
  await folder.remove();
  assert(existsSync(join(skills, "keep.md")));
});

test("an app run from the DMG or a translocated copy asks to be installed first", async () => {
  const exe = (b: string) => `${b}/Contents/MacOS/YOLO UNIV`;
  assert.match(notInstalled(exe("/Volumes/YOLO UNIV/YOLO UNIV.app"), () => true)!, /응용 프로그램 폴더/);
  assert.match(notInstalled(exe("/private/var/folders/x/AppTranslocation/1/d/YOLO UNIV.app"), () => false)!, /응용 프로그램 폴더/);
  assert.equal(notInstalled(exe("/Applications/YOLO UNIV.app"), () => false), undefined);
  assert.equal(notInstalled("/usr/local/bin/node", () => true), undefined);
  const { folder, dir } = place(), { it } = connection(folder, () => files("1"), () => "먼저 설치");
  await it.connect(); assert.equal((await it.status()).problem, "먼저 설치"); assert.equal(existsSync(dir), false);
});

test("the first question opens Claude Code in the student's folder with the question", () => {
  const script = setupScript("/opt/claude", "/Users/a", { question: FIRST_QUESTION, folder: "/Users/a/YOLO UNIV" });
  assert.match(script, /cd '\/Users\/a\/YOLO UNIV' 2>\/dev\/null \|\| cd\nexec '\/opt\/claude' '나 오늘 뭐부터 해야 해\?'\n$/);
  assert.doesNotMatch(script, /install\.sh/);
});
