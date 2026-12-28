import { execFile, spawn } from "node:child_process";
import { connect, type Socket } from "node:net";
import { join, resolve } from "node:path";
import type { Readable, Writable } from "node:stream";
import { INSTRUCTIONS, listedTools, TOOLS } from "./tool-list.ts";
import { BACKGROUND_ARG, connectionDir, readConnection, readLines, WIRE_VERSION, type HelloAnswer, type ToolAnswer } from "./wire.ts";

/**
 * The MCP server Claude Code starts (stdio). It holds no data and no logic:
 * it answers what tools exist, and passes each call to the running app. The
 * app is started, without a window, by the first call that needs it.
 */
export interface RelayOptions {
  input: Readable;
  output: Writable;
  userData: string;
  version: string;
  /** Starts the app in the background; undefined when it must already run. */
  launch?: (() => void) | undefined;
  waitMs?: number;
}

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const NOT_ENABLED = "YOLO UNIV 앱에서 Claude Code 연결이 꺼져 있습니다. 앱의 설정 → Claude Code에서 'Claude Code에 연결'을 눌러 주세요.";
const NOT_RUNNING = "YOLO UNIV 앱에 연결하지 못했습니다. 앱을 열고 다시 시도해 주세요.";

class Told extends Error {}
/** The app went away with a call unanswered. */
class Dropped extends Error {}
interface Link { call: (tool: string, args: unknown) => Promise<{ text: string; isError?: boolean | undefined }>; closed: boolean; end: () => void }

function open(userData: string): Promise<Link> {
  const known = readConnection(connectionDir(userData));
  if (!known) return Promise.reject(new Told(NOT_ENABLED));
  return new Promise((resolveLink, reject) => {
    const socket: Socket = connect(known.socket);
    const waiting = new Map<number, { resolve: (a: ToolAnswer) => void; reject: (e: Error) => void }>();
    let next = 1, ready = false;
    const link: Link = {
      closed: false, end: () => socket.destroy(),
      call: (tool, args) => new Promise((resolve, rejectCall) => { const id = next++; waiting.set(id, { resolve, reject: rejectCall }); socket.write(`${JSON.stringify({ id, tool, args })}\n`); }),
    };
    socket.on("connect", () => socket.write(`${JSON.stringify({ hello: WIRE_VERSION, key: known.key })}\n`));
    socket.on("error", (e) => { if (!ready) reject(e); });
    socket.on("close", () => {
      link.closed = true;
      if (!ready) reject(new Error("closed"));
      for (const w of waiting.values()) w.reject(new Dropped());
      waiting.clear();
    });
    readLines(socket, (line) => {
      const message = JSON.parse(line) as HelloAnswer & ToolAnswer;
      if (!ready) {
        if (message.ok) { ready = true; resolveLink(link); } else { reject(new Told(message.message ?? NOT_RUNNING)); socket.destroy(); }
        return;
      }
      const w = waiting.get(message.id); waiting.delete(message.id); w?.resolve(message);
    }, () => socket.destroy());
  });
}

export function startRelay(o: RelayOptions): void {
  const send = (message: object) => o.output.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
  let link: Link | undefined, opening: Promise<Link> | undefined;

  const reach = async (): Promise<Link> => {
    try { return await open(o.userData); }
    catch (error) { if (error instanceof Told || !o.launch) throw error instanceof Told ? error : new Told(NOT_RUNNING); }
    o.launch();
    for (const end = Date.now() + (o.waitMs ?? 40_000); Date.now() < end;) {
      await new Promise((r) => setTimeout(r, 400));
      try { return await open(o.userData); } catch (error) { if (error instanceof Told) throw error; }
    }
    throw new Told(NOT_RUNNING);
  };
  const app = async () => {
    if (link && !link.closed) return link;
    opening ??= reach().finally(() => { opening = undefined; });
    return link = await opening;
  };

  const answer = async (method: string, params: Record<string, unknown>): Promise<object | undefined> => {
    switch (method) {
      case "initialize": {
        const asked = params.protocolVersion;
        return { protocolVersion: typeof asked === "string" && PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0], capabilities: { tools: {} }, serverInfo: { name: "yolo-univ", title: "YOLO UNIV", version: o.version }, instructions: INSTRUCTIONS };
      }
      case "ping": return {};
      case "tools/list": return { tools: listedTools() };
      case "tools/call": {
        try {
          const name = String(params.name), ask = async () => (await app()).call(name, params.arguments ?? {});
          // The app quit or was restarted meanwhile. Only a call that changes nothing is safe to repeat.
          const { text, isError } = await ask().catch((error: unknown) => {
            if (!(error instanceof Dropped)) throw error;
            if (TOOLS.some((t) => t.name === name && t.readOnly)) return ask();
            throw new Told("YOLO UNIV 앱이 답하기 전에 닫혔습니다. 요청이 처리됐는지 확인한 뒤 다시 시도해 주세요.");
          });
          return { content: [{ type: "text", text }], ...(isError ? { isError: true } : {}) };
        } catch (error) { return { content: [{ type: "text", text: error instanceof Told ? error.message : NOT_RUNNING }], isError: true }; }
      }
      default: return undefined;
    }
  };

  readLines(o.input, (line) => {
    let message: { id?: string | number; method?: unknown; params?: unknown };
    try { message = JSON.parse(line) as typeof message; } catch { send({ id: null, error: { code: -32700, message: "Parse error" } }); return; }
    // Notifications (no id) and answers (no method) need nothing from us.
    if (typeof message?.method !== "string" || message.id === undefined) return;
    const { id, method } = message;
    void answer(method, (message.params ?? {}) as Record<string, unknown>).then((result) => send(result ? { id, result } : { id, error: { code: -32601, message: `Method not found: ${method}` } }));
  }, () => o.output.end());
  o.input.on("end", () => link?.end());
}

/** Starts the installed app through macOS, or the development app through this Electron. */
export function launchApp(execPath: string, hostDir: string, open: (file: string, args: string[], options: { env: NodeJS.ProcessEnv }) => void = (file, args, options) => { execFile(file, args, options, () => undefined); }): void {
  // The relay itself runs as Node by this variable. `open` hands its environment on, and the app would start as Node too.
  const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env;
  const bundle = /^(.*\.app)\/Contents\/MacOS\/[^/]+$/.exec(execPath)?.[1];
  if (bundle && resolve(hostDir).startsWith(`${bundle}/`)) { open("/usr/bin/open", ["-g", "-j", "-a", bundle, "--args", BACKGROUND_ARG], { env }); return; }
  spawn(execPath, [hostDir, BACKGROUND_ARG], { env, detached: true, stdio: "ignore" }).on("error", () => undefined).unref();
}

export const hostDirOf = (relayFile: string) => join(relayFile, "../..");
