import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { AppError, LANGUAGE_NAMES, MentionCandidate } from "@learningxxx/contracts";
import type { PreferredLanguage } from "@learningxxx/contracts";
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

/** The request to the CLI. The transcript itself goes in the prompt (stdin), never as a file the CLI could change. */
export function readablePrompt(title: string, text: string): string {
  return [
    "다음은 강의를 자동으로 받아 적은 전사문입니다. 내용을 더하거나 빼지 말고, 읽기 쉬운 강의 정리본으로 다듬어 주세요.",
    "",
    "규칙:",
    "- Markdown만 출력합니다(앞뒤 설명 없이).",
    "- 주제가 바뀌는 곳에 소제목(##)을 두고, 내용을 문단으로 묶습니다.",
    "- 전사문 줄 앞의 시각([mm:ss])은 옮기지 않습니다. 정리본에는 시각 표시 없이 글만 둡니다.",
    "- 말버릇·반복·끊긴 말은 정리하되 강의 내용과 순서는 그대로 둡니다.",
    "- 문맥상 명백한 인식 오류만 고치고, 확실하지 않은 단어는 원문 그대로 두고 뒤에 (?)를 붙입니다.",
    "- 과제·시험·제출에 대한 언급은 빠뜨리지 않습니다.",
    "",
    `강의: ${title}`,
    "",
    "전사문:",
    text,
  ].join("\n");
}

/**
 * WBS-069/070: one answer in text from the official Claude Code (the user's
 * subscription login), in the automatically checked text-only profile
 * (no tools, no MCP, no slash commands or session persistence),
 * so the run can only answer. `what` names the job in messages.
 */
/**
 * WBS-127: the model of every text-only job (correction, 정리본, translation,
 * notices, study notes). The text profile starts the CLI in --safe-mode, which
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

/** WBS-069: a readable note of a transcript. */
export function createReadableRunner(startCli: StartCli, root: string, newId: () => string = randomUUID) {
  const run = createClaudeTextRunner(startCli, root, newId);
  return ({ text, title, signal }: { title: string; text: string; signal: AbortSignal }) => run({ prompt: readablePrompt(title, text), what: "정리본 만들기", signal });
}

/** WBS-070: the request for assignment/exam announcements. Only JSON comes back. */
export function mentionsPrompt(title: string, text: string): string {
  return [
    "다음은 강의 전사문입니다. 강의자가 과제·시험·퀴즈·제출·발표 등 학생이 해야 할 일이나 일정에 대해 말한 부분만 찾아 주세요.",
    "",
    "JSON 배열 하나만 출력합니다(앞뒤 설명·코드 블록 없이). 없으면 [] 입니다. 각 항목:",
    '{"kind": "assignment" | "exam" | "other", "title": "짧은 제목", "detail": "무엇을 어떻게 하는지 한두 문장", "due": "말한 마감·날짜(없으면 생략)", "at": "그 말이 나온 시각 mm:ss"}',
    "",
    "- 전사문에 실제로 있는 말만, 추측하지 않습니다. 같은 일을 여러 번 말했으면 하나로, 시각은 가장 자세히 말한 곳.",
    "",
    `강의: ${title}`,
    "",
    "전사문:",
    text,
  ].join("\n");
}

/**
 * WBS-070: the model's answer → candidates. Anything that is not a valid item
 * is dropped. The time is snapped to the transcript segment it falls in, and
 * the quote is that segment's own text, so the evidence never comes from the
 * model.
 */
