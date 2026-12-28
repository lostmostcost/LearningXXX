import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { connect } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { test } from "node:test";
import { LocalMcp } from "../src/mcp/local-server.ts";
import { startRelay } from "../src/mcp/relay.ts";
import { createToolRunner } from "../src/mcp/run-tools.ts";
import { TOOLS } from "../src/mcp/tool-list.ts";
import { connectionDir, connectionFile, readConnection } from "../src/mcp/wire.ts";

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
  assert.match(refused.content[0]!.text, /연결 켜기/);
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
  const run = createToolRunner({ handle: async () => ({ ok: false, error: { code: "INTERNAL", message: "앱의 말", retryable: false } }), briefing: async () => { throw new Error("no"); } });
  await assert.rejects(run("submit", {}), /없는 도구/);
  await assert.rejects(run("today", { noticeDays: 0 }), /noticeDays/);
  await assert.rejects(run("courses", {}), /앱의 말/);
});

test("the relay carries none of the app: no Electron, no data code", () => {
  for (const file of ["relay.ts", "relay-main.ts", "tool-list.ts", "wire.ts"]) assert.doesNotMatch(readFileSync(new URL(`../src/mcp/${file}`, import.meta.url), "utf8"), /from "(electron|@learningxxx\/|\.\.\/(?!\.\.\/package\.json))/, file);
});
