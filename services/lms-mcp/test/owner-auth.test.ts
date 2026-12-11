import assert from "node:assert/strict";
import test from "node:test";
import type { OAuthHelpers } from "@cloudflare/workers-oauth-provider";
import { handleOwnerAuth } from "../src/owner-auth.ts";

const env = { OWNER_EMAIL: "Owner@Example.com", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret" };
const original = { responseType: "code", clientId: "claude", redirectUri: "https://claude.ai/api/mcp/auth_callback", scope: ["mcp:read"], state: "s1" };

function helpers() {
  const completed: unknown[] = [];
  const oauth = {
    parseAuthRequest: async () => original,
    describeConsent: async () => ({ clientId: "claude", clientName: "<script>Claude</script>", redirectUri: original.redirectUri, redirectHost: "claude.ai", redirectIsLoopback: false, scope: ["mcp:read"] }),
    beginConsent: async () => ({ handle: "h1", headers: new Headers() }),
    approveConsent: async () => ({ request: original, headers: new Headers() }),
    denyConsent: async () => ({ request: original, redirectTo: "https://claude.ai/api/mcp/auth_callback?error=access_denied", headers: new Headers() }),
    beginUpstream: async () => ({ state: "up1", headers: new Headers() }),
    finishUpstream: async () => ({ request: original, data: { verifier: "v" }, headers: new Headers() }),
    completeAuthorization: async (o: unknown) => { completed.push(o); return { redirectTo: "https://claude.ai/api/mcp/auth_callback?code=ok" }; },
  } as unknown as OAuthHelpers;
  return { oauth, completed };
}

const google = (email: string, verified = true): typeof globalThis.fetch => async (input) => {
  const url = String(input);
  if (url.includes("oauth2.googleapis.com/token")) return Response.json({ access_token: "at" });
  if (url.includes("userinfo")) return Response.json({ email, email_verified: verified });
  return new Response("?", { status: 404 });
};

test("the consent page escapes the client's name and shows where access goes", async () => {
  const res = await handleOwnerAuth(new Request("https://w.example/authorize?x"), env, helpers().oauth);
  assert.equal(res!.headers.get("X-Frame-Options"), "DENY");
  assert.equal(res!.headers.get("Referrer-Policy"), "no-referrer");
  assert.match(res!.headers.get("Content-Security-Policy") ?? "", /frame-ancestors 'none'/);
  const html = await res!.text();
  assert.ok(!html.includes("<script>Claude"));
  assert.match(html, /claude\.ai/);
});

test("approving sends the owner to Google with PKCE and the callback on this Worker", async () => {
  const res = await handleOwnerAuth(new Request("https://w.example/authorize", { method: "POST", body: new URLSearchParams({ handle: "h1", decision: "approve" }) }), env, helpers().oauth);
  const to = new URL(res!.headers.get("location")!);
  assert.equal(to.host, "accounts.google.com");
  assert.equal(to.searchParams.get("redirect_uri"), "https://w.example/callback");
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.equal(to.searchParams.get("state"), "up1");
});

test("only the owner's verified Google account completes the connection", async () => {
  const cb = () => new Request("https://w.example/callback?code=c&state=up1");
  const other = helpers();
  const denied = await handleOwnerAuth(cb(), env, other.oauth, google("someone@example.com"));
  assert.match(denied!.headers.get("location")!, /error=access_denied/);
  assert.equal(other.completed.length, 0);
  const unverified = helpers();
  await handleOwnerAuth(cb(), env, unverified.oauth, google("owner@example.com", false));
  assert.equal(unverified.completed.length, 0);
  const owner = helpers();
  const ok = await handleOwnerAuth(cb(), env, owner.oauth, google("owner@example.com"));
  assert.match(ok!.headers.get("location")!, /code=ok/);
  assert.deepEqual((owner.completed[0] as { props: unknown }).props, { email: "owner@example.com" });
});

test("without the owner secrets nobody can connect", async () => {
  const res = await handleOwnerAuth(new Request("https://w.example/authorize"), {}, helpers().oauth);
  assert.equal(res!.status, 503);
  assert.equal(await handleOwnerAuth(new Request("https://w.example/other"), env, helpers().oauth), undefined);
});
