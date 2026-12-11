/**
 * The few Workers runtime types this service uses. Declared here instead of
 * pulling @cloudflare/workers-types, whose globals clash with @types/node
 * (the tests run in Node).
 */

declare namespace Cloudflare {
  interface Env {}
}

interface ExecutionContext<Props = unknown> {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: Props;
}

interface ScheduledController {
  readonly scheduledTime: number;
  readonly cron: string;
}

interface ExportedHandler<Env = unknown> {
  fetch?: (request: Request, env: Env, ctx: ExecutionContext) => Response | Promise<Response>;
  scheduled?: (controller: ScheduledController, env: Env, ctx: ExecutionContext) => void | Promise<void>;
}

interface KVNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

interface DurableObjectId {}

interface DurableObjectNamespace<T = unknown> {
  idFromName(name: string): DurableObjectId;
  get(id: DurableObjectId): T;
}

declare module "cloudflare:workers" {
  export abstract class DurableObject<Env = unknown> {
    protected ctx: {
      storage: { sql: import("./sql-store.ts").SqlLike; setAlarm(scheduledTime: number): Promise<void> };
      blockConcurrencyWhile<T>(fn: () => Promise<T>): Promise<T>;
    };
    protected env: Env;
    constructor(ctx: unknown, env: Env);
  }
}
