import { createHash, randomBytes } from "node:crypto";
import { createServer, type Server } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Google sign-in for Drive sync. Each student signs in with their own Google
 * account in the system browser (OAuth for installed apps: loopback redirect
 * and PKCE); files go to that student's own Drive. The app's OAuth client
 * only names the app on Google's consent screen — no server, no shared
 * account. Tokens never reach the renderer.
 */

/**
 * `full`: all of Drive, so files the student or a cloud AI adds to the course
 * folders come back into the app; Google reviews apps that ask for it.
 * `file`: only what the app made itself, with no such review.
 */
export type DriveAccess = "full" | "file";
export const DRIVE_SCOPES: Record<DriveAccess, string> = { full: "https://www.googleapis.com/auth/drive", file: "https://www.googleapis.com/auth/drive.file" };
export const DRIVE_SCOPE = DRIVE_SCOPES.full;
const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";

export interface OAuthClient { clientId: string; clientSecret?: string | undefined; /** What sign-in asks for; full when absent. */ access?: DriveAccess | undefined }
export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export class DriveAuthError extends Error {
  readonly code: "cancelled" | "denied" | "scope" | "expired" | "network" | "config";
  constructor(message: string, code: DriveAuthError["code"]) { super(message); this.code = code; }
}

/**
 * The app's OAuth client (a Google Cloud "Desktop app" client): from the
 * environment, else `google-oauth-client.json` beside the app (Google's own
 * download format `{ "installed": { "client_id", "client_secret" } }` works
 * as is). `YOLO_GOOGLE_DRIVE_ACCESS=file`, or `"driveAccess": "file"` in the
 * file, asks only for the app's own files. Not committed to the public repository.
 */
export function loadOAuthClient(appRoot: string, env: NodeJS.ProcessEnv = process.env): OAuthClient | undefined {
  const id = env.YOLO_GOOGLE_CLIENT_ID?.trim();
  const only = (value: unknown) => value === "file" ? { access: "file" as const } : {};
  if (id) return { ...only(env.YOLO_GOOGLE_DRIVE_ACCESS?.trim()), clientId: id, ...(env.YOLO_GOOGLE_CLIENT_SECRET?.trim() ? { clientSecret: env.YOLO_GOOGLE_CLIENT_SECRET.trim() } : {}) };
  for (const file of [join(appRoot, "google-oauth-client.json"), join(appRoot, "apps/desktop/host/google-oauth-client.json")]) {
    if (!existsSync(file)) continue;
    try {
      const raw = JSON.parse(readFileSync(file, "utf8")) as { installed?: { client_id?: string; client_secret?: string }; clientId?: string; clientSecret?: string; driveAccess?: string };
      const clientId = raw.installed?.client_id ?? raw.clientId, clientSecret = raw.installed?.client_secret ?? raw.clientSecret;
      if (typeof clientId === "string" && clientId.endsWith(".apps.googleusercontent.com")) return { ...only(env.YOLO_GOOGLE_DRIVE_ACCESS?.trim() || raw.driveAccess), clientId, ...(typeof clientSecret === "string" && clientSecret ? { clientSecret } : {}) };
    } catch { /* unreadable: not configured */ }
  }
  return undefined;
}

export interface Tokens { refreshToken: string; accessToken: string; expiresAt: number }

const base64url = (b: Buffer) => b.toString("base64url");

const PAGE = (title: string, body: string) => `<!doctype html><meta charset="utf-8"><title>${title}</title><body style="font-family:-apple-system,sans-serif;padding:48px;max-width:560px;margin:auto"><h1 style="font-size:22px">${title}</h1><p>${body}</p></body>`;

/**
 * Opens Google's consent page and waits for the browser to come back to a
 * one-time local address. Resolves with the tokens, or rejects when the
 * student declines, leaves out the Drive permission, or cancels.
 */
