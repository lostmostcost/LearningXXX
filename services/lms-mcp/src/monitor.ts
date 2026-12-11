import { watchedSeconds } from "@learningxxx/collector/learning-map";
import { CookieJar, type StoredCookie } from "./cookie-jar.ts";
import type { CanvasHttp } from "../../../apps/desktop/host/src/assignment-submit.ts";
import { AuthExpiredError, CanvasTokenError, LmsSession, type LmsSources } from "./lms.ts";
import { buildAnnouncements, buildBriefing, buildCourses, buildLearningStatus, parseSeoulRange, QueryError, type QueryMeta } from "./queries.ts";
import { activeCourses, diffCourse, itemKey, itemUrl, kindLabel, readCourse, type Change, type CourseSnapshot, type Detail } from "./snapshot.ts";

/**
 * The 24-hour LMS watch: sign in with the saved school details, read every
 * course, record what changed. Runs from the cron and from `lms_collect_now`,
 * one at a time. Writes nothing to the LMS.
 */

export interface StoredChange extends Change {
  seq: number;
  at: string;
}

/** Durable Object SQLite in the Worker, a Map in tests. All calls are synchronous. */
export interface MonitorStore {
  getValue<T>(key: string): T | undefined;
  setValue(key: string, value: unknown): void;
  deleteValue(key: string): void;
  courses(): CourseSnapshot[];
  /** Replaces every course reading at once. */
  saveCourses(courses: readonly CourseSnapshot[]): void;
  addChanges(changes: readonly Change[], at: string): void;
  changesSince(seq: number, limit: number): StoredChange[];
  latestChanges(limit: number): StoredChange[];
  lastSeq(): number;
  pruneChanges(before: string): void;
}

export interface Credentials {
  schoolId: string;
  password: string;
  /** Optional Canvas access token (Canvas 설정 → 승인된 통합), used for Canvas instead of the cookies. */
  canvasToken?: string | undefined;
}

export interface RunResult {
  at: string;
  reason: string;
  outcome: "ok" | "partial" | "login_rejected" | "login_blocked" | "login_failed" | "no_credentials" | "failed";
  /** Korean, for the owner; never an id, password, cookie or URL. */
  message: string;
  courses: number;
  changes: number;
  /** Login steps and HTTP statuses (school-login.ts trace), for diagnosing the school sign-in from Cloudflare. */
  trace: string[];
}

interface LoginBlock {
  /** SHA-256 of the refused id and password: a new secret clears the block. */
  fingerprint: string;
  at: string;
}

/** The LMS cannot be used for writing now; the message is Korean, for the owner. */
export class LmsUnavailable extends Error {}

const KEEP_CHANGES_DAYS = 180;
/** Days ahead that count as "upcoming" in the overview. */
const UPCOMING_DAYS = 14;
/** Max lecture videos whose live watched seconds are fetched in one call (Worker subrequest budget). */
const MAX_PROGRESS_DETAILS = 30;

async function mapLimit<T>(values: readonly T[], limit: number, work: (value: T) => Promise<void>): Promise<void> {
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < values.length; i = next++) await work(values[i]!);
  };
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, worker));
}