export function parseMentions(answer: string, transcript: { id: string; segments: readonly { startMs: number; endMs: number; text: string }[] }): MentionCandidate[] {
  const from = answer.indexOf("["), to = answer.lastIndexOf("]");
  if (from < 0 || to <= from) return [];
  let raw: unknown;
  try { raw = JSON.parse(answer.slice(from, to + 1)); } catch { return []; }
  if (!Array.isArray(raw)) return [];
  const out: MentionCandidate[] = [];
  for (const entry of raw.slice(0, 50)) {
    const e = (entry ?? {}) as Record<string, unknown>;
    const m = typeof e.at === "string" ? /^(\d{1,3}):(\d{2})(?::(\d{2}))?$/.exec(e.at.trim()) : null;
    if (!m) continue;
    const ms = (m[3] !== undefined ? (+m[1]! * 3600 + +m[2]! * 60 + +m[3]) : (+m[1]! * 60 + +m[2]!)) * 1000;
    const segment = transcript.segments.find((s) => s.startMs <= ms && ms < Math.max(s.endMs, s.startMs + 1000)) ?? transcript.segments.toSorted((a, b) => Math.abs(a.startMs - ms) - Math.abs(b.startMs - ms))[0];
    if (!segment || Math.abs(segment.startMs - ms) > 60_000 && !(segment.startMs <= ms && ms <= segment.endMs)) continue;
    const parsed = MentionCandidate.safeParse({
      kind: e.kind, title: typeof e.title === "string" ? e.title.slice(0, 200) : e.title, detail: typeof e.detail === "string" ? e.detail.slice(0, 2000) : "",
      ...(typeof e.due === "string" && e.due.trim() ? { due: e.due.trim().slice(0, 200) } : {}),
      transcriptId: transcript.id, startMs: segment.startMs, quote: segment.text.slice(0, 1000),
    });
    if (parsed.success) out.push(parsed.data);
  }
  return out;
}

/** WBS-071: sentences per request, so a long lecture stays within one answer and a bad answer loses little. */
export const TRANSLATE_BATCH = 120;

/** Numbered sentences in, a JSON object of the same numbers out. */
export function translatePrompt(language: PreferredLanguage, lines: readonly string[]): string {
  return [
    `다음 강의 전사 문장들을 ${LANGUAGE_NAMES[language]}(${language})로 번역해 주세요. 전문 용어는 그 언어에서 흔히 쓰는 말로, 뜻을 더하거나 빼지 않습니다.`,
    "",
    'JSON 객체 하나만 출력합니다(앞뒤 설명·코드 블록 없이): {"1": "번역", "2": "번역", ...}. 번호는 아래와 같게, 모든 번호를 넣습니다.',
    "",
    ...lines.map((line, i) => `${i + 1}\t${line.replace(/\s+/g, " ").trim()}`),
  ].join("\n");
}

/** The answer → one translation per line, undefined where it is missing or not text. */
export function parseTranslation(answer: string, count: number): (string | undefined)[] {
  const from = answer.indexOf("{"), to = answer.lastIndexOf("}");
  let raw: Record<string, unknown> = {};
  if (from >= 0 && to > from) { try { raw = JSON.parse(answer.slice(from, to + 1)) as Record<string, unknown>; } catch { raw = {}; } }
  return Array.from({ length: count }, (_, i) => {
    const value = raw[String(i + 1)];
    return typeof value === "string" && value.trim() ? value.trim().slice(0, 5000) : undefined;
  });
}

/**
 * WBS-083/129: numbered transcript sentences in; only the sentences that need a
 * fix come back, with their numbers (an empty object when none do), so the
 * answer is a small fraction of the transcript.
 */
export function correctionPrompt(title: string, context: string, lines: readonly string[]): string {
  return [
    `다음은 대학 강의 "${title}"을 음성 인식으로 받아 적은 문장들입니다. 잘못 알아들은 단어(특히 전문 용어·영어 용어·고유 이름)와 띄어쓰기만 바로잡아 주세요.`,
    "말한 내용을 바꾸거나 요약하거나 덧붙이지 않습니다. 확실하지 않으면 고치지 않습니다. 아래 과목 자료 이름은 용어를 맞추는 참고용입니다.",
    "",
    '고친 문장만 출력합니다. JSON 객체 하나만(앞뒤 설명·코드 블록 없이): {"번호": "고친 문장 전체", ...}. 번호는 아래 번호 그대로 쓰고, 고칠 것이 없는 문장은 넣지 않습니다. 고칠 문장이 하나도 없으면 {}만 출력합니다.',
    "",
    "## 과목 자료 이름",
    context.slice(0, 4000) || "(없음)",
    "",
    "## 문장",
    ...lines.map((line, i) => `${i + 1}\t${line.replace(/\s+/g, " ").trim()}`),
  ].join("\n");
}

