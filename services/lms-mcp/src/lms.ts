import { CanvasClient, KHU_CANVAS_BASE_URL } from "@learningxxx/collector/canvas-client";
import { LearningXClient } from "@learningxxx/collector/learningx";
import type { CanvasHttp } from "../../../apps/desktop/host/src/assignment-submit.ts";
import { schoolLogin, type SchoolLoginResult } from "../../../apps/desktop/host/src/school-login.ts";
import type { CookieJar } from "./cookie-jar.ts";

/** Lecture files the Worker opens and saves (25 MB fits safely inside a 128 MB isolate); larger ones are the Mac app's. */
export const MAX_MATERIAL_BYTES = 25_000_000;
const UPLOAD_TIMEOUT_MS = 30_000;

/** The LearningX bearer token the school sign-in leaves (about 2 hours). */
const LEARNINGX_TOKEN = "xn_api_token";

/** Same rule as the app (lms-session.ts): a JWT that ends within a minute is already spent. */
export function tokenUsable(token: string, now = Date.now()): boolean {
  try {
    const part = token.split(".")[1] ?? "";
    const json = atob(part.replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(part.length / 4) * 4, "="));
    const { exp } = JSON.parse(json) as { exp?: unknown };
    return typeof exp !== "number" || exp * 1000 > now + 60_000;
  } catch {
    return true; // not a JWT we can read; let the server decide
  }
}

export class AuthExpiredError extends Error {
  constructor() {
    super("학교 로그인이 만료되었습니다.");
    this.name = "AuthExpiredError";
  }
}

export class CanvasTokenError extends Error {
  constructor() {
    super("저장된 CANVAS_TOKEN이 Canvas에서 거절되었습니다. 이캠퍼스 설정에서 새 토큰을 발급해 CANVAS_TOKEN 비밀값을 갱신하세요.");
    this.name = "CanvasTokenError";
  }
}

/** The LMS reads the monitor needs; the same calls the app makes (lms-session.ts createLearningSources). */
export interface LmsSources {
  courses: () => Promise<unknown[]>;
  modules: (courseId: string) => Promise<unknown[]>;
  assignments: (courseId: string) => Promise<unknown[]>;
  quizzes: (courseId: string) => Promise<unknown[]>;
  enrollments: (courseId: string) => Promise<unknown[]>;
  announcements: (courseId: string) => Promise<unknown[]>;
}

/**
 * The school sign-in and the LMS, through one cookie jar. The password is
 * passed in per sign-in and kept nowhere here. One sign-in attempt per call:
 * a refusal is reported, never retried (account-lockout guard, as in the app).
 */
export class LmsSession {
  readonly #jar: CookieJar;
  readonly #now: () => number;
  readonly #trace: (step: string) => void;

  readonly #canvasToken: string | undefined;
  readonly #fetch: typeof globalThis.fetch;

  /** `canvasToken`: the owner's own Canvas access token, if saved (Canvas 설정 → 승인된 통합). `fetch`: for the upload host only. */
  constructor(jar: CookieJar, options: { now?: () => number; trace?: (step: string) => void; canvasToken?: string | undefined; fetch?: typeof globalThis.fetch } = {}) {
    this.#jar = jar;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#canvasToken = options.canvasToken || undefined;
    this.#now = options.now ?? (() => Date.now());
    this.#trace = options.trace ?? (() => undefined);
  }

  token(): string | undefined {
    const value = this.#jar.get(KHU_CANVAS_BASE_URL, LEARNINGX_TOKEN);
    return value && tokenUsable(value, this.#now()) ? value : undefined;
  }

  async ensureSignedIn(credentials: { schoolId: string; password: string }): Promise<SchoolLoginResult> {
    if (this.token()) return "signed_in";
    this.#jar.clear();
    const result = await schoolLogin({
      fetch: this.#jar.fetch,
      cookie: async (url, name) => this.#jar.get(url, name),
      signedIn: async () => this.token() !== undefined,
      trace: this.#trace,
    }, credentials.schoolId, credentials.password);
    this.#trace(`canvas cookies: ${this.#jar.names(`${KHU_CANVAS_BASE_URL}/api/v1/`).join(",") || "-"}`);
    return result;
  }

  #learningxHeaders = (): Record<string, string> => {
    const token = this.token();
    return token ? { Authorization: `Bearer ${token}` } : {};
  };

  /**
   * The request-only school sign-in gives no Canvas web session (only
   * LearningX's cookies), so Canvas is read with the owner's Canvas token when
   * saved, else with the LearningX token, which Canvas's API also accepts.
   */
  canvas(): CanvasClient {
    return new CanvasClient({
      getAuthHeaders: async () => {
        const token = this.#canvasToken ?? this.token();
        return token ? { Authorization: `Bearer ${token}` } : {};
      },
      fetch: this.#jar.fetch,
    });
  }

