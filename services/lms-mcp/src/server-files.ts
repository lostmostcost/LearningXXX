import type { DriveFile } from "./drive.ts";
import type { RunResult, StoredChange } from "./monitor.ts";

/**
 * What the Worker writes into `YOLO UNIV/서버/` (docs/specs/lms-remote-mcp.md):
 *
 * - `변화 기록.jsonl`: one change per line, oldest first, the last 180 days.
 *   `seq` only grows, so the Mac app notifies about lines past the last seq it saw.
 * - `LMS 현황.md`: the overview as Markdown, for people and for an AI reading Drive.
 * - `서버 상태.json`: when the Worker last checked and how it went.
 *
 * Never an id, password, cookie or token.
 */

export const CHANGE_LOG = "변화 기록.jsonl";
export const SUMMARY = "LMS 현황.md";
export const STATE = "서버 상태.json";

interface OverviewItem { ref: string; title: string; kind?: string; dueAt?: string; week?: string }
interface OverviewCourse {
  courseId: string;
  name: string;
  readAt: string;
  upcoming: OverviewItem[];
  lecturesToWatch: OverviewItem[];
  missed: OverviewItem[];
  absent: OverviewItem[];
  total: { currentScore: number | null; currentGrade: string | null } | null;
  recentAnnouncements: { ref: string; title: string; postedAt?: string }[];
  unreadParts?: string[];
}
export interface Overview { asOf: string; upcomingDays: number; courses: OverviewCourse[] }

export interface ServerState {
  lastRun: Omit<RunResult, "trace"> | undefined;
  lastGoodRun: string | undefined;
  loginBlocked: boolean;
  courses: number;
  lastChange: number;
}

/** "12월 14일 (일) 23:59" in Seoul time. */
export function seoulTime(iso: string | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const d = new Date(t + 9 * 3_600_000);
  const day = "일월화수목금토"[d.getUTCDay()];
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${day}) ${String(d.getUTCHours()).padStart(2, "0")}:${String(d.getUTCMinutes()).padStart(2, "0")}`;
}

const line = (s: string) => s.replace(/\s+/g, " ").trim();

function totalText(total: OverviewCourse["total"]): string {
  if (!total) return "";
  return [total.currentScore !== null ? `${total.currentScore}점` : "", total.currentGrade ?? ""].filter(Boolean).join(" ");
}

export function summaryMarkdown(overview: Overview, state: ServerState): string {
  const out: string[] = [
    "# LMS 현황",
    "",
    `YOLO UNIV LMS MCP 서버가 ${seoulTime(state.lastGoodRun ?? overview.asOf)}에 수집한 내용입니다. 마감은 ${overview.upcomingDays}일 안의 미완료만 적습니다.`,
    "이 파일은 서버가 LMS를 수집할 때마다 다시 씁니다. 고쳐도 다음 수집 때 덮어씁니다.",
    "",
  ];
  if (state.loginBlocked) out.push("> 학교가 저장된 학번·비밀번호를 거절해 확인을 멈췄습니다. 서버 비밀값을 고쳐야 다시 시작합니다.", "");
  if (!overview.courses.length) out.push("아직 읽은 과목이 없습니다.");
  for (const c of overview.courses) {
    out.push(`## ${line(c.name)}`, "");
    const total = totalText(c.total);
    if (total) out.push(`- 현재 점수: ${total}`);
    if (c.unreadParts?.length) out.push(`- 이번에 읽지 못한 부분: ${c.unreadParts.join(", ")} (이전 내용 유지)`);
    const list = (title: string, items: OverviewItem[], due = false) => {
      if (!items.length) return;
      out.push(`- ${title}`);
      for (const i of items) out.push(`  - ${[i.kind ? `[${i.kind}]` : "", line(i.title), due && i.dueAt ? `— ${seoulTime(i.dueAt)}` : "", i.week ? `(${i.week})` : ""].filter(Boolean).join(" ")}`);
    };
    list("다가오는 마감", c.upcoming, true);
    list("들어야 할 온라인 강의", c.lecturesToWatch, true);
    list("놓친 과제", c.missed);
    list("결석", c.absent);
    if (c.recentAnnouncements.length) {
      out.push("- 최근 공지");
      for (const a of c.recentAnnouncements) out.push(`  - ${line(a.title)}${a.postedAt ? ` (${seoulTime(a.postedAt)})` : ""}`);
    }
    if (out.at(-1) === "") out.push("- 할 일 없음");
    out.push("");
  }
  return `${out.join("\n").trimEnd()}\n`;
}

export function changeLog(changes: readonly StoredChange[]): string {
  return changes.map((c) => JSON.stringify({ seq: c.seq, at: c.at, courseId: c.courseId, course: c.courseName, kind: c.kind, ref: c.ref, title: c.title, detail: c.detail })).join("\n") + (changes.length ? "\n" : "");
}

export function serverFiles(input: { overview: Overview; changes: readonly StoredChange[]; state: ServerState }): DriveFile[] {
  return [
    { name: CHANGE_LOG, mimeType: "application/x-ndjson", text: changeLog(input.changes) },
    { name: SUMMARY, mimeType: "text/markdown", text: summaryMarkdown(input.overview, input.state) },
    { name: STATE, mimeType: "application/json", text: `${JSON.stringify({ format: 1, ...input.state }, null, 1)}\n` },
  ];
}
