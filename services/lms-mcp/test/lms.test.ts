import assert from "node:assert/strict";
import test from "node:test";
import { CookieJar } from "../src/cookie-jar.ts";
import { AuthExpiredError, CanvasTokenError, LmsSession } from "../src/lms.ts";
import { GOOD, fakeSchool } from "./fake-school.ts";

async function signedIn(canvasToken?: string) {
  const now = Date.parse("2026-12-11T03:00:00Z");
  const school = fakeSchool({ now: () => now });
  const auth: Record<string, string> = {};
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith("/api/v1/") || url.pathname.startsWith("/learningx/api/")) {
      auth[url.pathname.startsWith("/api/v1/") ? "canvas" : "learningx"] = new Headers(init?.headers).get("authorization") ?? "none";
      return Response.json([]);
    }
    return school.fetch(input, init);
  };
  const session = new LmsSession(new CookieJar({ fetch, now: () => now }), { now: () => now, ...(canvasToken ? { canvasToken } : {}) });
  assert.equal(await session.ensureSignedIn(GOOD), "signed_in");
  await session.sources().courses();
  await session.sources().modules("1");
  return auth;
}

test("without a Canvas token, Canvas is read with the LearningX token (no Canvas web session after sign-in)", async () => {
  const auth = await signedIn();
  assert.match(auth.canvas!, /^Bearer /);
  assert.equal(auth.canvas, auth.learningx);
});

test("a saved Canvas token is used for Canvas", async () => {
  const auth = await signedIn("canvas-pat");
  assert.equal(auth.canvas, "Bearer canvas-pat");
  assert.notEqual(auth.learningx, "Bearer canvas-pat");
});

test("the viewed report is the viewer's: an empty POST with the session cookies and no token", async () => {
  const now = Date.parse("2026-12-11T03:00:00Z");
  const school = fakeSchool({ now: () => now });
  const seen: { method: string; path: string; query: string; auth: string | null; cookie: string | null; body: unknown }[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/progress/forceSubmit")) {
      const headers = new Headers(init?.headers);
      seen.push({ method: init?.method ?? "GET", path: url.pathname, query: url.search, auth: headers.get("authorization"), cookie: headers.get("cookie"), body: init?.body });
      return new Response("{}", { status: 200 });
    }
    if (url.pathname === "/api/v1/users/self/profile") return Response.json({ id: 4242, login_id: "2026123456" });
    return school.fetch(input, init);
  };
  const session = new LmsSession(new CookieJar({ fetch, now: () => now }), { now: () => now });
  assert.equal(await session.ensureSignedIn(GOOD), "signed_in");
  assert.deepEqual(await session.profile(), { id: "4242", login: "2026123456" });
  assert.equal(await session.reportViewed({ courseId: "777", componentId: "9001", userId: "4242", login: "2026123456", contentId: "abc123", contentType: "pdf" }), 200);
  assert.equal(seen.length, 1);
  assert.equal(seen[0]!.method, "POST");
  assert.equal(seen[0]!.path, "/learningx/api/v1/courses/777/sections/0/components/9001/progress/forceSubmit");
  assert.equal(seen[0]!.query, "?user_id=4242&user_login=2026123456&content_id=abc123&content_type=pdf");
  assert.equal(seen[0]!.auth, null);
  assert.match(seen[0]!.cookie ?? "", /xn_api_token=/);
  assert.equal(seen[0]!.body, undefined);
});

test("attendanceItem reads one LearningX attendance item with the sign-in bearer token", async () => {
  const now = Date.parse("2026-12-11T03:00:00Z");
  const school = fakeSchool({ now: () => now });
  let seenPath = "";
  let seenAuth = "";
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.includes("/attendance_items/")) {
      seenPath = url.pathname;
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      return Response.json({ attendance_data: { progress: 420 } });
    }
    return school.fetch(input, init);
  };
  const session = new LmsSession(new CookieJar({ fetch, now: () => now }), { now: () => now });
  assert.equal(await session.ensureSignedIn(GOOD), "signed_in");
  const detail = await session.attendanceItem("777", "9001") as { attendance_data: { progress: number } };
  assert.equal(seenPath, "/learningx/api/v1/courses/777/attendance_items/9001");
  assert.match(seenAuth, /^Bearer /);
  assert.equal(detail.attendance_data.progress, 420);
});

test("Canvas 401 throws CanvasTokenError when CANVAS_TOKEN is set, else AuthExpiredError", async () => {
  const now = Date.parse("2026-12-11T03:00:00Z");
  const school = fakeSchool({ now: () => now });
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.pathname.startsWith("/api/v1/")) return new Response("unauthorized", { status: 401 });
    return school.fetch(input, init);
  };
  const withPat = new LmsSession(new CookieJar({ fetch, now: () => now }), { now: () => now, canvasToken: "bad-pat" });
  assert.equal(await withPat.ensureSignedIn(GOOD), "signed_in");
  await assert.rejects(() => withPat.sources().courses(), CanvasTokenError);

  const withoutPat = new LmsSession(new CookieJar({ fetch, now: () => now }), { now: () => now });
  assert.equal(await withoutPat.ensureSignedIn(GOOD), "signed_in");
  await assert.rejects(() => withoutPat.sources().courses(), AuthExpiredError);
});
