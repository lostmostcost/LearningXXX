import { Drafts, type DraftsOptions } from "../src/drafts.ts";
import type { LmsSources } from "../src/lms.ts";
import { Monitor } from "../src/monitor.ts";
import { GOOD, fakeSchool } from "./fake-school.ts";
import { MemoryStore } from "./memory-store.ts";

export const NOW = Date.parse("2026-12-11T03:00:00Z");

/** The school sign-in, plus the Canvas calls for handing in work and an upload host. */
export function setup(options: { types?: string[]; attempt?: number; lockAt?: string; driveFile?: DraftsOptions["driveFile"] } = {}) {
  let now = NOW;
  const school = fakeSchool({ now: () => now });
  const assignment = {
    id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", lock_at: options.lockAt ?? null,
    submission_types: options.types ?? ["online_text_entry", "online_upload"], allowed_extensions: [] as string[],
    submission: { workflow_state: options.attempt ? "submitted" : "unsubmitted", attempt: options.attempt ?? null, submitted_at: options.attempt ? "2026-12-10T00:00:00Z" : null } as Record<string, unknown>,
  };
  const sent: { url: string; auth: string | null; body: string }[] = [];
  let failSubmit = false;
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    const auth = new Headers(init?.headers).get("authorization");
    if (url.host === "upload.example") {
      const file = (init?.body as FormData | undefined)?.get?.("file");
      sent.push({ url: url.pathname, auth, body: file instanceof Blob ? `bytes:${file.size}` : "" });
      return Response.json({ id: 9001 }, { status: 201 });
    }
    if (url.pathname === "/api/v1/courses/777/assignments/10") return Response.json(assignment);
    if (url.pathname === "/api/v1/courses/777/assignments/10/submissions/self/files" && init?.method === "POST") {
      sent.push({ url: url.pathname, auth, body: String(init.body) });
      return Response.json({ upload_url: "https://upload.example/up", upload_params: { key: "k" } });
    }
    if (url.pathname === "/api/v1/courses/777/assignments/10/submissions" && init?.method === "POST") {
      sent.push({ url: url.pathname, auth, body: String(init.body) });
      if (failSubmit) return new Response("boom", { status: 500 });
      const attempt = Number(assignment.submission.attempt ?? 0) + 1;
      assignment.submission = { workflow_state: "submitted", attempt, submitted_at: new Date(now).toISOString() };
      return Response.json({ id: 1 });
    }
    return school.fetch(input, init);
  };
  const sources: LmsSources = {
    courses: async () => [{ id: 777, name: "논리회로" }],
    modules: async () => [],
    assignments: async () => [{ id: 10, name: "과제 1", due_at: "2026-12-15T14:59:00Z", submission: { workflow_state: "unsubmitted" } }],
    quizzes: async () => [],
    enrollments: async () => [],
    announcements: async () => [],
  };
  const store = new MemoryStore();
  const monitor = new Monitor({ store, credentials: () => ({ ...GOOD, canvasToken: "owner-canvas-token" }), fetch, now: () => new Date(now), sources: () => sources });
  const drafts = new Drafts({ store, courses: () => store.courses(), withLms: (w) => monitor.withLms(w), record: (c) => monitor.record(c), ...(options.driveFile ? { driveFile: options.driveFile } : {}), now: () => new Date(now) });
  return { monitor, drafts, store, sent, assignment, school, failSubmit: () => { failSubmit = true; }, at: (iso: string) => { now = Date.parse(iso); }, now: () => new Date(now) };
}

