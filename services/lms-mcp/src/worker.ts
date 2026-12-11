import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { DraftError, draftFiles, Drafts } from "./drafts.ts";
import { DriveSync } from "./drive.ts";
import { Materials } from "./materials.ts";
import { Rules, rulesFile, SIGNAL_FILE } from "./rules.ts";
import { handleDriveAuth } from "./drive-auth.ts";
import { handleMcp, ToolError, type ToolApi } from "./mcp.ts";
import { Monitor, type RunResult } from "./monitor.ts";
import { handleOwnerAuth, type OwnerAuthEnv, type OwnerProps } from "./owner-auth.ts";
import { parseSeoulRange, QueryError } from "./queries.ts";
import { serverFiles, type Overview, type ServerState } from "./server-files.ts";
import { SqlStore } from "./sql-store.ts";

/**
 * The owner's remote LMS monitor (docs/specs/lms-remote-mcp.md): a cron that
 * reads the LMS every 30 minutes, one Durable Object that keeps the readings,
 * an MCP endpoint at /mcp that only the owner's Google account can reach, and
 * (once the owner connects Drive at /drive/connect) the results written to
 * `YOLO UNIV/서버/` in the owner's Google Drive after every check.
 */

export interface Env extends OwnerAuthEnv {
  KHU_ID?: string;
  KHU_PASSWORD?: string;
  CANVAS_TOKEN?: string;
  LMS_MONITOR: DurableObjectNamespace<LmsMonitorApi>;
  OAUTH_KV: KVNamespace;
  OAUTH_PROVIDER: OAuthHelpers;
}

/** The Durable Object's RPC surface (results cross the RPC boundary as plain data). */
export interface LmsMonitorApi {
  run(reason: string): Promise<RunResult>;
  overview(): Promise<unknown>;
  briefing(input: Parameters<ToolApi["briefing"]>[0]): Promise<Refusable>;
  courses(input: Parameters<ToolApi["courses"]>[0]): Promise<Refusable>;
  learningStatus(input: Parameters<ToolApi["learningStatus"]>[0]): Promise<Refusable>;
  announcements(input: Parameters<ToolApi["announcements"]>[0]): Promise<Refusable>;
  changes(since: number, limit: number): Promise<unknown>;
  get(courseId: string, ref: string): Promise<unknown>;
  status(): Promise<unknown>;
  connectDrive(refreshToken: string, email: string): Promise<string>;
  saveDraft(input: Parameters<ToolApi["saveDraft"]>[0]): Promise<Refusable>;
  drafts(courseId?: string): Promise<unknown>;
  draft(draftId: string): Promise<unknown>;
  submit(draftId: string, resubmit: boolean): Promise<Refusable>;
  rules(): Promise<unknown>;
  setRules(input: Parameters<ToolApi["setRules"]>[0]): Promise<Refusable>;
}

/** Error classes do not survive the Durable Object call, so a refusal comes back as a value. */
type Refusable = { refused: string } | { result: unknown };

/** Changes kept in 서버/변화 기록.jsonl (the monitor keeps 180 days). */
const LOG_LIMIT = 5000;

export class LmsMonitor extends DurableObject<Env> implements LmsMonitorApi {
  #monitor: Monitor | undefined;
  #drive: DriveSync | undefined;
  #store: SqlStore | undefined;
  #drafts: Drafts | undefined;
  #rulesStore: Rules | undefined;
  /** Within one alarm chain the app's signals are read once. */
  #signalsRead = false;

  #materials: Materials | undefined;