export async function authorize(input: { client: OAuthClient; openExternal: (url: string) => Promise<void>; fetch?: FetchLike; signal?: AbortSignal; timeoutMs?: number }): Promise<Tokens> {
  const fetchFn = input.fetch ?? fetch, wanted = DRIVE_SCOPES[input.client.access ?? "full"];
  const verifier = base64url(randomBytes(48)), challenge = base64url(createHash("sha256").update(verifier).digest()), state = base64url(randomBytes(24));
  let server: Server | undefined;
  try {
    const { code, redirectUri } = await new Promise<{ code: string; redirectUri: string }>((resolve, reject) => {
      let redirectUri = "";
      const done = (error?: Error, code?: string) => { clearTimeout(timer); input.signal?.removeEventListener("abort", onAbort); if (error) reject(error); else resolve({ code: code!, redirectUri }); };
      const onAbort = () => done(new DriveAuthError("구글 연결을 취소했습니다.", "cancelled"));
      const timer = setTimeout(() => done(new DriveAuthError("구글 로그인 시간이 지났습니다. 다시 연결을 눌러 주세요.", "cancelled")), input.timeoutMs ?? 5 * 60_000);
      input.signal?.addEventListener("abort", onAbort, { once: true });
      server = createServer((req, res) => {
        const url = new URL(req.url ?? "/", redirectUri);
        if (url.pathname !== "/") { res.writeHead(404).end(); return; }
        const answer = (ok: boolean, text: string) => { res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(PAGE(ok ? "구글 드라이브를 연결했습니다" : "연결하지 않았습니다", text)); };
        if (url.searchParams.get("state") !== state) { answer(false, "요청이 일치하지 않습니다. 앱에서 다시 연결을 눌러 주세요."); return; }
        const error = url.searchParams.get("error"), code = url.searchParams.get("code");
        if (error || !code) { answer(false, "구글이 권한을 허용하지 않았습니다. 앱에서 다시 시도할 수 있습니다."); done(new DriveAuthError("구글에서 권한을 허용하지 않았습니다.", "denied")); return; }
        answer(true, "이 창을 닫고 YOLO UNIV로 돌아가세요.");
        done(undefined, code);
      });
      server.on("error", () => done(new DriveAuthError("로그인 응답을 받을 준비를 하지 못했습니다.", "network")));
      server.listen(0, "127.0.0.1", () => {
        const address = server!.address();
        if (!address || typeof address === "string") { done(new DriveAuthError("로그인 응답을 받을 준비를 하지 못했습니다.", "network")); return; }
        redirectUri = `http://127.0.0.1:${address.port}`;
        const url = new URL(AUTH_URL);
        for (const [k, v] of Object.entries({ client_id: input.client.clientId, redirect_uri: redirectUri, response_type: "code", scope: wanted, code_challenge: challenge, code_challenge_method: "S256", state, access_type: "offline", prompt: "consent", include_granted_scopes: "false" })) url.searchParams.set(k, v);
        input.openExternal(url.toString()).catch(() => done(new DriveAuthError("브라우저를 열지 못했습니다.", "network")));
      });
    });
    const body = new URLSearchParams({ code, client_id: input.client.clientId, code_verifier: verifier, grant_type: "authorization_code", redirect_uri: redirectUri, ...(input.client.clientSecret ? { client_secret: input.client.clientSecret } : {}) });
    const res = await fetchFn(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body, ...(input.signal ? { signal: input.signal } : {}) }).catch(() => { throw new DriveAuthError("구글에 연결하지 못했습니다. 인터넷 연결을 확인하세요.", "network"); });
    const json = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; expires_in?: number; scope?: string; error?: string };
    if (!res.ok || !json.access_token) throw new DriveAuthError(json.error === "invalid_client" ? "앱의 구글 연결 설정이 올바르지 않습니다(개발자 설정)." : "구글 로그인을 마치지 못했습니다. 다시 시도하세요.", json.error === "invalid_client" ? "config" : "denied");
    if (!json.scope?.split(" ").includes(wanted)) { await revoke(json.access_token, fetchFn).catch(() => undefined); throw new DriveAuthError("드라이브 권한을 허용해야 동기화할 수 있습니다. 다시 연결하면서 구글 화면의 드라이브 항목을 체크해 주세요.", "scope"); }
    if (!json.refresh_token) throw new DriveAuthError("구글이 오래 쓰는 로그인을 주지 않았습니다. 다시 연결해 주세요.", "denied");
    return { refreshToken: json.refresh_token, accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
  } finally {
    server?.close();
  }
}

/** A fresh access token. A refresh the student revoked (or that expired) asks for a new sign-in. */
export async function refreshAccess(client: OAuthClient, refreshToken: string, fetchFn: FetchLike = fetch): Promise<{ accessToken: string; expiresAt: number }> {
  const body = new URLSearchParams({ client_id: client.clientId, refresh_token: refreshToken, grant_type: "refresh_token", ...(client.clientSecret ? { client_secret: client.clientSecret } : {}) });
  const res = await fetchFn(TOKEN_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body }).catch(() => { throw new DriveAuthError("구글에 연결하지 못했습니다. 인터넷 연결을 확인하세요.", "network"); });
  const json = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
  if (json.error === "invalid_grant" || json.error === "unauthorized_client") throw new DriveAuthError("구글 연결이 만료됐습니다. 설정에서 다시 연결해 주세요.", "expired");
  if (!res.ok || !json.access_token) throw new DriveAuthError("구글에 연결하지 못했습니다. 잠시 뒤 다시 시도합니다.", "network");
  return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 };
}

export async function revoke(token: string, fetchFn: FetchLike = fetch): Promise<void> {
  await fetchFn(REVOKE_URL, { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token }) });
}
