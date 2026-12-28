import { SCHEMA_VERSION, type AppError, type IpcChannel, type IpcRequest, type IpcResponse, type IpcResult } from "@learningxxx/contracts";
import { readFile, stat } from "node:fs/promises";
import { basename, extname } from "node:path";
import type { Briefing, BriefingItem } from "../briefing.ts";
import { seoul } from "../drive/course-docs.ts";
import { htmlToText } from "../week-notes.ts";
import { TOOLS, type ToolName } from "./tool-list.ts";

/**
 * Runs a tool inside the app. Everything goes through the same router the
 * window uses, so the app's checks, account separation and test-mode limits
 * hold here too; this file only picks and words the answer.
 */
export interface ToolDeps {
  /** The app's router, behind the same gate as the window's requests. */
  handle: (envelope: unknown) => Promise<IpcResult<unknown>>;
  briefing: (noticeDays?: number) => Promise<Briefing>;
  /** Brings `~/YOLO UNIV` up to date for one course and lists its files. */
  folder: (courseId: string) => Promise<{ files: FolderFile[]; learning?: string | undefined }>;
  /** A file inside that folder. */
  locate: (path: string) => Promise<{ path: string; relative: string } | undefined>;
  pdfPages: (bytes: Uint8Array) => Promise<string[]>;
  /** Reads every course from the LMS again; answers when it ended, or that it is still running. */
  collect: () => Promise<"done" | "running">;
  now?: () => Date;
}

export interface FolderFile { path: string; folder: string; name: string; category: string; week?: string | undefined }

export const toolError = (message: string, code: AppError["code"] = "INVALID_REQUEST") => Object.assign(new Error(message), { appError: { code, message, retryable: false } satisfies AppError });

const NOTICE_CHARS = 400;
/** One answer stays below what Claude Code takes from a tool at once (25,000 tokens; Korean is about one token a letter). */
const MAX_CHARS = 14_000;
const TEXT = new Set([".md", ".txt", ".html", ".htm", ".csv", ".json", ".py", ".js", ".ts", ".c", ".cpp", ".h", ".java", ".srt", ".vtt", ".tex"]);
const CATEGORY: Record<string, string> = { material: "LMS 자료", external: "학생이 추가한 자료", note: "전사·정리본·공지·과제 안내", memo: "내 메모", course: "과목 문서", assignment: "과제 파일", output: "만든 결과물", media: "녹음·영상" };
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;
const when = (iso: string | null | undefined) => iso ? seoul(iso) : null;

