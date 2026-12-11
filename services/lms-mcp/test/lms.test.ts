import assert from "node:assert/strict";
import test from "node:test";
import { CookieJar } from "../src/cookie-jar.ts";
import { LmsSession } from "../src/lms.ts";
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
