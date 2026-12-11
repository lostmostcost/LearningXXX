import { DurableObject } from "cloudflare:workers";
import { OAuthProvider, type OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { handleMcp, type ToolApi } from "./mcp.ts";
import { Monitor, type RunResult } from "./monitor.ts";
import { handleOwnerAuth, type OwnerAuthEnv, type OwnerProps } from "./owner-auth.ts";
import { SqlStore } from "./sql-store.ts";

/**
 * The owner's remote LMS monitor (docs/specs/lms-remote-mcp.md): a cron that
 * reads the LMS every 30 minutes, one Durable Object that keeps the readings,
 * and an MCP endpoint at /mcp that only the owner's Google account can reach.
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
}

export class LmsMonitor extends DurableObject<Env> implements LmsMonitorApi {
  #monitor: Monitor | undefined;

  #m(): Monitor {
    this.#monitor ??= new Monitor({
      store: new SqlStore(this.ctx.storage.sql),
      credentials: () => (this.env.KHU_ID && this.env.KHU_PASSWORD ? { schoolId: this.env.KHU_ID, password: this.env.KHU_PASSWORD, canvasToken: this.env.CANVAS_TOKEN } : undefined),
    });
    return this.#monitor;
  }

  async run(reason: string): Promise<RunResult> {
    const result = await this.#m().run(reason);
    // Steps and statuses only (school-login.ts trace): never an id, password or cookie.
    console.log(JSON.stringify({ run: result.reason, outcome: result.outcome, courses: result.courses, changes: result.changes, trace: result.trace }));
    return result;
  }

  async overview() { return this.#m().overview(); }
  async changes(since: number, limit: number) { return this.#m().changes(since, limit); }
  async get(courseId: string, ref: string) { return this.#m().get(courseId, ref); }
  async status() { return this.#m().status(); }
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
