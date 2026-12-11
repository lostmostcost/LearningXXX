import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { DraftError, draftFiles, Drafts } from "./drafts.ts";
import { DriveSync } from "./drive.ts";
import { handleDriveAuth } from "./drive-auth.ts";
import { Materials } from "./materials.ts";
import { handleMcp, ToolError, type ToolApi } from "./mcp.ts";
import { LmsUnavailable, Monitor, type RunResult } from "./monitor.ts";
import { handleOwnerAuth, type OwnerAuthEnv, type OwnerProps } from "./owner-auth.ts";
import { QueryError } from "./queries.ts";
import { serverFiles, type Overview, type ServerState } from "./server-files.ts";
import { SqlStore } from "./sql-store.ts";

/**
 * The owner's on-demand remote LMS MCP bridge (docs/specs/lms-remote-mcp.md):
 * one Durable Object that holds snapshots, drafts and Drive state, an MCP
 * endpoint at /mcp that only the owner's Google account can reach, and (once
 * Drive is connected at /drive/connect) mirrors results to `YOLO UNIV/서버/`.
 * No cron scheduling, no background material crawling, and no auto-submit rules
 * run inside the Worker — the AI decides when to collect, sync materials, or submit.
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
  briefing(input: Parameters<ToolApi["briefing"]>[0]): Promise<Refusable>;
  learningStatus(input: Parameters<ToolApi["learningStatus"]>[0]): Promise<Refusable>;
  announcements(input: Parameters<ToolApi["announcements"]>[0]): Promise<Refusable>;
  changes(since: number, limit: number): Promise<unknown>;
  get(courseId: string, ref: string): Promise<unknown>;
  syncMaterials(input: Parameters<ToolApi["syncMaterials"]>[0]): Promise<Refusable>;
  status(): Promise<unknown>;
  connectDrive(refreshToken: string, email: string): Promise<string>;
  saveDraft(input: Parameters<ToolApi["saveDraft"]>[0]): Promise<Refusable>;
  drafts(courseId?: string): Promise<unknown>;
  draft(draftId: string): Promise<unknown>;
  submit(draftId: string, resubmit: boolean): Promise<Refusable>;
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
      if (error instanceof DraftError || error instanceof QueryError || error instanceof LmsUnavailable) return { refused: error.message };
      throw error;
    }
  }

  /** Flushes `YOLO UNIV/서버/` to Drive in its own invocation so LMS calls stay inside the subrequest limit. */
  async #pushSoon(): Promise<void> {
    if (this.#d().status().connected) await this.ctx.storage.setAlarm(Date.now() + 1000);
  }

  async saveDraft(input: Parameters<ToolApi["saveDraft"]>[0]): Promise<Refusable> {
    const out = await this.#refusable(async () => {
      const d = await this.#dr().save(input);
      return { id: d.id, course: d.course, assignment: d.assignment, kind: d.kind, bytes: d.bytes, dueAt: d.dueAt, next: "제출하려면 assignment_submit(draftId)을 호출하세요." };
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

  async syncMaterials(input: Parameters<ToolApi["syncMaterials"]>[0]): Promise<Refusable> {
    const out = await this.#refusable(() => this.#mat().runSome({ courseId: input.courseId, max: input.limit }));
    console.log(JSON.stringify({ materials: "result" in out ? out.result : { refused: out.refused } }));
    if ("result" in out) await this.#pushSoon();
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
    await this.#pushSoon();
    return result;
  }

  /** Pure Drive flush after an explicit MCP write or collection; never runs LMS reads, rules or materials. */
  async alarm(): Promise<void> {
    console.log(JSON.stringify({ drive: await this.#pushDrive() }));
  }

  async #pushDrive(): Promise<string> {
    const m = this.#m();
    const s = m.status();
    const state: ServerState = { ...s, lastRun: s.lastRun ? (({ trace: _t, ...rest }) => rest)(s.lastRun) : undefined };
    return this.#d().push([...serverFiles({ overview: m.overview() as unknown as Overview, changes: m.latestChanges(LOG_LIMIT), state }), ...draftFiles(this.#dr())]);
  }

  async connectDrive(refreshToken: string, email: string): Promise<string> {
    this.#d().connect(refreshToken, email);
    const pushed = await this.#pushDrive();
    console.log(JSON.stringify({ drive: pushed, reason: "연결" }));
    return pushed;
  }

  async briefing(input: Parameters<ToolApi["briefing"]>[0]): Promise<Refusable> {
    return this.#refusable(() => this.#m().briefing(input));
  }
  async learningStatus(input: Parameters<ToolApi["learningStatus"]>[0]): Promise<Refusable> {
    return this.#refusable(() => this.#m().learningStatus(input));
  }
  async announcements(input: Parameters<ToolApi["announcements"]>[0]): Promise<Refusable> {
    return this.#refusable(() => this.#m().announcements(input));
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
      briefing: async (input) => unwrap(await m.briefing(input)),
      learningStatus: async (input) => unwrap(await m.learningStatus(input)),
      announcements: async (input) => unwrap(await m.announcements(input)),
      changes: (since, limit) => m.changes(since, limit),
      get: (courseId, ref) => m.get(courseId, ref),
      collectNow: async () => {
        const { trace: _trace, ...result } = await m.run("요청");
        return result;
      },
      syncMaterials: async (input) => unwrap(await m.syncMaterials(input)),
      status: async () => {
        const s = await m.status() as { lastRun?: RunResult };
        if (s.lastRun) delete (s.lastRun as Partial<RunResult>).trace;
        return s;
      },
      saveDraft: async (input) => unwrap(await m.saveDraft(input)),
      drafts: (courseId) => m.drafts(courseId),
      draft: (draftId) => m.draft(draftId),
      submit: async (draftId, resubmit) => unwrap(await m.submit(draftId, resubmit)),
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
    if (new URL(request.url).pathname === "/") return new Response("YOLO UNIV LMS MCP 브리지 서버. MCP 주소는 /mcp 입니다.", { headers: { "Content-Type": "text/plain; charset=utf-8" } });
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
} satisfies ExportedHandler<Env>;
