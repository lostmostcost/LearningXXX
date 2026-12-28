import { SCHEMA_VERSION, type AppError, type IpcChannel, type IpcRequest, type IpcResponse, type IpcResult, type Recording } from "@learningxxx/contracts";
import { readFile } from "node:fs/promises";
import { basename, extname } from "node:path";
import { classesOn, type Briefing, type BriefingItem } from "../briefing.ts";
import { seoul } from "../drive/course-docs.ts";
import { htmlToText } from "../week-notes.ts";
import type { LocalEntry } from "../drive/projection.ts";
import type { SaveRequest, Saved } from "../student-files.ts";
import type { RecordingCommand } from "../recording-remote.ts";
import { match, parts, toQuery, type Hit } from "./search.ts";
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
  /** The text of each page of a PDF; undefined when it cannot be read. */
  pdfPages: (path: string) => Promise<string[] | undefined>;
  /** Reads every course from the LMS again; answers when it ended, or that it is still running. */
  collect: () => Promise<"done" | "running">;
  recorder: {
    active: () => { recording: Recording; savedMs: number; transcribedMs: number } | undefined;
    run: (command: RecordingCommand) => Promise<{ error?: string | undefined } | "waiting">;
  };
  files: { save: (request: SaveRequest) => Promise<Saved>; find: (path: string) => Promise<LocalEntry | undefined>; changed: (courseId: string) => void };
  /** Brings the app forward with this file on the assignment's submit screen; the student decides there. */
  openSubmission: (target: { courseId: string; resourceId: string; fileId: string }) => void;
  now?: () => Date;
}

export interface FolderFile { path: string; folder: string; name: string; category: string; week?: string | undefined; /** The student's own file: its record in the app. */ id?: string | undefined }

export const toolError = (message: string, code: AppError["code"] = "INVALID_REQUEST") => Object.assign(new Error(message), { appError: { code, message, retryable: false } satisfies AppError });

const NOTICE_CHARS = 400;
/** A first search takes many PDFs apart; what is left is told and done by the next call. */
const SEARCH_MS = 35_000;
const names = (list: string[]) => `${list.slice(0, 10).join(", ")}${list.length > 10 ? ` 외 ${list.length - 10}개` : ""}`;
/** One answer stays below what Claude Code takes from a tool at once (25,000 tokens; Korean is about one token a letter). */
const MAX_CHARS = 14_000;
const TEXT = new Set([".md", ".txt", ".html", ".htm", ".csv", ".json", ".py", ".js", ".ts", ".c", ".cpp", ".h", ".java", ".srt", ".vtt", ".tex"]);
const CATEGORY: Record<string, string> = { material: "LMS 자료", external: "학생이 추가한 자료", note: "전사·정리본·공지·과제 안내", memo: "내 메모", course: "과목 문서", assignment: "과제 파일", output: "만든 결과물", media: "녹음·영상" };
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;
const length = (ms: number) => { const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60; return `${h ? `${h}시간 ` : ""}${h || m ? `${m}분 ` : ""}${s % 60}초`; };
const percent = (p: number | undefined) => p === undefined ? {} : { 진행: `${Math.round(p * 100)}%` };
const plain = (s: string) => s.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const weekNumber = (s: string) => { const n = /(\d+)\s*주/.exec(s)?.[1] ?? /^\s*(\d+)\s*$/.exec(s)?.[1]; return n === undefined ? undefined : Number(n); };
/** "3", "3주차" and "제3주차" are the same week; 1 is not 10. */
const sameWeek = (asked: string, week: string | undefined) => week !== undefined && (week === asked || weekNumber(asked) !== undefined && weekNumber(asked) === weekNumber(week));
const when = (iso: string | null | undefined) => iso ? seoul(iso) : null;

