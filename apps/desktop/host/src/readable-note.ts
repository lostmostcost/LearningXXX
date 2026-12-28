import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { AppError } from "@learningxxx/contracts";
import type { StartCli } from "./session-service.ts";

/** Longest note kept; a lecture note is far shorter. */
const MAX_NOTE = 300_000;
/** A run that takes longer than this is stopped. */
const TIME_LIMIT_MS = 10 * 60_000;

/** A clock mark like [12:34], [1:02:03] or [00:12–00:40], with emphasis around it and the space after it. */
const MARK = String.raw`\[\d{1,2}:\d{2}(?::\d{2})?(?:\s*[-~–—]\s*\d{1,2}:\d{2}(?::\d{2})?)?\]`;
const TIMESTAMP = new RegExp(String.raw`(?:(\*\*|__|\*|_)${MARK}\1|${MARK})[ \t]*`, "g");

/**
 * WBS-125: a readable note is text only. Removes the clock marks of the
 * transcript (older notes put [mm:ss] before every paragraph); code blocks are
 * left as they are. A line that held nothing but a mark goes away.
 */
export function withoutTimestamps(note: string): string {
  let fenced = false;
  const lines: string[] = [];
  for (const line of note.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) { fenced = !fenced; lines.push(line); continue; }
    if (fenced) { lines.push(line); continue; }
    const kept = line.replace(TIMESTAMP, "");
    if (kept.trim() || !line.trim()) lines.push(kept.replace(/^(\s*(?:[-*+]|\d+\.|>)\s+)\s+/, "$1"));
  }
  return lines.join("\n").replace(/\n{3,}/g, "\n\n");
}

/**
 * WBS-069/070: one answer in text from the official Claude Code (the user's
 * subscription login), in the automatically checked text-only profile
 * (no tools, no MCP, no slash commands or session persistence),
 * so the run can only answer. `what` names the job in messages.
 */
/**
 * WBS-127: the model of every text-only job (assignment drafts, chat titles). The text profile starts the CLI in --safe-mode, which
 * ignores the student's own default model, so without this the CLI's default
 * (the largest model) ran and used the subscription up quickly. Sonnet is on
 * every subscription plan and is enough for these jobs.
 */
export const TEXT_MODEL = "sonnet";
/** WBS-128: medium effort for the same jobs (owner, 2026-12-07). */
export const TEXT_EFFORT = "medium";

export function createClaudeTextRunner(startCli: StartCli, root: string, newId: () => string = randomUUID) {
  return async ({ prompt, what, signal }: { prompt: string; what: string; signal: AbortSignal }): Promise<string> => {
    if (signal.aborted) throw Object.assign(new Error(`${what}를 취소했습니다.`), { appError: AppError.parse({ code: 'RUN_INTERRUPTED', message: `${what}를 취소했습니다.`, retryable: true }) });
    const id = newId();
    const workspace = join(root, id);
    await mkdir(workspace, { recursive: true, mode: 0o700 });
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop(); // Cancellation may have arrived while mkdir was pending.
    const timer = setTimeout(stop, TIME_LIMIT_MS);
    try {
      const outcome = await startCli({ runId: newId(), appSessionId: id, mode: "independent", profile: 'text', model: TEXT_MODEL, effort: TEXT_EFFORT, cliSessionId: newId(), resume: false, workspacePath: workspace, prompt }, abort.signal);
      if (!outcome.ok) throw Object.assign(new Error(outcome.error.message), { appError: outcome.error });
      let answer = "";
      for await (const event of outcome.events) {
        if (event.type === "text.delta") answer = (answer + event.payload.text).slice(0, MAX_NOTE);
        else if (event.type === "run.failed") throw Object.assign(new Error(event.payload.error.message), { appError: event.payload.error });
        else if (event.type === "run.cancelled") throw Object.assign(new Error("cancelled"), { appError: AppError.parse({ code: "RUN_INTERRUPTED", message: abort.signal.aborted && !signal.aborted ? `${what}가 10분 안에 끝나지 않아 멈췄습니다.` : `${what}를 멈췄습니다.`, retryable: true }) });
        else if (event.type === "run.completed") return answer;
      }
      throw Object.assign(new Error("interrupted"), { appError: AppError.parse({ code: "RUN_INTERRUPTED", message: `${what} 결과를 끝까지 받지 못했습니다. 다시 시도하세요.`, retryable: true }) });
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
      await rm(workspace, { recursive: true, force: true }).catch(() => undefined);
    }
  };
}