  #mat(): Materials {
    this.#materials ??= new Materials({
      store: this.#sql(),
      courses: () => this.#sql().courses(),
      withSession: (work) => this.#m().withSession(work),
      drive: this.#d(),
      record: (change) => this.#m().record(change),
    });
    return this.#materials;
  }

  #ru(): Rules {
    this.#rulesStore ??= new Rules({ store: this.#sql(), drafts: this.#dr(), courses: () => this.#sql().courses(), record: (change) => this.#m().record(change) });
    return this.#rulesStore;
  }

  async rules() {
    const r = this.#ru();
    return { paused: r.paused(), rules: r.list(), dailyLimit: 1, usedToday: r.usedToday(), upcoming: r.plan().map((p) => ({ ruleId: p.rule.id, course: p.rule.course, assignment: p.assignment, dueAt: p.dueAt, sendFrom: p.sendFrom, draftId: p.draft?.id ?? null })) };
  }

  async setRules(input: Parameters<ToolApi["setRules"]>[0]): Promise<Refusable> {
    const out = await this.#refusable(() => {
      const given = [input.add, input.remove, input.paused].filter((x) => x !== undefined).length;
      if (given !== 1) throw new DraftError("add, remove, paused 중 하나만 주세요.");
      if (input.paused !== undefined) { this.#ru().setPaused(input.paused); return { paused: input.paused }; }
      return input.add ? { added: this.#ru().add(input.add) } : { removed: this.#ru().remove(input.remove!) };
    });
    console.log(JSON.stringify({ rules: "result" in out ? (input.add ? "추가" : input.remove ? "삭제" : input.paused ? "멈춤" : "다시 켬") : "거절" }));
    await this.#pushSoon();
    return out;
  }

  #dr(): Drafts {
    this.#drafts ??= new Drafts({
      store: this.#sql(),
      courses: () => this.#sql().courses(),
      withLms: (work) => this.#m().withLms(work),
      record: (change) => this.#m().record(change),
      driveFile: (id, maxBytes) => this.#d().download(id, maxBytes),
    });
    return this.#drafts;
  }

  async #refusable(work: () => unknown): Promise<Refusable> {
    try {
      return { result: await work() };
    } catch (error) {
      if (error instanceof DraftError || error instanceof QueryError) return { refused: error.message };
      throw error;
    }
  }

  async #refresh(fresh?: boolean): Promise<void> {
    if (!fresh) return;
    const result = await this.run("요청");
    if (result.outcome !== "ok" && result.outcome !== "partial") throw new QueryError(result.message);
  }

  async #pushSoon(): Promise<void> {
    if (this.#d().status().connected) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async saveDraft(input: Parameters<ToolApi["saveDraft"]>[0]): Promise<Refusable> {
    const out = await this.#refusable(async () => {
      const d = await this.#dr().save(input);
      return { id: d.id, course: d.course, assignment: d.assignment, kind: d.kind, bytes: d.bytes, dueAt: d.dueAt, next: "소유자가 확인하면 assignment_submit(draftId)으로 제출합니다." };
    });
    await this.#pushSoon();
    return out;
  }

  async drafts(courseId?: string) { return { drafts: this.#dr().list(courseId) }; }
  async draft(draftId: string) { return this.#dr().get(draftId); }

  async submit(draftId: string, resubmit: boolean): Promise<Refusable> {
    const out = await this.#refusable(() => this.#dr().submit(draftId, { resubmit }));
    console.log(JSON.stringify({ submit: "result" in out ? "제출함" : "거절·실패" }));
    await this.#pushSoon();
    return out;
  }

  #sql(): SqlStore {
    this.#store ??= new SqlStore(this.ctx.storage.sql);
    return this.#store;
  }

  #d(): DriveSync {
    this.#drive ??= new DriveSync({
      store: this.#sql(),
      client: () => (this.env.GOOGLE_CLIENT_ID && this.env.GOOGLE_CLIENT_SECRET ? { clientId: this.env.GOOGLE_CLIENT_ID, clientSecret: this.env.GOOGLE_CLIENT_SECRET } : undefined),
    });
    return this.#drive;
  }

  #m(): Monitor {
    this.#monitor ??= new Monitor({
      store: this.#sql(),
      credentials: () => (this.env.KHU_ID && this.env.KHU_PASSWORD ? { schoolId: this.env.KHU_ID, password: this.env.KHU_PASSWORD, canvasToken: this.env.CANVAS_TOKEN } : undefined),
    });
    return this.#monitor;
  }

  async run(reason: string): Promise<RunResult> {
    const result = await this.#m().run(reason);
    // Steps and statuses only (school-login.ts trace): never an id, password or cookie.
    console.log(JSON.stringify({ run: result.reason, outcome: result.outcome, courses: result.courses, changes: result.changes, trace: result.trace }));
    // Drive gets its own invocation (an alarm), so the LMS reads and the Drive writes each stay inside the per-invocation request limit.
    // Rules and Drive run in the alarm, each in its own invocation.
    if (this.#d().status().connected || this.#ru().list().length || await this.#mat().pending()) {
      this.#sql().setValue("alarmFull", true);
      await this.ctx.storage.setAlarm(Date.now() + 1000);
    }
    return result;
  }

  /**
   * After a check (`alarmFull=true`): first app signals, then at most one rule
   * submission, then lecture files (2 per invocation), then the Drive write.
   * After saveDraft/setRules/submit (`alarmFull` unset): Drive write only, so
   * saving a draft never triggers an immediate auto-submission 1 second later.
   */
  async alarm(): Promise<void> {
    const full = this.#sql().getValue<boolean>("alarmFull") === true;
    if (full) {
      // The app's requests (pause, resume, remove a rule) come first, so a paused rule never fires.
      if (this.#d().status().connected && !this.#signalsRead) {
        this.#signalsRead = true;
        const applied = this.#ru().applySignals(await this.#d().read(SIGNAL_FILE));
        if (applied.length) console.log(JSON.stringify({ signals: applied }));
      }
      const ruled = await this.#ru().runOnce().catch(() => "규칙 제출 확인 실패");
      if (ruled) {
        console.log(JSON.stringify({ rule: ruled }));
        await this.ctx.storage.setAlarm(Date.now() + 1000);
        return;
      }
      // Lecture files, a few per invocation, until none is left; then the Drive write.
      const files = await this.#mat().runSome().catch((error: unknown) => ({ tried: 0, more: false, error: error instanceof Error ? error.message : "강의 자료 처리 실패" }));
      if ("error" in files) console.log(JSON.stringify({ materials: files }));
      if (files.tried) {
        console.log(JSON.stringify({ materials: files }));
        await this.ctx.storage.setAlarm(Date.now() + 1000);
        return;
      }
      this.#sql().deleteValue("alarmFull");
      this.#signalsRead = false;
    }
    console.log(JSON.stringify({ drive: await this.#pushDrive() }));
  }

  async #pushDrive(): Promise<string> {
    const m = this.#m();
    const s = m.status();
    const state: ServerState = { ...s, lastRun: s.lastRun ? (({ trace: _t, ...rest }) => rest)(s.lastRun) : undefined };
    return this.#d().push([...serverFiles({ overview: m.overview() as unknown as Overview, changes: m.latestChanges(LOG_LIMIT), state }), ...draftFiles(this.#dr()), rulesFile(this.#ru())]);
  }

  async connectDrive(refreshToken: string, email: string): Promise<string> {
    this.#d().connect(refreshToken, email);
    const pushed = await this.#pushDrive();
    console.log(JSON.stringify({ drive: pushed, reason: "연결" }));
    return pushed;
  }

  async overview() { return this.#m().overview(); }
  async briefing(input: Parameters<ToolApi["briefing"]>[0]): Promise<Refusable> {
    return this.#refusable(async () => {
      parseSeoulRange(input);
      await this.#refresh(input.fresh);
      return this.#m().briefing({ ...input, fresh: false });
    });
  }
  async courses(input: Parameters<ToolApi["courses"]>[0]): Promise<Refusable> {
    return this.#refusable(async () => { await this.#refresh(input.fresh); return this.#m().courses({ fresh: false }); });
  }
  async learningStatus(input: Parameters<ToolApi["learningStatus"]>[0]): Promise<Refusable> {
    return this.#refusable(async () => { await this.#refresh(input.fresh); return this.#m().learningStatus({ ...input, fresh: false }); });
  }
  async announcements(input: Parameters<ToolApi["announcements"]>[0]): Promise<Refusable> {
    return this.#refusable(async () => {
      if (input.announcementId?.trim() && !input.courseId?.trim()) {
        throw new QueryError("공지 전문을 읽으려면 courseId도 함께 지정하세요.");
      }
      await this.#refresh(input.fresh);
      return this.#m().announcements({ ...input, fresh: false });
    });
  }
  async changes(since: number, limit: number) { return this.#m().changes(since, limit); }
  async get(courseId: string, ref: string) { return this.#m().get(courseId, ref); }
  async status() { return { ...this.#m().status(), drive: this.#d().status(), materials: this.#mat().summary() }; }
}

const monitor = (env: Env): LmsMonitorApi => env.LMS_MONITOR.get(env.LMS_MONITOR.idFromName("owner"));

function unwrap(out: Refusable): unknown {
  if ("refused" in out) throw new ToolError(out.refused);
  return out.result;
}

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = ctx.props as OwnerProps | undefined;
    if (!env.OWNER_EMAIL || props?.email !== env.OWNER_EMAIL.trim().toLowerCase()) return new Response("소유자만 쓸 수 있습니다.", { status: 403 });
    const m = monitor(env);
    const api: ToolApi = {
      overview: () => m.overview(),
      briefing: async (input) => unwrap(await m.briefing(input)),
      courses: async (input) => unwrap(await m.courses(input)),
      learningStatus: async (input) => unwrap(await m.learningStatus(input)),
      announcements: async (input) => unwrap(await m.announcements(input)),
      changes: (since, limit) => m.changes(since, limit),
      get: (courseId, ref) => m.get(courseId, ref),
      collectNow: async () => {
        const { trace: _trace, ...result } = await m.run("요청");
        return result;
      },
      status: async () => {
        const s = await m.status() as { lastRun?: RunResult };
        if (s.lastRun) delete (s.lastRun as Partial<RunResult>).trace;
        return s;
      },
      saveDraft: async (input) => unwrap(await m.saveDraft(input)),
      drafts: (courseId) => m.drafts(courseId),
      draft: (draftId) => m.draft(draftId),
      submit: async (draftId, resubmit) => unwrap(await m.submit(draftId, resubmit)),
      rules: () => m.rules(),
      setRules: async (input) => unwrap(await m.setRules(input)),
    };
    const response = await handleMcp(request, api);
    const headers = new Headers(response.headers);
    headers.set("Cache-Control", "no-store");
    headers.set("X-Content-Type-Options", "nosniff");
    return new Response(response.body, { status: response.status, headers });
  },
};

const defaultHandler = {
  async fetch(request: Request, env: Env): Promise<Response> {
    const drive = await handleDriveAuth(request, env, { kv: env.OAUTH_KV, connect: async (token, email) => { await monitor(env).connectDrive(token, email); } });
    if (drive) return drive;
    const auth = await handleOwnerAuth(request, env, env.OAUTH_PROVIDER);
    if (auth) return auth;
    if (new URL(request.url).pathname === "/") return new Response("YOLO UNIV LMS 감시 서버. MCP 주소는 /mcp 입니다.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    return new Response("없는 주소입니다.", { status: 404 });
  },
};

/** The resource URL must be absolute; it is known only from the first request. */
const providers = new Map<string, OAuthProvider<Env>>();
function provider(origin: string): OAuthProvider<Env> {
  let p = providers.get(origin);
  if (!p) {
    p = new OAuthProvider<Env>({
      apiRoute: "/mcp",
      apiHandler,
      defaultHandler,
      authorizeEndpoint: "/authorize",
      tokenEndpoint: "/token",
      clientRegistrationEndpoint: "/register",
      clientIdMetadataDocumentEnabled: true,
      scopesSupported: ["mcp:read", "offline_access"],
      requiredScopes: ["mcp:read"],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin], resource_name: "YOLO UNIV LMS" },
      accessTokenTTL: 3600,
      refreshTokenTTL: 30 * 24 * 60 * 60,
    });
    providers.set(origin, p);
  }
  return p;
}

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    return provider(new URL(request.url).origin).fetch(request, env, ctx);
  },
  scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext): void {
    ctx.waitUntil(monitor(env).run("30분 확인"));
  },
} satisfies ExportedHandler<Env>;
