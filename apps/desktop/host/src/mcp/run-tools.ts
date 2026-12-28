import { SCHEMA_VERSION, type AppError, type IpcChannel, type IpcRequest, type IpcResponse, type IpcResult } from "@learningxxx/contracts";
import type { Briefing, BriefingItem } from "../briefing.ts";
import { seoul } from "../drive/course-docs.ts";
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
  now?: () => Date;
}

export const toolError = (message: string, code: AppError["code"] = "INVALID_REQUEST") => Object.assign(new Error(message), { appError: { code, message, retryable: false } satisfies AppError });

const NOTICE_CHARS = 400;
const short = (text: string, max: number) => text.length > max ? `${text.slice(0, max)}…` : text;
const when = (iso: string | null | undefined) => iso ? seoul(iso) : null;

export function createToolRunner(deps: ToolDeps) {
  const invoke = async <C extends IpcChannel>(channel: C, payload: IpcRequest<C>): Promise<IpcResponse<C>> => {
    const result = await deps.handle({ schemaVersion: SCHEMA_VERSION, channel, payload });
    if (!result.ok) throw Object.assign(new Error(result.error.message), { appError: result.error });
    return result.data as IpcResponse<C>;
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
