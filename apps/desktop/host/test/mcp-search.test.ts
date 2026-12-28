import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { pluginFiles, pluginTool } from "../src/mcp/plugin.ts";
import { createToolRunner, type ToolDeps } from "../src/mcp/run-tools.ts";
import { letters, match, parts, PdfTexts, toQuery } from "../src/mcp/search.ts";
import { TOOLS } from "../src/mcp/tool-list.ts";

const folder = () => mkdtempSync(join(tmpdir(), "search-"));

test("words are found across broken lines and spaces, and the snippet is the original text", () => {
  assert.equal(match("카르노\n맵으로 간소화한다", toQuery("카르노맵"))?.text, "카르노 맵으로 간소화한다");
  assert.equal(match("Karnaugh Map", toQuery("karnaugh map"))?.words, 2);
  assert.equal(match("없는 글", toQuery("카르노맵")), undefined);
  assert.equal(match("맵", toQuery("카르노 맵"))?.words, 1);
  const long = `${"앞".repeat(500)} 진리표 ${"뒤".repeat(500)}`, hit = match(long, toQuery("진리표"))!;
  assert.match(hit.text, /^…앞+ 진리표 뒤+…$/); assert(hit.text.length < 260);
  assert.equal(match("가".normalize("NFD") + "산기", toQuery("가산기"))?.words, 1);
  const { plain, at } = letters("a·b İ"); assert.equal(plain.length, at.length);
  assert.equal(toQuery(" ?! ").words.length, 0);
});

test("a long text is cut into parts that lose nothing", () => {
  const text = Array.from({ length: 300 }, (_, i) => `${i}번째 줄입니다`).join("\n"), cut = parts(text);
  assert.equal(cut.map((p) => p.text).join(""), text);
  assert(cut.every((p) => text.startsWith(p.text, p.from)));
});

test("a PDF is taken apart once, also after a restart; a locked one is told apart", async () => {
  const dir = folder(), pdf = join(dir, "a.pdf"), locked = join(dir, "b.pdf"), cache = join(dir, "texts"); let made = 0;
  writeFileSync(pdf, "%PDF a"); writeFileSync(locked, "%PDF locked");
  const make = () => new PdfTexts({ dir: cache, extract: async (b) => { made += 1; if (b.length > 8) throw new Error("locked"); return ["하나", "둘"]; } });
  const first = make();
  assert.deepEqual(await first.pages(pdf), ["하나", "둘"]); await first.pages(pdf);
  assert.deepEqual(await make().pages(pdf), ["하나", "둘"]);
  assert.equal(made, 1);
  assert.equal(await first.pages(locked), undefined);
  assert.equal(readdirSync(cache).length, 1);
  writeFileSync(join(cache, readdirSync(cache)[0]!), "{broken");
  assert.deepEqual(await make().pages(pdf), ["하나", "둘"]);
});

const A = "11111111-1111-4111-8111-000000000001", B = "11111111-1111-4111-8111-000000000002";
function runner(now?: () => Date) {
  const root = folder(), read: string[] = [];
  const pdf: Record<string, string[] | undefined> = { "맵.pdf": ["표지", "카르노 맵 정의", "예제", "카르노 맵 간소화"], "스캔.pdf": ["", ""], "잠김.pdf": undefined, "기타.pdf": ["카르노 소개", "맵 소개"] };
  const file = (name: string, week?: string) => ({ path: join(root, name), folder: root, name, category: "material", week });
  writeFileSync(join(root, "전사.md"), `${"말\n".repeat(1_000)}카르노 맵은 시험에 냅니다`);
  const run = createToolRunner({
    handle: async () => ({ ok: true, data: {} }), collect: async () => "done", locate: async () => undefined, openSubmission: () => undefined,
    briefing: async () => ({ at: "2026-10-10T00:00:00Z", courses: [{ courseId: A, course: "논리회로", readAt: null, collectedAt: null, problems: [], overview: null }, { courseId: B, course: "물리", readAt: null, collectedAt: null, problems: [], overview: null }], todos: [], later: [], own: [], notices: [], classes: [], materials: [], missed: [] }),
    folder: async (id) => ({ files: id === A ? [file("맵.pdf", "3주차"), file("전사.md", "3주차"), file("스캔.pdf", "3주차"), file("잠김.pdf", "3주차"), file("기타.pdf", "4주차"), file("그림.png", "3주차")] : [] }),
    pdfPages: async (path) => { const name = path.split("/").at(-1)!; read.push(name); return pdf[name]; },
    files: { save: async () => ({ how: "unchanged" }), find: async () => undefined, changed: () => undefined }, recorder: { active: () => undefined, run: async () => ({}) }, ...(now ? { now } : {}),
  } satisfies ToolDeps);
  return { read, search: async (args: object) => JSON.parse(await run("search", args)) as Record<string, any> };
}