/** Recordings that ended some other way than the student's own stop. */
const STOPPED: Partial<Record<NonNullable<Recording["stopReason"]>, string>> = { device_lost: "마이크 연결이 끊겨 멈춤", app_closing: "앱이 종료되어 멈춤", sleep: "Mac이 잠자기에 들어가 멈춤", disk_full: "저장 공간이 부족해 멈춤", access_lost: "계정이 바뀌어 멈춤", page_closed: "앱 창이 닫혀 멈춤", crashed: "앱이 갑자기 꺼져 그때까지만 저장됨" };

export function createToolRunner(deps: ToolDeps) {
  const clock = () => (deps.now?.() ?? new Date()).getTime();
  const invoke = async <C extends IpcChannel>(channel: C, payload: IpcRequest<C>): Promise<IpcResponse<C>> => {
    const result = await deps.handle({ schemaVersion: SCHEMA_VERSION, channel, payload });
    if (!result.ok) throw Object.assign(new Error(result.error.message), { appError: result.error });
    return result.data as IpcResponse<C>;
  };
  const pagesOf = async (path: string) => await deps.pdfPages(path) ?? (() => { throw toolError("이 PDF의 글을 읽지 못했습니다(암호가 걸렸거나 손상됨). path의 파일을 직접 열어 보세요."); })();
  /** The course the student means: its id, its name, or a part of the name only one course has. */
  const courseOf = async (asked: string) => {
    const { courses } = await deps.briefing(1);
    const exact = courses.filter((c) => c.courseId === asked || plain(c.course) === plain(asked));
    // Every word of it, in any order and spacing: "논리회로 02분반" is "논리회로 (02분반)".
    const words = [plain(asked), ...asked.split(/\s+/).map(plain).filter(Boolean)];
    const found = exact.length ? exact : courses.filter((c) => plain(asked) !== "" && (plain(c.course).includes(words[0]!) || words.slice(1).every((w) => plain(c.course).includes(w))));
    if (found.length === 1) return found[0]!;
    throw toolError(found.length ? `'${asked}'에 맞는 과목이 여럿입니다: ${found.map((c) => c.course).join(", ")}. 하나를 골라 주세요.` : `'${asked}' 과목이 없습니다. 수강 과목: ${courses.map((c) => c.course).join(", ") || "없음"}`, "NOT_FOUND");
  };
  const weekOf = async (c: { courseId: string; course: string }, week: string) => {
    const weeks = (await invoke("library.manifest", { courseId: c.courseId })).manifest?.weeks ?? [];
    return weeks.find((w) => sameWeek(week, w.label)) ?? (() => { throw toolError(`${c.course}에 '${week}'가 없습니다. 주차: ${weeks.map((w) => w.label).join(", ") || "없음"}`, "NOT_FOUND"); })();
  };
  /** The assignment meant by a part of its name. */
  const assignmentOf = async (c: { courseId: string; course: string }, title: string) => {
    const { folders, files } = await invoke("assignment.files", { courseId: c.courseId });
    const exact = folders.filter((f) => plain(f.title) === plain(title)), found = exact.length ? exact : folders.filter((f) => plain(title) !== "" && plain(f.title).includes(plain(title)));
    if (found.length === 1) return { folder: found[0]!, files };
    throw toolError(found.length ? `'${title}'에 맞는 과제가 여럿입니다: ${found.map((f) => f.title).join(", ")}` : `${c.course}에 '${title}' 과제가 없습니다. 과제: ${folders.map((f) => f.title).join(", ") || "없음"}`, "NOT_FOUND");
  };
  /** Recordings and lecture videos of a course with how their transcription stands, newest first. */
  const mediaOf = async (courseId: string) => {
    const media = await invoke("media.list", { courseId });
    return media.assets.filter((a) => a.role === "original").toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map((asset) => {
      const job = media.jobs.filter((j) => j.sourceAssetId === asset.id).toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt))[0];
      const done = media.transcripts.some((t) => t.sourceAssetId === asset.id);
      const state = done ? "전사 완료" : !job ? "전사 안 함" : { queued: "전사 기다리는 중", running: "전사하는 중", succeeded: "전사 완료", failed: "전사 실패", cancelled: "전사 멈춤" }[job.status];
      return { asset, job, done, state };
    });
  };
  const engineNote = async () => {
    const [stt, queue] = [await invoke("stt.status", {}), await invoke("media.queue", {})];
    return { queue, note: stt.state !== "ready" ? `전사 엔진이 준비되지 않았습니다. 앱의 녹음·전사 화면에서 설치할 수 있습니다. (${stt.message})` : queue.transcriptionPaused ? "전사가 멈춰 있습니다. 앱 설정에서 꺼 두었거나 학생이 멈췄습니다." : undefined };
  };
  const now = () => (deps.now?.() ?? new Date()).toISOString();

  const titleOf = async (courseId: string) => (await deps.briefing(1)).courses.find((c) => c.courseId === courseId)?.course ?? "과목";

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
        오늘_수업: classesOn(b.classes, new Date(b.at)).map((c) => ({ 과목: c.course, 시간: `${c.start}–${c.end}`, ...(c.place ? { 강의실: c.place } : {}) })),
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
      const shown = week === undefined ? files : files.filter((f) => sameWeek(week, f.week));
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
    search: async ({ query, course, week }: { query: string; course?: string; week?: string }) => {
      const q = toQuery(query);
      if (!q.words.length) throw toolError("찾을 낱말을 적어 주세요.");
      const courses = course === undefined ? (await deps.briefing(1)).courses : [await courseOf(course)], end = clock() + SEARCH_MS;
      const found: { course: string; file: FolderFile; hits: (Hit & { 쪽?: number; from?: number })[] }[] = [], unread: string[] = [], later: string[] = [];
      for (const c of courses) {
        const { files } = await deps.folder(c.courseId);
        for (const file of files.filter((f) => week === undefined || sameWeek(week, f.week))) {
          const ext = extname(file.name).toLowerCase(), pdf = ext === ".pdf";
          if (!pdf && !TEXT.has(ext)) continue;
          if (pdf && clock() > end) { later.push(file.name); continue; }
          let places: { text: string; 쪽?: number; from?: number }[];
          if (pdf) {
            const pages = await deps.pdfPages(file.path).catch(() => undefined);
            if (!pages || pages.every((p) => !p)) { unread.push(file.name); continue; }
            places = pages.map((text, i) => ({ text, 쪽: i + 1 }));
          } else {
            const raw = await readFile(file.path, "utf8").catch(() => ""), text = ext === ".html" || ext === ".htm" ? htmlToText(raw) : raw;
            places = parts(text);
          }
          const hits = places.flatMap(({ text, ...where }) => { const hit = match(text, q); return hit ? [{ ...hit, ...where }] : []; });
          if (hits.length) found.push({ course: c.course, file, hits });
        }
      }
      // Places with every word; only when there is none, those with some of them.
      const all = found.some((f) => f.hits.some((h) => h.words === q.words.length));
      const shown = found.map((f) => ({ ...f, hits: f.hits.filter((h) => !all || h.words === q.words.length).sort((a, b) => b.score - a.score) })).filter((f) => f.hits.length)
        .sort((a, b) => b.hits[0]!.score - a.hits[0]!.score || b.hits.length - a.hits.length);
      return {
        검색어: query, ...(all || !shown.length ? {} : { 참고: "모든 낱말이 함께 있는 곳은 없어 일부만 맞는 곳을 보여 준다" }),
        찾은_곳: shown.slice(0, 12).map((f) => ({
          ...(course === undefined ? { 과목: f.course } : {}), 파일: f.file.name, ...(f.file.week ? { 주차: f.file.week } : {}), path: f.file.path,
          내용: f.hits.slice(0, 3).map(({ 쪽, from, text }) => ({ ...(쪽 === undefined ? { from } : { 쪽 }), 글: text })),
          ...(f.hits.length > 3 ? { 더_있는_곳: f.hits.slice(3, 23).map((h) => h.쪽 ?? h.from).sort((a, b) => a! - b!).join(", ") } : {}),
        })),
        ...(shown.length > 12 ? { 더_있는_파일: `${shown.length - 12}개. 과목이나 주차를 좁히거나 낱말을 더 주세요` } : {}),
        ...(unread.length ? { 글이_없어_못_찾은_PDF: names(unread) } : {}),
        ...(later.length ? { 아직_안_읽은_PDF: `${names(later)}. 같은 검색을 다시 부르면 이어서 읽는다` } : {}),
      };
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
    recording_start: async ({ course, week }: { course: string; week?: string }) => {
      const busy = deps.recorder.active();
      if (busy) throw toolError(`이미 녹음 중입니다(${await titleOf(busy.recording.courseId)}, 저장된 길이 ${length(busy.savedMs)}). 먼저 recording_stop으로 끝내야 합니다.`, "RUN_ALREADY_ACTIVE");
      const c = await courseOf(course), weeks = (await invoke("library.manifest", { courseId: c.courseId })).manifest?.weeks ?? [];
      const chosen = week === undefined ? undefined : await weekOf(c, week);
      const answer = await deps.recorder.run({ action: "start", courseId: c.courseId, ...(chosen ? { weekId: chosen.id } : {}) }), active = deps.recorder.active();
      if (answer === "waiting" && !active) return "아직 녹음이 시작되지 않았습니다. Mac 화면에 마이크 사용을 묻는 창이 떠 있으면 학생이 허용을 눌러야 합니다. 허용하면 녹음이 시작되니 recording_status로 확인하세요.";
      if (!active) throw toolError(answer !== "waiting" && answer.error || "녹음을 시작하지 못했습니다. 앱 창에서 확인해 주세요.");
      const place = weeks.find((w) => w.id === active.recording.weekId)?.label;
      return { 상태: "녹음 중", 과목: c.course, 주차: place ?? "정하지 못함(앱의 녹음·전사 화면에서 나중에 고를 수 있음)", 시작: when(active.recording.startedAt), 안내: "앱 창을 닫아도 녹음은 계속된다. Mac이 잠자기에 들어가면 녹음이 끝나므로 덮개를 열어 둔다." };
    },
    recording_status: async ({ course }: { course?: string }) => {
      const active = deps.recorder.active(), { queue, note } = await engineNote(), c = course === undefined ? undefined : await courseOf(course);
      const list = c && await mediaOf(c.courseId);
      const stops = c ? (await invoke("recording.list", { courseId: c.courseId })).recordings : [];
      return {
        녹음: active ? { 상태: "녹음 중", 과목: await titleOf(active.recording.courseId), 시작: when(active.recording.startedAt), 저장된_길이: length(active.savedMs), 전사된_길이: length(active.transcribedMs) } : "녹음하고 있지 않음",
        진행_중인_작업: queue.items.map((i) => ({ 종류: { transcription: "전사", download: "강의 영상 받기", claude: "앱의 정리 작업", import: "가져오기" }[i.kind], 제목: i.title, ...(i.courseTitle ? { 과목: i.courseTitle } : {}), 상태: i.status === "running" ? "진행 중" : "기다리는 중", ...percent(i.progress) })),
        ...(note ? { 전사_안내: note } : {}),
        ...(c && list ? { 과목: c.course, 녹음과_영상: list.slice(0, 60).map(({ asset, state, job }) => {
          const recording = asset.source.type === "recording" ? stops.find((r) => r.id === (asset.source as { recordingId: string }).recordingId) : undefined;
          return { 제목: asset.title, 종류: asset.source.type === "recording" ? "녹음" : "온라인 강의", ...(asset.durationMs ? { 길이: length(asset.durationMs) } : {}), 전사: state, ...(job?.status === "running" ? percent(job.progress) : {}), ...(recording?.stopReason && STOPPED[recording.stopReason] ? { 참고: STOPPED[recording.stopReason] } : {}) };
        }) } : {}),
      };
    },
    recording_stop: async () => {
      const before = deps.recorder.active();
      if (!before) throw toolError("진행 중인 녹음이 없습니다.", "NOT_FOUND");
      const { courseId, id } = before.recording;
      await deps.recorder.run({ action: "stop" });
      const saved = (await invoke("recording.list", { courseId })).recordings.find((r) => r.id === id);
      if (deps.recorder.active()?.recording.id === id || !saved || saved.status === "recording") throw toolError("녹음을 끝냈는지 확인하지 못했습니다. 앱 창을 확인해 주세요. 저장된 부분은 남아 있습니다.");
      if (saved.status === "failed") return "녹음된 소리가 없어 저장하지 않았습니다.";
      return { 상태: "저장함", 과목: await titleOf(courseId), 제목: saved.title, 길이: length(saved.durationMs ?? 0), 전사: (await engineNote()).note ?? "이 Mac에서 전사를 시작했다. recording_status로 진행을 볼 수 있고, 끝나면 materials에 전사문이 나온다." };
    },
    transcribe: async ({ course, title, resume }: { course: string; title: string; resume?: boolean }) => {
      const c = await courseOf(course), fits = (t: string) => plain(t).includes(plain(title));
      if (!plain(title)) throw toolError("제목을 알려 주세요.");
      const found = (await mediaOf(c.courseId)).filter((m) => fits(m.asset.title)), exact = found.filter((m) => plain(m.asset.title) === plain(title));
      const picked = exact.length ? exact : found;
      const videos = picked.length ? [] : (await invoke("media.videos", { courseId: c.courseId })).videos.filter((v) => fits(v.title));
      const names = [...picked.map((m) => m.asset.title), ...videos.map((v) => v.title)];
      if (names.length !== 1) throw toolError(names.length ? `'${title}'에 맞는 것이 여럿입니다: ${names.slice(0, 20).join(", ")}` : `${c.course}에 '${title}' 녹음이나 온라인 강의가 없습니다.`, "NOT_FOUND");
      const [media] = picked, [video] = videos;
      if (media?.done) return `'${media.asset.title}'은(는) 이미 전사했습니다. materials에서 전사문 파일을 찾을 수 있습니다.`;
      let { note } = await engineNote();
      if (resume) { await invoke("media.resumeTranscription", {}); ({ note } = await engineNote()); }
      if (video) await invoke("media.download", { courseId: c.courseId, sourceId: video.sourceId });
      else if (media?.job && ["failed", "cancelled"].includes(media.job.status)) await invoke("media.retry", { courseId: c.courseId, jobId: media.job.id });
      return { 요청: names[0], 상태: video ? "강의 영상을 받고 있다. 받으면 저절로 전사한다." : "전사 차례를 기다리거나 전사하고 있다.", ...(note ? { 전사_안내: note } : {}) };
    },
    assignments: async ({ course, title }: { course: string; title?: string }) => {
      const c = await courseOf(course), { folders } = title === undefined ? await invoke("assignment.files", { courseId: c.courseId }) : { folders: [(await assignmentOf(c, title)).folder] };
      const [{ files }, vault] = [await deps.folder(c.courseId), (await invoke("assignment.files", { courseId: c.courseId })).files];
      const ROLE = { reference: "참고 자료", draft: "초안", submission: "제출물" } as const;
      return { 과목: c.course, 과제: folders.map((f) => ({
        이름: f.title, 마감: when(f.dueAt) ?? "기한 없음", ...(f.kind === "custom" ? { 참고: "학생이 만든 과제 폴더. LMS 제출은 없음" } : {}),
        ...(() => { const guide = files.find((x) => x.category === "note" && plain(x.name) === plain(`[과제] ${f.title}.md`)); return guide ? { 안내: guide.path } : {}; })(),
        파일: vault.filter((v) => v.folderId === f.id).map((v) => ({ 이름: v.title, 종류: ROLE[v.role], 저장: when(v.updatedAt), path: files.find((x) => x.id === v.id)?.path ?? null })),
      })) };
    },
    save_file: async ({ course, week, assignment, kind, ...rest }: { course: string; week?: string; assignment?: string; kind?: "draft" | "reference"; name?: string; text?: string; path?: string; replace?: boolean }) => {
      const c = await courseOf(course), place = week === undefined ? undefined : await weekOf(c, week), folder = assignment === undefined ? undefined : (await assignmentOf(c, assignment)).folder;
      const saved = await deps.files.save({ courseId: c.courseId, weekId: place?.id, assignment: folder?.title, role: kind, ...rest });
      if (saved.how === "unchanged") return "이미 앱에 있는 파일이고 바뀐 내용이 없어 저장하지 않았습니다.";
      deps.files.changed(c.courseId);
      if (saved.how === "memo") return `${c.course}의 내 메모에 반영했습니다.`;
      const at = (await deps.folder(c.courseId)).files.find((f) => f.id !== undefined && f.id === saved.id);
      return { 결과: { added: "새로 저장함", replaced: "같은 이름의 파일을 바꿈", edited: "고친 내용을 앱에 반영함", copied: "원본은 그대로 두고 학생의 파일로 따로 저장함" }[saved.how], 과목: c.course, ...(at?.week ? { 주차: at.week } : {}), ...(folder ? { 과제: folder.title } : {}), path: at?.path ?? null };
    },
    move_file: async ({ path, week, assignment, kind, name }: { path: string; week?: string; assignment?: string; kind?: "draft" | "reference"; name?: string }) => {
      const entry = await deps.files.find(path);
      if (!entry) throw toolError("앱에 있는 파일이 아닙니다. materials나 assignments로 path를 다시 확인하거나, 새 파일이면 save_file로 저장하세요.", "NOT_FOUND");
      const { edit, courseId } = entry, c = { courseId, course: await titleOf(courseId) };
      if (week === undefined && assignment === undefined && kind === undefined && name === undefined) throw toolError("바꿀 주차, 과제, 이름 가운데 하나를 주세요.");
      if (edit.type === "external") {
        if (assignment !== undefined || kind !== undefined) throw toolError("과목 자료를 과제 폴더에 넣으려면 save_file에 이 path와 assignment를 주세요.");
        await invoke("materials.change", { courseId, resourceId: edit.resourceId, ...(week === undefined ? {} : { weekId: (await weekOf(c, week)).id }), ...(name === undefined ? {} : { title: name }) });
      } else if ((edit.type === "assignment_ref" || edit.type === "assignment_draft") && edit.fileId) {
        if (week !== undefined) throw toolError("과제 파일은 주차가 아니라 과제 폴더에 있습니다. assignment를 주세요.");
        await invoke("assignment.changeFile", { courseId, fileId: edit.fileId, ...(assignment === undefined ? {} : { folderId: (await assignmentOf(c, assignment)).folder.id }), ...(kind === undefined ? {} : { role: kind }), ...(name === undefined ? {} : { name }) });
      } else throw toolError("LMS에서 온 자료, 전사문, 제출물, 앱이 만든 글은 옮기거나 이름을 바꿀 수 없습니다.");
      deps.files.changed(courseId);
      const id = edit.type === "external" ? edit.resourceId : edit.fileId, at = (await deps.folder(courseId)).files.find((f) => f.id === id);
      return { 결과: "옮김", 과목: c.course, path: at?.path ?? null };
    },
    add_to_memo: async ({ course, week, text }: { course: string; week?: string; text: string }) => {
      const c = await courseOf(course), place = { courseId: c.courseId, ...(week === undefined ? {} : { weekId: (await weekOf(c, week)).id }) };
      const memo = await invoke("memo.get", place);
      await invoke("memo.save", { ...place, text: memo.text.trim() ? `${memo.text.trimEnd()}\n\n${text.trim()}\n` : `${text.trim()}\n`, base: memo.updatedAt });
      deps.files.changed(c.courseId);
      return `${c.course}${week === undefined ? "" : ` ${week}`} 메모 끝에 덧붙였습니다.`;
    },
    my_todo: async ({ action, text, due }: { action: "add" | "done"; text: string; due?: string }) => {
      if (action === "add") {
        const at = due === undefined ? undefined : new Date(`${due.length === 10 ? `${due}T23:59` : due}:00+09:00`);
        if (at && Number.isNaN(at.getTime())) throw toolError("마감 날짜를 확인해 주세요.");
        const dueAt = at?.toISOString().replace(".000Z", "Z");
        await invoke("tasks.save", { text, ...(dueAt ? { dueAt } : {}) });
        return `나의 할 일에 적었습니다: ${text}${dueAt ? ` (마감 ${when(dueAt)})` : ""}`;
      }
      const open = (await invoke("tasks.list", {})).tasks.filter((t) => !t.done), exact = open.filter((t) => t.text === text), found = exact.length ? exact : open.filter((t) => plain(text) !== "" && plain(t.text).includes(plain(text)));
      if (found.length !== 1) throw toolError(found.length ? `맞는 할 일이 여럿입니다: ${found.map((t) => t.text).join(", ")}` : `그런 할 일이 없습니다. 남은 할 일: ${open.map((t) => t.text).join(", ") || "없음"}`, "NOT_FOUND");
      await invoke("tasks.save", { id: found[0]!.id, done: true });
      return `끝냈다고 표시했습니다: ${found[0]!.text}`;
    },
    prepare_submission: async ({ path }: { path: string }) => {
      const entry = await deps.files.find(path), edit = entry?.edit;
      if (!entry || !edit || !(edit.type === "assignment_ref" || edit.type === "assignment_draft") || !edit.fileId) throw toolError("과제 폴더에 저장한 파일만 제출할 수 있습니다. save_file에 assignment를 주어 먼저 저장하세요.", "NOT_FOUND");
      const fileId = edit.fileId, { folders, files } = await invoke("assignment.files", { courseId: entry.courseId }), folder = folders.find((f) => f.id === files.find((x) => x.id === fileId)?.folderId);
      if (!folder || folder.kind !== "lms") throw toolError("학생이 만든 과제 폴더라서 LMS에 낼 곳이 없습니다. LMS 과제 폴더로 옮겨 주세요.");
      const plan = await invoke("submit.prepareVaultFile", { courseId: entry.courseId, resourceId: folder.id, fileId }), a = plan.assignment;
      const facts = { 과제: folder.title, 파일: plan.fileName, 마감: when(a?.dueAt) ?? "기한 없음", 허용_형식: a?.extensions.length ? a.extensions.join(", ") : "제한 없음", 지금까지_제출: `${a?.attempt ?? 0}회${a?.allowedAttempts ? ` (최대 ${a.allowedAttempts}회)` : ""}`, ...(plan.warning ? { 주의: plan.warning } : {}) };
      if (plan.problem || !plan.planId) return { 결과: "이대로는 제출할 수 없음", 이유: plan.problem ?? "제출 조건을 확인하지 못했습니다.", ...facts };
      deps.openSubmission({ courseId: entry.courseId, resourceId: folder.id, fileId });
      return { 결과: "아직 제출하지 않았음. 앱에 제출 화면을 띄웠으니 학생이 과제와 파일을 보고 '지금 제출'을 눌러야 한다.", ...facts };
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
