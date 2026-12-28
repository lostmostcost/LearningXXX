import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Readable } from "node:stream";

/**
 * What the app and the relay (relay.ts) agree on: where they meet and how
 * they talk. One JSON object per line. The relay says hello with the key,
 * then asks for tools; the app answers each by its id.
 */
export const WIRE_VERSION = 1;
export const MAX_LINE = 8 * 1024 * 1024;
/** Started by the relay: no window, only the menu bar. */
export const BACKGROUND_ARG = "--mcp-background";

export interface Hello { hello: number; key: string }
export interface HelloAnswer { ok: boolean; message?: string }
export interface ToolRequest { id: number; tool: string; args: unknown }
export interface ToolAnswer { id: number; text: string; isError?: boolean }

/** `<userData>/mcp`, readable only by this Mac user. */
export const connectionDir = (userData: string) => join(userData, "mcp");
export const connectionFile = (dir: string) => join(dir, "connection.json");
/** Electron's userData for the app's internal name (host/package.json). */
export const defaultUserData = (home = homedir()) => join(home, "Library/Application Support/@learningxxx/desktop-host");

/** Present only while the student has the connection switched on. */
export function readConnection(dir: string): { key: string; socket: string } | undefined {
  try {
    const raw = JSON.parse(readFileSync(connectionFile(dir), "utf8")) as { key?: unknown; socket?: unknown };
    return typeof raw.key === "string" && raw.key && typeof raw.socket === "string" ? { key: raw.key, socket: raw.socket } : undefined;
  } catch { return undefined; }
}

/** Calls back with every full line. `tooLong` ends the reading. */
export function readLines(stream: Readable, onLine: (line: string) => void, tooLong: () => void): void {
  let rest = "", stopped = false;
  stream.setEncoding("utf8");
  stream.on("data", (chunk: string) => {
    if (stopped) return;
    const lines = (rest + chunk).split("\n");
    rest = lines.pop()!;
    for (const line of lines) if (line.trim()) onLine(line);
    if (rest.length > MAX_LINE) { stopped = true; rest = ""; tooLong(); }
  });
}