test("a search names the page or the place in the text, narrows by week, and tells what it could not read", async () => {
  const { search, read } = runner(), all = await search({ query: "카르노 맵" });
  assert.deepEqual(all.찾은_곳.map((f: any) => [f.파일, f.과목]).sort(), [["맵.pdf", "논리회로"], ["전사.md", "논리회로"]]);
  assert.deepEqual(all.찾은_곳.find((f: any) => f.파일 === "맵.pdf").내용.map((h: any) => h.쪽), [2, 4]);
  assert(all.찾은_곳.find((f: any) => f.파일 === "전사.md").내용[0].from > 0);
  assert.equal(all.글이_없어_못_찾은_PDF, "스캔.pdf, 잠김.pdf");
  read.length = 0;
  const some = await search({ query: "카르노 맵", course: "논리", week: "4" });
  assert.deepEqual(read, ["기타.pdf"]);
  assert.match(some.참고, /일부만/);
  assert.deepEqual((await search({ query: "양자역학" })).찾은_곳, []);
  await assert.rejects(search({ query: "??" }), /낱말/);
});

test("a search that takes too long says which PDFs are left", async () => {
  let t = 0;
  const { search } = runner(() => new Date(t += 20_000));
  assert.match((await search({ query: "소개", course: "논리" })).아직_안_읽은_PDF, /기타\.pdf.*다시 부르면/);
});

test("the plugin carries the connection and every flow; only looking things up is allowed unasked", async () => {
  const files = await pluginFiles({ source: fileURLToPath(new URL("../claude-plugin", import.meta.url)), version: "1.2.3", command: "/Applications/YOLO UNIV.app/x", args: ["relay.cjs"], env: { ELECTRON_RUN_AS_NODE: "1" } });
  assert.deepEqual([...files.keys()], [".claude-plugin/plugin.json", ".mcp.json", ...["exam", "homework", "review", "today"].map((n) => `skills/${n}/SKILL.md`)]);
  assert.equal(JSON.parse(files.get(".mcp.json")!).mcpServers["yolo-univ"].command, "/Applications/YOLO UNIV.app/x");
  const known = new Set<string>(TOOLS.map((t) => t.name));
  for (const [path, text] of files) {
    if (!path.endsWith("SKILL.md")) continue;
    const [, head, body] = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(text)!;
    assert.equal(/^name: (.*)$/m.exec(head!)![1], path.split("/")[1]);
    assert(head!.split("\n").filter((l) => /^(description|when_to_use):/.test(l)).join("").length < 1_536);
    // Unquoted, `"a", "b"처럼` is not YAML, and Claude Code then drops every field without a word.
    for (const field of ["description", "when_to_use"]) assert.match(head!, new RegExp(`^${field}: '[^']+'$`, "m"));
    const allowed = /^allowed-tools: (.*)$/m.exec(head!)![1]!.split(", ");
    assert(allowed.includes(pluginTool("search")) && !allowed.includes(pluginTool("save_file")) && !allowed.includes(pluginTool("recording_start")));
    for (const [, name] of body!.matchAll(/`([a-z]+(?:_[a-z]+)*)`/g)) assert(known.has(name!) || name === "assignment", `${path} names an unknown tool: ${name}`);
  }
});
