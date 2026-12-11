import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { DriveSync } from "./drive.ts";
import { handleDriveAuth } from "./drive-auth.ts";
import { handleMcp, type ToolApi } from "./mcp.ts";
import { Monitor, type RunResult } from "./monitor.ts";
import { handleOwnerAuth, type OwnerAuthEnv, type OwnerProps } from "./owner-auth.ts";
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
  changes(since: number, limit: number): Promise<unknown>;
  get(courseId: string, ref: string): Promise<unknown>;
  status(): Promise<unknown>;
  connectDrive(refreshToken: string, email: string): Promise<string>;
}

/** Changes kept in 서버/변화 기록.jsonl (the monitor keeps 180 days). */
const LOG_LIMIT = 5000;

export class LmsMonitor extends DurableObject<Env> implements LmsMonitorApi {
  #monitor: Monitor | undefined;
  #drive: DriveSync | undefined;
  #store: SqlStore | undefined;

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
    if (this.#d().status().connected) await this.ctx.storage.setAlarm(Date.now() + 1000);
    return result;
  }

  async alarm(): Promise<void> {
    console.log(JSON.stringify({ drive: await this.#pushDrive() }));
  }

  async #pushDrive(): Promise<string> {
    const m = this.#m();
    const s = m.status();
    const state: ServerState = { ...s, lastRun: s.lastRun ? (({ trace: _t, ...rest }) => rest)(s.lastRun) : undefined };
    return this.#d().push(serverFiles({ overview: m.overview() as unknown as Overview, changes: m.changes(0, LOG_LIMIT, LOG_LIMIT).changes, state }));
  }

  async connectDrive(refreshToken: string, email: string): Promise<string> {
    this.#d().connect(refreshToken, email);
    const pushed = await this.#pushDrive();
    console.log(JSON.stringify({ drive: pushed, reason: "연결" }));
    return pushed;
  }

  async overview() { return this.#m().overview(); }
  async changes(since: number, limit: number) { return this.#m().changes(since, limit); }
  async get(courseId: string, ref: string) { return this.#m().get(courseId, ref); }
  async status() { return { ...this.#m().status(), drive: this.#d().status() }; }
}

const monitor = (env: Env): LmsMonitorApi => env.LMS_MONITOR.get(env.LMS_MONITOR.idFromName("owner"));

const apiHandler = {
  async fetch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
    const props = ctx.props as OwnerProps | undefined;
    if (!env.OWNER_EMAIL || props?.email !== env.OWNER_EMAIL.trim().toLowerCase()) return new Response("소유자만 쓸 수 있습니다.", { status: 403 });
    const m = monitor(env);
    const api: ToolApi = {
      overview: () => m.overview(),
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
    };
    return handleMcp(request, api);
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
      scopesSupported: ["mcp:read"],
      requiredScopes: ["mcp:read"],
      resourceMetadata: { resource: `${origin}/mcp`, authorization_servers: [origin] },
      accessTokenTTL: 3600,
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