  /**
   * Requests for handing in work (assignment-submit.ts): a path or a URL on the
   * LMS goes out signed in; the upload host Canvas names gets the file and
   * nothing of the sign-in. Redirects are left to the caller.
   */
  canvasHttp(): CanvasHttp {
    const lms = new URL(KHU_CANVAS_BASE_URL).origin;
    return {
      request: async (url, init) => {
        const target = new URL(url, KHU_CANVAS_BASE_URL);
        if (target.origin !== lms) {
          if (target.protocol !== "https:") throw new Error("업로드 주소가 https가 아닙니다.");
          return this.#fetch(target.toString(), { method: init.method, ...(init.body ? { body: init.body } : {}), redirect: "manual", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
        }
        const token = this.#canvasToken ?? this.token();
        return this.#jar.fetch(target.toString(), { method: init.method, ...(init.body ? { body: init.body } : {}), headers: { Accept: "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) }, redirect: "manual", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
      },
    };
  }

  /** Commons through the sign-in cookies, as the app downloads lecture files (collector learningx.ts). */
  materials(): LearningXClient {
    // A Worker has 128 MB: a larger lecture file is left to the Mac app.
    const timedFetch: typeof globalThis.fetch = (input, init) =>
      this.#jar.fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
    return new LearningXClient({ getToken: async () => this.token(), fetch: timedFetch, maxBytes: MAX_MATERIAL_BYTES });
  }

  /** The owner's Canvas user id and login id (the student number), for the viewer's report. */
  async profile(): Promise<{ id: string; login: string | undefined }> {
    const raw = await this.canvas().getObject("/api/v1/users/self/profile") as { id?: unknown; login_id?: unknown } | null;
    const id = typeof raw?.id === "number" || typeof raw?.id === "string" ? String(raw.id) : undefined;
    if (!id) throw new Error("LMS 사용자 정보를 읽지 못했습니다.");
    return { id, login: typeof raw?.login_id === "string" && raw.login_id ? raw.login_id : undefined };
  }

  /**
   * The report the LMS document viewer sends when a lecture file is opened
   * (seen from the app's hidden item window, 2026-12-11): an empty POST to
   * `…/sections/0/components/<item>/progress/forceSubmit`, signed in by the
   * session cookies only. Returns the HTTP status.
   */
  async reportViewed(r: { courseId: string; componentId: string; userId: string; login: string; contentId: string; contentType: string }): Promise<number> {
    const query = new URLSearchParams({ user_id: r.userId, user_login: r.login, content_id: r.contentId, content_type: r.contentType });
    const url = `${KHU_CANVAS_BASE_URL}/learningx/api/v1/courses/${encodeURIComponent(r.courseId)}/sections/0/components/${encodeURIComponent(r.componentId)}/progress/forceSubmit?${query}`;
    const response = await this.#jar.fetch(url, { method: "POST", headers: { Accept: "*/*", Origin: new URL(KHU_CANVAS_BASE_URL).origin }, redirect: "manual" });
    await response.body?.cancel();
    return response.status;
  }

  /** One LearningX attendance_item detail, used to read watched seconds for a lecture video. */
  async attendanceItem(courseId: string, contentId: string): Promise<unknown> {
    return this.#learningx(`courses/${encodeURIComponent(courseId)}/attendance_items/${encodeURIComponent(contentId)}`);
  }

  async #learningx(path: string): Promise<unknown> {
    const response = await this.#jar.fetch(`${KHU_CANVAS_BASE_URL}/learningx/api/v1/${path}`, { headers: { ...this.#learningxHeaders(), Accept: "application/json" }, redirect: "manual" });
    if (response.status === 401 || response.status === 403 || (response.status >= 300 && response.status < 400)) {
      this.#trace(`learningx ${path.split("?")[0]!.replace(/\d+/g, "#")} ${response.status}`);
      await response.body?.cancel();
      throw new AuthExpiredError();
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error(`LearningX ${response.status}`);
    }
    return response.json();
  }

  sources(): LmsSources {
    const canvas = this.canvas();
    const id = encodeURIComponent;
    const list = async (path: string) => {
      try {
        return await canvas.getList(path);
      } catch (error) {
        const appError = (error as { appError?: { code?: string; detail?: { httpStatus?: number } } }).appError;
        if (appError?.code === "AUTH_REQUIRED") {
          this.#trace(`canvas ${path.split("?")[0]!.replace(/\d+/g, "#")} ${appError.detail?.httpStatus ?? "?"}`);
          if (this.#canvasToken) throw new CanvasTokenError();
          throw new AuthExpiredError();
        }
        throw error;
      }
    };
    return {
      courses: () => list("/api/v1/courses?enrollment_state=active&enrollment_type=student&per_page=100"),
      modules: async (c) => {
        const v = await this.#learningx(`courses/${id(c)}/modules?include_detail=true`);
        return Array.isArray(v) ? v : [];
      },
      assignments: (c) => list(`/api/v1/courses/${id(c)}/assignments?include[]=submission&per_page=100`),
      quizzes: (c) => list(`/api/v1/courses/${id(c)}/quizzes?per_page=100`),
      enrollments: (c) => list(`/api/v1/courses/${id(c)}/enrollments?user_id=self&per_page=10`),
      announcements: (c) => list(`/api/v1/courses/${id(c)}/discussion_topics?only_announcements=true&per_page=100`),
    };
  }
}