async function fingerprint(c: Credentials): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${c.schoolId}\u0000${c.password}`));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export interface MonitorOptions {
  store: MonitorStore;
  credentials: () => Credentials | undefined;
  fetch?: typeof globalThis.fetch;
  now?: () => Date;
  /** Tests replace the LMS reads; the Worker uses the signed-in session's. */
  sources?: (session: LmsSession) => LmsSources;
  /** Tests replace live attendance_item reads for `includeProgress`. */
  attendanceItem?: (courseId: string, contentId: string) => Promise<unknown>;
}

export class Monitor {
  readonly #o: MonitorOptions;
  #running: Promise<RunResult> | undefined;
  #lock: Promise<unknown> = Promise.resolve();

  constructor(options: MonitorOptions) {
    this.#o = options;
  }

  #now(): Date {
    return (this.#o.now ?? (() => new Date()))();
  }

  run(reason: string): Promise<RunResult> {
    this.#running ??= this.#exclusive(() => this.#run(reason)).finally(() => { this.#running = undefined; });
    return this.#running;
  }

  /** One LMS sign-in at a time: a check and a submission never share or race the cookie jar. */
  #exclusive<T>(work: () => Promise<T>): Promise<T> {
    const next = this.#lock.catch(() => undefined).then(work);
    this.#lock = next;
    return next;
  }

  /**
   * Signs in (the same rules as a check: a refused login is never retried) and
   * hands `work` the LMS for writing. Throws LmsUnavailable, in Korean, when it cannot.
   */
  withLms<T>(work: (http: CanvasHttp) => Promise<T>): Promise<T> {
    return this.withSession((session) => work(session.canvasHttp()));
  }

  /**
   * As withLms, with the whole signed-in session (lecture files, the viewer's report).
   * If a cached session is rejected mid-work (AuthExpiredError), clears the stale
   * cookies and retries once with a fresh sign-in.
   */
  withSession<T>(work: (session: LmsSession) => Promise<T>): Promise<T> {
    return this.#exclusive(async () => {
      const credentials = this.#o.credentials();
      if (!credentials) throw new LmsUnavailable("학교 학번·비밀번호가 Worker 비밀값에 없습니다.");
      const fp = await fingerprint(credentials);
      const block = this.#o.store.getValue<LoginBlock>("loginBlock");
      if (block && block.fingerprint === fp) throw new LmsUnavailable("학교가 저장된 학번·비밀번호를 거절해 서버가 멈춰 있습니다. 비밀값을 고친 뒤 다시 시도하세요.");
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const { jar, session, saveJar } = this.#session(credentials, []);
        const hadCached = session.token() !== undefined;
        const login = await session.ensureSignedIn(credentials);
        saveJar();
        if (login === "rejected") {
          this.#o.store.setValue("loginBlock", { fingerprint: fp, at: this.#now().toISOString() } satisfies LoginBlock);
          throw new LmsUnavailable("학교가 저장된 학번·비밀번호를 거절했습니다. 계정 잠금을 막으려고 멈춥니다.");
        }
        if (login !== "signed_in") throw new LmsUnavailable("학교 로그인을 끝내지 못했습니다. 잠시 뒤 다시 시도하세요.");
        try {
          const out = await work(session);
          saveJar();
          return out;
        } catch (error) {
          if (error instanceof AuthExpiredError) {
            jar.clear();
            saveJar();
            if (hadCached && attempt === 0) continue;
          } else {
            saveJar();
          }
          throw error;
        }
      }
      throw new LmsUnavailable("학교 로그인이 만료되었습니다. 잠시 뒤 다시 시도하세요.");
    });
  }

  #session(credentials: Credentials, trace: string[]) {
    const { store } = this.#o;
    const jar = new CookieJar({ saved: store.getValue<StoredCookie[]>("cookies") ?? [], now: () => this.#now().getTime(), ...(this.#o.fetch ? { fetch: this.#o.fetch } : {}) });
    const session = new LmsSession(jar, { now: () => this.#now().getTime(), trace: (s) => trace.push(s), canvasToken: credentials.canvasToken, ...(this.#o.fetch ? { fetch: this.#o.fetch } : {}) });
    return { jar, session, saveJar: () => store.setValue("cookies", jar.toJSON()) };
  }

  /** A line in the change log that did not come from reading the LMS (a submission the server made). */
  record(change: Change): void {
    this.#o.store.addChanges([change], this.#now().toISOString());
  }

  async #run(reason: string): Promise<RunResult> {
    const { store } = this.#o;
    const now = this.#now();
    const trace: string[] = [];
    const result = (outcome: RunResult["outcome"], message: string, courses = 0, changes = 0): RunResult => {
      const r: RunResult = { at: now.toISOString(), reason, outcome, message, courses, changes, trace };
      store.setValue("lastRun", r);
      if (outcome === "ok" || outcome === "partial") store.setValue("lastGoodRun", r.at);
      return r;
    };
    const credentials = this.#o.credentials();
    if (!credentials) return result("no_credentials", "학교 학번·비밀번호가 Worker 비밀값(KHU_ID, KHU_PASSWORD)에 없습니다.");
    const fp = await fingerprint(credentials);
    const block = store.getValue<LoginBlock>("loginBlock");
    if (block && block.fingerprint === fp) return result("login_blocked", `학교가 ${block.at}에 이 학번·비밀번호를 거절해 멈춰 있습니다. 비밀번호를 바꿨다면 KHU_PASSWORD 비밀값을 다시 넣으세요(넣으면 다시 시도합니다).`);
    if (block) store.deleteValue("loginBlock");

    const { jar, session, saveJar } = this.#session(credentials, trace);
    const login = await session.ensureSignedIn(credentials);
    saveJar();
    if (login === "rejected") {
      store.setValue("loginBlock", { fingerprint: fp, at: now.toISOString() } satisfies LoginBlock);
      return result("login_rejected", "학교가 저장된 학번·비밀번호를 거절했습니다. 계정 잠금을 막으려고 다시 시도하지 않고 멈춥니다. KHU_PASSWORD 비밀값을 고치면 다시 시작합니다.");
    }
    if (login !== "signed_in") return result("login_failed", "학교 로그인을 끝내지 못했습니다(거절은 아님). 다음 확인 때 다시 시도합니다.");

    const sources = (this.#o.sources ?? ((s) => s.sources()))(session);
    try {
      const listed = activeCourses(await sources.courses());
      const previous = new Map(store.courses().map((c) => [c.id, c]));
      const firstRun = previous.size === 0;
      const next: CourseSnapshot[] = [];
      const changes: Change[] = [];
      for (const course of listed) {
        const reading = await readCourse(sources, course, previous.get(course.id), now);
        next.push(reading);
        // The first run only learns the semester; nothing in it is "new".
        if (!firstRun) changes.push(...diffCourse(previous.get(course.id), reading));
      }
      store.saveCourses(next);
      store.addChanges(changes, now.toISOString());
      store.pruneChanges(new Date(now.getTime() - KEEP_CHANGES_DAYS * 86_400_000).toISOString());
      saveJar();
      const partial = next.filter((c) => c.errors.length).map((c) => `${c.name}(${c.errors.join("·")})`);
      return partial.length
        ? result("partial", `과목 ${next.length}개를 읽었고 변화 ${changes.length}건. 일부를 읽지 못해 이전 내용을 유지: ${partial.join(", ")}`, next.length, changes.length)
        : result("ok", firstRun ? `처음 확인: 과목 ${next.length}개를 기억했습니다. 다음 확인부터 변화를 기록합니다.` : `과목 ${next.length}개 확인, 변화 ${changes.length}건.`, next.length, changes.length);
    } catch (error) {
      if (error instanceof CanvasTokenError) {
        saveJar();
        return result("login_failed", error.message);
      }
      if (error instanceof AuthExpiredError) {
        jar.clear();
        saveJar();
        return result("login_failed", "읽는 중 학교 로그인이 만료됐습니다. 다음 확인 때 다시 로그인합니다.");
      }
      return result("failed", "LMS를 읽지 못했습니다. 다음 확인 때 다시 시도합니다.");
    }
  }

  status(): { lastRun: RunResult | undefined; lastGoodRun: string | undefined; loginBlocked: boolean; courses: number; lastChange: number } {
    const { store } = this.#o;
    return {
      lastRun: store.getValue<RunResult>("lastRun"),
      lastGoodRun: store.getValue<string>("lastGoodRun"),
      loginBlocked: store.getValue<LoginBlock>("loginBlock") !== undefined,
      courses: store.courses().length,
      lastChange: store.lastSeq(),
    };
  }

  changes(since = 0, limit = 50, max = 200): { changes: StoredChange[]; next: number } {
    const list = this.#o.store.changesSince(since, Math.min(Math.max(limit, 1), max));
    return { changes: list, next: list.at(-1)?.seq ?? since };
  }

  /** Newest `limit` changes, oldest first, for `서버/변화 기록.jsonl`. */
  latestChanges(limit = 5000): StoredChange[] {
    return this.#o.store.latestChanges(Math.max(1, limit));
  }

  /** Per course: what is due soon and not done, missed work, absences, the total. */
  overview(): Record<string, unknown> {
    const now = this.#now().getTime();
    const horizon = now + UPCOMING_DAYS * 86_400_000;
    const courses = this.#o.store.courses().map((c) => {
      const open = c.items.filter((i) => {
        const done = i.kind === "assignment" || i.kind === "quiz" ? i.submission?.state !== undefined && i.submission.state !== "unsubmitted" : i.usesAttendance ? i.attendance === "attendance" : i.completed === true;
        return !done;
      });
      const upcoming = open
        .filter((i) => i.dueAt && Date.parse(i.dueAt) >= now && Date.parse(i.dueAt) <= horizon && i.period !== "not_open")
        .sort((a, b) => Date.parse(a.dueAt!) - Date.parse(b.dueAt!))
        .map((i) => ({ ref: itemKey(i), kind: kindLabel(i.kind), title: i.title, dueAt: i.dueAt, ...(i.weekLabel ? { week: i.weekLabel } : {}) }));
      const missed = c.items.filter((i) => i.submission?.missing).map((i) => ({ ref: itemKey(i), title: i.title }));
      const absent = c.items.filter((i) => i.attendance === "absent").map((i) => ({ ref: itemKey(i), title: i.title }));
      const behind = c.items.filter((i) => i.kind === "video" && i.usesAttendance && i.attendance !== "attendance" && i.period === "open").map((i) => ({ ref: itemKey(i), title: i.title, dueAt: i.dueAt }));
      return {
        courseId: c.id,
        name: c.name,
        readAt: c.takenAt,
        upcoming,
        lecturesToWatch: behind,
        missed,
        absent,
        total: c.grade ?? null,
        recentAnnouncements: c.announcements.slice(0, 3).map((a) => ({ ref: a.ref, title: a.title, postedAt: a.postedAt })),
        ...(c.errors.length ? { unreadParts: c.errors } : {}),
      };
    });
    return { asOf: new Date(now).toISOString(), upcomingDays: UPCOMING_DAYS, courses };
  }

  /** One announcement's or assignment's text, or one item's state. */
  get(courseId: string, ref: string): { course: string; item?: unknown; detail?: Detail; url?: string } | undefined {
    const c = this.#o.store.courses().find((x) => x.id === courseId);
    if (!c) return undefined;
    const item = c.items.find((i) => itemKey(i) === ref);
    const detail = c.details[ref];
    if (!item && !detail) return undefined;
    const notice = c.announcements.find((a) => a.ref === ref);
    const url = notice?.url ?? (item ? itemUrl(c.id, item) : undefined);
    return { course: c.name, ...(item ? { item } : {}), ...(detail ? { detail } : {}), ...(url ? { url } : {}) };
  }

  #queryMeta(): QueryMeta {
    const creds = this.#o.credentials();
    return {
      lastGoodRun: this.#o.store.getValue<string>("lastGoodRun"),
      loginBlocked: this.#o.store.getValue<LoginBlock>("loginBlock") !== undefined,
      access: {
        schoolSignIn: Boolean(creds?.schoolId && creds?.password),
        canvasToken: Boolean(creds?.canvasToken),
      },
    };
  }

  async #refreshIfRequested(fresh?: boolean): Promise<void> {
    if (!fresh) return;
    const result = await this.run("요청");
    if (result.outcome !== "ok" && result.outcome !== "partial") throw new QueryError(result.message);
  }

  /** Date-range briefing in Asia/Seoul (default today..+6d, max 31d). */
  async briefing(input: { from?: string | undefined; to?: string | undefined; fresh?: boolean | undefined } = {}) {
    parseSeoulRange(input, this.#now().getTime());
    await this.#refreshIfRequested(input.fresh);
    return buildBriefing(this.#o.store.courses(), this.#queryMeta(), input, this.#now().getTime());
  }

  /** Active courses list with IDs, LMS URLs and totals. */
  async courses(input: { fresh?: boolean | undefined } = {}) {
    await this.#refreshIfRequested(input.fresh);
    return buildCourses(this.#o.store.courses(), this.#queryMeta());
  }

  /** Full learning status for one course (optionally with live watched seconds), or all courses' summary + pending items. */
  async learningStatus(input: { courseId?: string | undefined; includeProgress?: boolean | undefined; fresh?: boolean | undefined } = {}) {
    await this.#refreshIfRequested(input.fresh);
    const courses = this.#o.store.courses();
    const wanted = input.courseId?.trim() || undefined;
    const target = wanted ? courses.find((c) => c.id === wanted) : undefined;
    if (wanted && !target) throw new QueryError("수강 과목 목록에 없는 과목입니다. lms_courses로 과목 ID를 확인하세요.");

    let progress: Map<string, number> | undefined;
    let progressError: string | undefined;
    if (target && input.includeProgress) {
      const entries = Object.entries(target.videoDetailIds ?? {}).slice(0, MAX_PROGRESS_DETAILS);
      if (!entries.length) {
        if (target.items.some((i) => i.kind === "video") && !target.videoDetailIds) {
          progressError = "영상 시청 시간을 읽으려면 fresh=true 또는 lms_collect_now로 먼저 한 번 갱신하세요.";
        }
      } else {
        const readProgress = new Map<string, number>();
        try {
          await this.withSession(async (session) => {
            const read = this.#o.attendanceItem ?? ((cid: string, id: string) => session.attendanceItem(cid, id));
            await mapLimit(entries, 4, async ([ref, contentId]) => {
              try {
                const sec = watchedSeconds(await read(target.id, contentId));
                if (sec !== undefined) readProgress.set(ref, sec);
              } catch (error) {
                if (error instanceof AuthExpiredError) throw error;
              }
            });
          });
          progress = readProgress;
        } catch (error) {
          if (error instanceof AuthExpiredError) {
            this.#o.store.setValue("cookies", []);
            progressError = "학교 로그인이 만료되어 영상 시청 시간을 읽지 못했습니다. 잠시 뒤 다시 시도하세요.";
          } else {
            progressError = error instanceof LmsUnavailable ? error.message : "영상 시청 시간을 읽지 못했습니다.";
          }
        }
      }
    }
    return buildLearningStatus(courses, this.#queryMeta(), { courseId: wanted, progress, progressError }, this.#now().getTime());
  }

  /** Recent announcements across courses (excerpt, author, read state, attachments, link), or one announcement in full. */
  async announcements(input: { courseId?: string | undefined; announcementId?: string | undefined; days?: number | undefined; unreadOnly?: boolean | undefined; fresh?: boolean | undefined } = {}) {
    if (input.announcementId?.trim() && !input.courseId?.trim()) {
      throw new QueryError("공지 전문을 읽으려면 courseId도 함께 지정하세요.");
    }
    await this.#refreshIfRequested(input.fresh);
    return buildAnnouncements(this.#o.store.courses(), this.#queryMeta(), input, this.#now().getTime());
  }
}