export function createToolRunner(deps: ToolDeps) {
  const invoke = async <C extends IpcChannel>(channel: C, payload: IpcRequest<C>): Promise<IpcResponse<C>> => {
    const result = await deps.handle({ schemaVersion: SCHEMA_VERSION, channel, payload });
    if (!result.ok) throw Object.assign(new Error(result.error.message), { appError: result.error });
    return result.data as IpcResponse<C>;
  };
  const pdfs = new Map<string, string[]>();
  /** PDF text of the last few files: a review reads the same lecture many times. */
  const pagesOf = async (path: string) => {
    const s = await stat(path), key = `${path}:${s.size}:${s.mtimeMs}`, known = pdfs.get(key);
    if (known) return known;
    const pages = await deps.pdfPages(new Uint8Array(await readFile(path))).catch(() => { throw toolError("이 PDF의 글을 읽지 못했습니다(암호가 걸렸거나 손상됨). path의 파일을 직접 열어 보세요."); });
    pdfs.set(key, pages);
    if (pdfs.size > 8) pdfs.delete(pdfs.keys().next().value!);
    return pages;
  };
  /** The course the student means: its id, its name, or a part of the name only one course has. */
  const courseOf = async (asked: string) => {
    const { courses } = await deps.briefing(1), plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
    const exact = courses.filter((c) => c.courseId === asked || plain(c.course) === plain(asked));
    // Every word of it, in any order and spacing: "논리회로 02분반" is "논리회로 (02분반)".
    const words = [plain(asked), ...asked.split(/\s+/).map(plain).filter(Boolean)];
    const found = exact.length ? exact : courses.filter((c) => plain(asked) !== "" && (plain(c.course).includes(words[0]!) || words.slice(1).every((w) => plain(c.course).includes(w))));
    if (found.length === 1) return found[0]!;
    throw toolError(found.length ? `'${asked}'에 맞는 과목이 여럿입니다: ${found.map((c) => c.course).join(", ")}. 하나를 골라 주세요.` : `'${asked}' 과목이 없습니다. 수강 과목: ${courses.map((c) => c.course).join(", ") || "없음"}`, "NOT_FOUND");
  };
  const now = () => (deps.now?.() ?? new Date()).toISOString();

  const item = (t: BriefingItem) => ({
    과목: t.course, 할일: t.title, 종류: t.kind, 마감: when(t.until) ?? "기한 없음", 상태: t.state, ...(t.overdue ? { 참고: "마감이 지났지만 아직 낼 수 있음" } : {}),
    ...(t.opensAt ? { 열림: when(t.opensAt) } : {}), ...(t.week ? { 주차: t.week } : {}), courseId: t.courseId,
  });

  const run: Record<ToolName, (args: never) => Promise<unknown>> = {
    today: async ({ noticeDays }: { noticeDays?: number }) => {
      const b = await deps.briefing(noticeDays);
      if (!b.courses.length) throw toolError("앱에 모은 과목이 없습니다. YOLO UNIV 앱에서 학교 로그인을 하고 자료를 가져온 뒤 다시 물어봐 주세요.", "NOT_FOUND");
      return {
        지금: when(b.at),
        과목별_읽은_시각: b.courses.map((c) => ({ 과목: c.course, 할일과_출석: when(c.readAt) ?? "아직 읽지 않음(제출 여부를 모름)", 공지와_자료: when(c.collectedAt) ?? "아직 모으지 않음", ...(c.problems.length ? { 읽지_못한_것: c.problems } : {}) })),
        해야_할_일: b.todos.map(item), 나의_할_일: b.own.map((t) => ({ 할일: t.text, 마감: when(t.dueAt) ?? "기한 없음" })), 나중에_열리는_것: b.later.map(item),
        최근_공지: b.notices.map((n) => ({ 과목: n.course, 제목: n.title, 올라온_시각: when(n.postedAt), 본문: short(n.text, NOTICE_CHARS), ...(n.url ? { 원문: n.url } : {}) })),
      };
    },
    courses: async () => {
      const { courses } = await invoke("library.courses", {});
      const [b, timetable] = [await deps.briefing(), await invoke("timetable.get", {}).catch(() => undefined)];
      const mine = new Map(b.courses.map((c) => [c.courseId, c]));
      return {
        지금: when(now()),
        과목: await Promise.all(courses.filter((c) => mine.has(c.id)).map(async (c) => {
          const { manifest } = await invoke("library.manifest", { courseId: c.id });
          const meetings = timetable?.courses.find((t) => t.courseId === c.id)?.meetings ?? [];
          return {
            이름: mine.get(c.id)!.course, courseId: c.id, 수업: meetings.map((m) => `${m.day} ${m.start}–${m.end}${m.place ? ` ${m.place}` : ""}`),
            주차: [...(manifest?.weeks ?? [])].sort((x, y) => x.order - y.order).map((w) => w.label), 자료를_모은_시각: when(manifest?.generatedAt),
          };
        })),
      };
    },
    materials: async ({ course, week }: { course: string; week?: string }) => {
      const c = await courseOf(course), { files } = await deps.folder(c.courseId);
      const number = (s: string) => /(\d+)\s*주/.exec(s)?.[1] ?? /^\s*(\d+)\s*$/.exec(s)?.[1];
      const shown = week === undefined ? files : files.filter((f) => f.week !== undefined && (f.week === week || (number(week) !== undefined && Number(number(f.week)) === Number(number(week)))));
      if (week !== undefined && !shown.length) throw toolError(`'${week}'에 모은 파일이 없습니다. 파일이 있는 주차: ${[...new Set(files.flatMap((f) => f.week ? [f.week] : []))].join(", ") || "없음"}`, "NOT_FOUND");
      const folders = new Map<string, FolderFile[]>();
      for (const f of shown) folders.set(f.folder, [...(folders.get(f.folder) ?? []), f]);
      return { 과목: c.course, 자료를_모은_시각: when(c.collectedAt), 폴더: [...folders].map(([path, list]) => ({ path, 파일: list.map((f) => ({ 이름: f.name, 종류: CATEGORY[f.category] ?? f.category, path: f.path })) })) };
    },
    read_material: async ({ path, pages, from = 0 }: { path: string; pages?: string; from?: number }) => {
      const file = await deps.locate(path);
      if (!file) throw toolError("YOLO UNIV 폴더에 그런 파일이 없습니다. materials로 path를 다시 확인해 주세요.", "NOT_FOUND");
      const ext = extname(file.path).toLowerCase(), head = `파일: ${basename(file.path)}\npath: ${file.path}`;
      if (ext === ".pdf") {
        const all = await pagesOf(file.path), [a, b] = (pages ?? `1-${all.length}`).split("-").map(Number) as [number, number?];
        const last = Math.min(b ?? a, all.length);
        if (a < 1 || a > all.length || last < a) throw toolError(`이 PDF는 1쪽부터 ${all.length}쪽까지입니다.`);
        const out: string[] = []; let size = 0, n = a;
        for (; n <= last; n += 1) {
          const text = all[n - 1] || "(글자 없음: 그림이나 스캔한 쪽)";
          if (out.length && size + text.length > MAX_CHARS) break;
          out.push(`=== ${n}쪽 ===\n${short(text, MAX_CHARS)}`); size += text.length;
        }
        return `${head}\n전체 ${all.length}쪽 중 ${a}–${n - 1}쪽${n <= last ? ` (이어서 읽기: pages "${n}-${last}")` : ""}\n\n${out.join("\n\n")}`;
      }
      if (!TEXT.has(ext)) throw toolError(`${ext || "이"} 파일은 글로 읽을 수 없습니다. path의 파일을 직접 열어 보세요: ${file.path}`);
      const raw = await readFile(file.path, "utf8"), text = ext === ".html" || ext === ".htm" ? htmlToText(raw) : raw, end = from + MAX_CHARS;
      if (from > 0 && from >= text.length) throw toolError(`이 파일은 ${text.length}자입니다.`);
      return `${head}${text.length > end || from ? `\n전체 ${text.length}자 중 ${from}–${Math.min(end, text.length)}자${text.length > end ? ` (이어서 읽기: from ${end})` : ""}` : ""}\n\n${text.slice(from, end)}`;
    },
    learning_status: async ({ course, refresh }: { course: string; refresh?: boolean }) => {
      const c = await courseOf(course);
      if (refresh) await invoke("learning.status", { courseId: c.courseId, refresh: true });
      const { learning } = await deps.folder(c.courseId);
      if (!learning) throw toolError(`${c.course}의 학습 현황을 아직 읽지 않았습니다. refresh: true로 다시 불러 주세요.`, "NOT_FOUND");
      const read = (await deps.briefing(1)).courses.find((x) => x.courseId === c.courseId)?.readAt;
      return `앱이 LMS를 읽은 시각: ${when(read) ?? "모름"}\n\n${learning}`;
    },
    notices: async ({ course, days = 30, title }: { course?: string; days?: number; title?: string }) => {
      const only = course === undefined ? undefined : await courseOf(course), { notices } = await deps.briefing(days);
      const found = notices.filter((n) => (!only || n.courseId === only.courseId) && (!title || n.title.replace(/\s+/g, "").includes(title.replace(/\s+/g, ""))));
      let left = MAX_CHARS;
      const shown = found.filter((n) => { const fits = left > 0; left -= n.text.length + 200; return fits; });
      return { 기간: `최근 ${days}일`, 공지: shown.map((n) => ({ 과목: n.course, 제목: n.title, 올라온_시각: when(n.postedAt), 본문: short(n.text, MAX_CHARS) || "(본문 없음)", ...(n.url ? { 원문: n.url } : {}) })), ...(found.length > shown.length ? { 나머지: `${found.length - shown.length}개가 더 있습니다. course나 title로 좁혀 주세요.` } : {}) };
    },
    collect_now: async () => await deps.collect() === "done"
      ? "LMS에서 모든 과목을 새로 읽었습니다. today나 materials를 다시 부르면 새 내용이 나옵니다."
      : "아직 읽고 있습니다. 1분쯤 뒤에 today를 부르면 읽은 시각으로 끝났는지 알 수 있습니다.",
  };

  return async (name: string, args: unknown): Promise<string> => {
    const tool = TOOLS.find((t) => t.name === name);
    if (!tool) throw toolError("이 앱에는 없는 도구입니다. YOLO UNIV를 업데이트했다면 앱을 완전히 종료했다 다시 열고, Claude Code도 새로 시작해 주세요.");
    const input = tool.input.safeParse(args);
    if (!input.success) throw toolError(`도구에 준 값이 맞지 않습니다: ${input.error.issues.map((i) => `${i.path.join(".") || "값"} — ${i.message}`).join("; ")}`);
    const result = await run[tool.name](input.data as never);
    return typeof result === "string" ? result : JSON.stringify(result, null, 1);
  };
}
