import assert from "node:assert/strict";
import test from "node:test";
import { handleDriveAuth } from "../src/drive-auth.ts";

const env = { OWNER_EMAIL: "Owner@Example.com", GOOGLE_CLIENT_ID: "cid", GOOGLE_CLIENT_SECRET: "secret" };

function kv() {
  const m = new Map<string, string>();
  return { m, kv: { get: async (k: string) => m.get(k) ?? null, put: async (k: string, v: string) => { m.set(k, v); }, delete: async (k: string) => { m.delete(k); } } };
}

const google = (o: { email: string; verified?: boolean; scope?: string; refresh?: boolean }) => {
  const revoked: string[] = [];
  const fetchFn: typeof globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.endsWith("/token")) return Response.json({ access_token: "at", ...(o.refresh === false ? {} : { refresh_token: "rt" }), scope: o.scope ?? "openid email https://www.googleapis.com/auth/drive" });
    if (url.endsWith("/revoke")) { revoked.push(String(init?.body)); return new Response(""); }
    if (url.includes("userinfo")) return Response.json({ email: o.email, email_verified: o.verified ?? true });
    return new Response("?", { status: 404 });
  };
  return { fetchFn, revoked };
};

async function start(store: ReturnType<typeof kv>) {
  const res = await handleDriveAuth(new Request("https://w.example/drive/connect", { method: "POST" }), env, { kv: store.kv, connect: async () => undefined });
  const to = new URL(res!.headers.get("location")!);
  return to;
}

test("/drive/connect asks Google for Drive with offline access, PKCE and this Worker's /callback", async () => {
  const store = kv();
  const page = await handleDriveAuth(new Request("https://w.example/drive/connect"), env, { kv: store.kv, connect: async () => undefined });
  assert.match(await page!.text(), /YOLO UNIV\/서버/);
  const to = await start(store);
  assert.equal(to.host, "accounts.google.com");
  assert.match(to.searchParams.get("scope")!, /auth\/drive$/);
  assert.equal(to.searchParams.get("access_type"), "offline");
  assert.equal(to.searchParams.get("redirect_uri"), "https://w.example/callback");
  assert.equal(to.searchParams.get("code_challenge_method"), "S256");
  assert.equal(store.m.size, 1);
});

test("a /callback without a Drive state is left to the connector sign-in", async () => {
  const store = kv();
  assert.equal(await handleDriveAuth(new Request("https://w.example/callback?code=c&state=up1"), env, { kv: store.kv, connect: async () => undefined }), undefined);
  assert.equal(await handleDriveAuth(new Request("https://w.example/mcp"), env, { kv: store.kv, connect: async () => undefined }), undefined);
});

test("only the owner's verified account with the Drive permission is saved, and a state works once", async () => {
  for (const [o, ok] of [
    [{ email: "someone@example.com" }, false],
    [{ email: "owner@example.com", verified: false }, false],
    [{ email: "owner@example.com", scope: "openid email" }, false],
    [{ email: "owner@example.com", refresh: false }, false],
    [{ email: "owner@example.com" }, true],
  ] as const) {
    const store = kv();
    const state = (await start(store)).searchParams.get("state")!;
    const saved: string[] = [];
    const g = google(o);
    const cb = () => new Request(`https://w.example/callback?code=c&state=${state}`);
    const res = await handleDriveAuth(cb(), env, { kv: store.kv, fetch: g.fetchFn, connect: async (token, email) => { saved.push(`${token} ${email}`); } });
    assert.equal(saved.length, ok ? 1 : 0, JSON.stringify(o));
    if (ok) assert.deepEqual(saved, ["rt owner@example.com"]);
    else assert.ok(res!.status >= 400);
    if (o.email !== "owner@example.com" || o.verified === false || o.scope) assert.equal(g.revoked.length, 1, "a refused sign-in is revoked");
    assert.equal(await handleDriveAuth(cb(), env, { kv: store.kv, fetch: g.fetchFn, connect: async () => undefined }), undefined, "the state is used up");
  }
});

test("cross-origin POST to /drive/connect is rejected with 403", async () => {
  const store = kv();
  const badOrigin = await handleDriveAuth(new Request("https://w.example/drive/connect", { method: "POST", headers: { Origin: "https://evil.example" } }), env, { kv: store.kv, connect: async () => undefined });
  assert.equal(badOrigin!.status, 403);
  const crossSite = await handleDriveAuth(new Request("https://w.example/drive/connect", { method: "POST", headers: { "Sec-Fetch-Site": "cross-site" } }), env, { kv: store.kv, connect: async () => undefined });
  assert.equal(crossSite!.status, 403);
  assert.equal(store.m.size, 0);
});

test("the page's own form, which a browser posts with Origin: null, starts the Google sign-in", async () => {
  const post = async (headers: Record<string, string>) => {
    const store = kv();
    const res = await handleDriveAuth(new Request("https://w.example/drive/connect", { method: "POST", headers }), env, { kv: store.kv, connect: async () => undefined });
    return { status: res!.status, host: res!.headers.get("location") && new URL(res!.headers.get("location")!).host, states: store.m.size };
  };
  const started = { status: 302, host: "accounts.google.com", states: 1 };
  const refused = { status: 403, host: null, states: 0 };
  assert.deepEqual(await post({ Origin: "null", "Sec-Fetch-Site": "same-origin" }), started);
  assert.deepEqual(await post({ Origin: "https://w.example", "Sec-Fetch-Site": "same-origin" }), started);
  for (const site of ["cross-site", "same-site", "none"]) assert.deepEqual(await post({ Origin: "null", "Sec-Fetch-Site": site }), refused, site);
  assert.deepEqual(await post({ Origin: "null" }), refused, "null without Sec-Fetch-Site proves nothing");
  assert.deepEqual(await post({ Origin: "https://evil.example", "Sec-Fetch-Site": "same-origin" }), refused);
});
