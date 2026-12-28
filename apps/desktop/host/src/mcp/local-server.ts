import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server, type Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { connectionDir, connectionFile, readConnection, readLines, WIRE_VERSION, type Hello, type HelloAnswer, type ToolAnswer, type ToolRequest } from "./wire.ts";

/**
 * The app's side of the local MCP connection: a Unix socket only this Mac
 * user can open, off until the student switches it on. Switching it off
 * closes every session and throws the key away.
 */
export interface LocalMcpOptions {
  userData: string;
  run: (tool: string, args: unknown) => Promise<string>;
  onChange?: () => void;
  now?: () => Date;
}

const HELLO_MS = 5_000;
/** Its presence tells that Claude Code once asked something, also after a restart. */
const USED = "used";
/** macOS refuses longer socket paths (sun_path is 104 bytes). */
const MAX_SOCKET_PATH = 103;

const sameKey = (a: string, b: string) => {
  const hash = (s: string) => createHash("sha256").update(s).digest();
  return timingSafeEqual(hash(a), hash(b));
};

export class LocalMcp {
  readonly #o: LocalMcpOptions;
  readonly #dir: string;
  readonly #socket: string;
  #server: Server | undefined;
  #sessions = new Set<Socket>();
  #lastUsedAt: string | undefined;
  #problem: string | undefined;

  constructor(options: LocalMcpOptions) {
    this.#o = options;
    this.#dir = connectionDir(options.userData);
    const near = join(this.#dir, "app.sock");
    this.#socket = Buffer.byteLength(near) <= MAX_SOCKET_PATH ? near : join(tmpdir(), `yolo-univ-${createHash("sha256").update(near).digest("hex").slice(0, 16)}.sock`);
  }

  status() {
    return {
      enabled: readConnection(this.#dir) !== undefined, listening: this.#server !== undefined, sessions: this.#sessions.size,
      used: this.#lastUsedAt !== undefined || existsSync(join(this.#dir, USED)),
      ...(this.#lastUsedAt ? { lastUsedAt: this.#lastUsedAt } : {}), ...(this.#problem ? { problem: this.#problem } : {}),
    };
  }

  /** At app start: opens the socket again when the student left it on. */
  async resume(): Promise<void> { if (readConnection(this.#dir)) await this.#listen(); }

  async setEnabled(enabled: boolean): Promise<void> {
    if (!enabled) {
      rmSync(connectionFile(this.#dir), { force: true });
      await this.stop();
    } else {
      if (!readConnection(this.#dir)) this.#writeKey(randomBytes(32).toString("base64url"));
      await this.#listen();
    }
    this.#o.onChange?.();
  }

  async stop(): Promise<void> {
    const server = this.#server;
    this.#server = undefined;
    for (const s of this.#sessions) s.destroy();
    this.#sessions.clear();
    if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  }

  #writeKey(key: string) {
    mkdirSync(this.#dir, { recursive: true, mode: 0o700 });
    chmodSync(this.#dir, 0o700);
    const file = connectionFile(this.#dir), temp = `${file}.tmp`;
    writeFileSync(temp, JSON.stringify({ key, socket: this.#socket }), { mode: 0o600 });
    renameSync(temp, file);
  }

  async #listen(): Promise<void> {
    if (this.#server) return;
    this.#problem = undefined;
    const known = readConnection(this.#dir);
    // The app's folder can have moved since the file was written.
    if (known && known.socket !== this.#socket) this.#writeKey(known.key);
    // Only one app runs per Mac user, so a socket file still here is from an app that did not close it.
    rmSync(this.#socket, { force: true });
    const server = createServer((socket) => this.#session(socket));
    try {
      await new Promise<void>((resolve, reject) => { server.once("error", reject); server.listen(this.#socket, resolve); });
      chmodSync(this.#socket, 0o600);
      server.on("error", () => undefined);
      this.#server = server;
    } catch { server.close(); this.#problem = "Claude Code가 붙을 통로를 열지 못했습니다. 앱을 다시 실행해 주세요."; }
  }

  #session(socket: Socket) {
    let known = false;
    const send = (message: HelloAnswer | ToolAnswer) => { if (!socket.destroyed) socket.write(`${JSON.stringify(message)}\n`); };
    const refuse = (message: string) => { send({ ok: false, message }); socket.end(); };
    const timer = setTimeout(() => { if (!known) socket.destroy(); }, HELLO_MS);
    socket.on("error", () => undefined);
    socket.on("close", () => { clearTimeout(timer); if (this.#sessions.delete(socket)) this.#o.onChange?.(); });
    readLines(socket, (line) => {
      let message: Partial<Hello & ToolRequest>;
      try { message = JSON.parse(line) as typeof message; } catch { socket.destroy(); return; }
      if (!known) {
        const key = readConnection(this.#dir)?.key;
        if (!key || typeof message.key !== "string" || !sameKey(message.key, key)) return refuse("연결이 해제됐거나 바뀌었습니다. YOLO UNIV 앱의 설정 → Claude Code에서 연결을 확인해 주세요.");
        if (message.hello !== WIRE_VERSION) return refuse("YOLO UNIV 앱과 이 Claude Code 연결의 버전이 다릅니다. 앱을 완전히 종료했다 다시 열고, Claude Code도 새로 시작해 주세요.");
        known = true; clearTimeout(timer); this.#sessions.add(socket); send({ ok: true }); this.#o.onChange?.();
        return;
      }
      if (typeof message.id !== "number" || typeof message.tool !== "string") { socket.destroy(); return; }
      const id = message.id;
      if (!this.#lastUsedAt) try { writeFileSync(join(this.#dir, USED), "", { mode: 0o600 }); } catch { /* asked again next time */ }
      this.#lastUsedAt = (this.#o.now?.() ?? new Date()).toISOString();
      this.#o.run(message.tool, message.args ?? {}).then((text) => send({ id, text }), (error: unknown) => send({ id, isError: true, text: (error as { appError?: { message?: string } }).appError?.message ?? "YOLO UNIV 앱에서 오류가 났습니다. 앱을 열어 확인해 주세요." }));
    }, () => socket.destroy());
  }
}