/** WBS-129: a fixed line further than this from the original (character similarity) is not a correction. */
export const CORRECTION_MIN_SIMILARITY = 0.5;
/** WBS-129: one changed place may insert or delete at most this many non-space characters on its own. */
export const CORRECTION_MAX_PURE_EDIT = 8;
/** WBS-129: one changed place may replace at most this many characters on either side. */
export const CORRECTION_MAX_REPLACE = 40;
/** WBS-129: lines longer than this (product of lengths) are not diffed and stay as they were. */
const DIFF_LIMIT = 4_000_000;

type Hunk = { from: number; to: number; insert: string };

/** Character-level LCS diff of a → b as the changed places (ranges of a and their replacement). */
function diffHunks(a: string, b: string): Hunk[] | undefined {
  const n = a.length, m = b.length;
  if (n * m > DIFF_LIMIT) return undefined;
  const w = m + 1, len = new Uint32Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--)
    len[i * w + j] = a[i] === b[j] ? len[(i + 1) * w + j + 1]! + 1 : Math.max(len[(i + 1) * w + j]!, len[i * w + j + 1]!);
  const hunks: Hunk[] = [];
  let i = 0, j = 0, open: Hunk | undefined;
  const close = () => { if (open) { hunks.push(open); open = undefined; } };
  while (i < n || j < m) {
    if (i < n && j < m && a[i] === b[j]) { close(); i++; j++; continue; }
    open ??= { from: i, to: i, insert: "" };
    if (j < m && (i >= n || len[i * w + j + 1]! >= len[(i + 1) * w + j]!)) { open.insert += b[j]; j++; }
    else { i++; open.to = i; }
  }
  close();
  return hunks;
}

const visible = (text: string) => text.replace(/\s/g, "").length;

/**
 * WBS-129: the answer to correctionPrompt → one line per input line, the
 * original with Claude's fixes applied, or undefined where nothing changes.
 * The fixed line is compared with the original and only small, local changes
 * (misheard words, spacing) are carried over; a rewritten, summarized or
 * mostly dropped line, an unknown number or an empty answer keeps the original.
 */
export function applyCorrections(answer: string, lines: readonly string[]): (string | undefined)[] {
  const proposed = parseTranslation(answer, lines.length);
  return lines.map((raw, i) => {
    const original = raw.replace(/\s+/g, " ").trim(), fixed = proposed[i]?.replace(/\s+/g, " ").trim();
    if (!original || !fixed || fixed === original) return undefined;
    const hunks = diffHunks(original, fixed);
    if (!hunks) return undefined;
    const kept = original.length - hunks.reduce((sum, h) => sum + (h.to - h.from), 0);
    if ((2 * kept) / (original.length + fixed.length) < CORRECTION_MIN_SIMILARITY) return undefined;
    let out = "", at = 0;
    for (const h of hunks) {
      const removed = original.slice(h.from, h.to);
      const pure = !removed || !h.insert;
      const accept = pure ? visible(removed + h.insert) <= CORRECTION_MAX_PURE_EDIT : removed.length <= CORRECTION_MAX_REPLACE && h.insert.length <= CORRECTION_MAX_REPLACE;
      out += original.slice(at, h.from) + (accept ? h.insert : removed);
      at = h.to;
    }
    out = (out + original.slice(at)).replace(/\s+/g, " ").trim();
    return out && out !== original ? out : undefined;
  });
}
