import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { DriveSync } from "../src/drive/drive-sync.ts";
import { DRIVE_SCOPE, DRIVE_SCOPES, loadOAuthClient } from "../src/drive/google-auth.ts";
import type { DriveClient } from "../src/drive/drive-api.ts";

/** Reversible stand-in for the Keychain: enough to see that nothing is written in plain text. */
const cipher = { available: () => true, encrypt: (s: string) => Buffer.from(Buffer.from(s).map((b) => b ^ 0x5a)), decrypt: (b: Buffer) => Buffer.from(b.map((x) => x ^ 0x5a)).toString() };

function service(scope: string, access?: "file") {
  const root = mkdtempSync(join(tmpdir(), "drive-connect-"));
  const opened: string[] = [];
  const fetch = async (url: string, init?: RequestInit) => {
    if (url.startsWith("https://oauth2.googleapis.com/token")) {
      const body = new URLSearchParams(String(init?.body));
      assert.equal(body.get("grant_type"), "authorization_code");
      assert.ok(body.get("code_verifier"), "PKCE verifier is sent");
      return Response.json({ access_token: "access-1", refresh_token: "refresh-secret", expires_in: 3600, scope });
    }
    return new Response(null, { status: 200 });
  };
  const drive = { about: async () => ({ email: "student@example.com", usage: 1, limit: 2 }) } as unknown as DriveClient;
  const sync = new DriveSync({
    root, cipher, client: () => ({ clientId: "test.apps.googleusercontent.com", ...(access ? { access } : {}) }), accountKey: () => "acct_test",
    project: async () => ({ courses: [], certain: new Set(), keepRemote: new Set(), terms: {} }),
    inbound: {} as never, fetch, drive: () => drive,
    // The "browser": follows the consent URL straight back to the app's local address.
    openExternal: async (url) => {
      opened.push(url);
      const u = new URL(url);
      await globalThis.fetch(`${u.searchParams.get("redirect_uri")}/?code=abc&state=${u.searchParams.get("state")}`);
    },
  });
  return { root, sync, opened };
}

test("connecting signs in with the student's own Google account and keeps the token encrypted", async () => {
  const { root, sync, opened } = service(DRIVE_SCOPE);
  const status = await sync.connect();
  assert.equal(status.connected, true);
  assert.equal(status.email, "student@example.com");
  const consent = new URL(opened[0]!);
  assert.equal(consent.searchParams.get("scope"), DRIVE_SCOPE);
  assert.equal(consent.searchParams.get("code_challenge_method"), "S256");
  assert.match(consent.searchParams.get("redirect_uri")!, /^http:\/\/127\.0\.0\.1:\d+$/);
  assert.doesNotMatch(readFileSync(join(root, "google.bin"), "latin1"), /refresh-secret/);
  const after = await sync.disconnect();
  assert.equal(after.connected, false);
  assert.equal(existsSync(join(root, "google.bin")), false);
  await sync.stop();
});

test("leaving out the Drive permission connects nothing and says what to tick", async () => {
  const { root, sync } = service("openid");
  const status = await sync.connect();
  assert.equal(status.connected, false);
  assert.match(status.lastError ?? "", /드라이브 권한/);
  assert.equal(existsSync(join(root, "google.bin")), false);
  await sync.stop();
});

test("a build that asks only for the app's own files says so, and does not take another permission for it", async () => {
  const { sync, opened } = service(DRIVE_SCOPES.file, "file");
  const status = await sync.connect();
  assert.equal(new URL(opened[0]!).searchParams.get("scope"), DRIVE_SCOPES.file);
  assert.deepEqual([status.connected, status.access], [true, "file"]);
  await sync.stop();
  const refused = service(DRIVE_SCOPES.file);
  assert.equal((await refused.sync.connect()).connected, false);
  await refused.sync.stop();
  assert.equal(loadOAuthClient("/nonexistent", { YOLO_GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", YOLO_GOOGLE_DRIVE_ACCESS: "file" })?.access, "file");
});

test("the OAuth client comes from the environment or Google's downloaded file, never from the repository", () => {
  assert.equal(loadOAuthClient("/nonexistent", {}), undefined);
  assert.deepEqual(loadOAuthClient("/nonexistent", { YOLO_GOOGLE_CLIENT_ID: "x.apps.googleusercontent.com", YOLO_GOOGLE_CLIENT_SECRET: "s" }), { clientId: "x.apps.googleusercontent.com", clientSecret: "s" });
});
