import type { AuthRequest, ConsentDescription, OAuthHelpers } from "@cloudflare/workers-oauth-provider";

/**
 * The /authorize page of this MCP server: who may connect is decided here.
 * Claude (Duet, claude.ai, Claude Code) registers itself and sends the owner
 * here; the owner approves the connection, signs in with Google, and only the
 * one Google account in OWNER_EMAIL gets a token. Anyone else who finds the
 * address ends at "access denied".
 */

export interface OwnerAuthEnv {
  OWNER_EMAIL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
}

export interface OwnerProps {
  email: string;
}

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const AUTH_TIMEOUT_MS = 10_000;

export const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

export function page(title: string, body: string, headers = new Headers(), status = 200): Response {
  headers.set("Content-Type", "text/html; charset=utf-8");
  headers.set("Cache-Control", "no-store");
  headers.set("X-Frame-Options", "DENY");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'");
  return new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title>
<style>body{font:16px/1.6 -apple-system,sans-serif;max-width:32rem;margin:3rem auto;padding:0 1rem}button{font:inherit;padding:.5rem 1rem;margin-right:.5rem}.warn{color:#b00}</style>
<h1>${escapeHtml(title)}</h1>${body}`, { status, headers });
}

export function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
  const name = escapeHtml(details.clientName);
  const origin = details.clientDomain ? `<p>게시한 곳: <strong>${escapeHtml(details.clientDomain)}</strong></p>` : "<p>이 앱은 스스로 등록했으며 이름이 확인되지 않았습니다.</p>";
  return page("YOLO UNIV LMS 연결", `<p><strong>${name}</strong>이(가) 내 LMS 감시 서버에 연결하려고 합니다.</p>
${origin}
<p>연결이 허락되면 접근 권한이 <strong>${escapeHtml(details.redirectHost)}</strong>(으)로 갑니다.</p>
${details.redirectIsLoopback ? "<p class=\"warn\"><strong>이 컴퓨터의 앱으로 권한을 보냅니다.</strong> 방금 직접 연결을 시작했을 때만 계속하세요.</p>" : ""}
<p>계속하면 구글 로그인으로 소유자 본인인지 확인합니다.</p>
<form method="post"><input type="hidden" name="handle" value="${escapeHtml(handle)}">
<button name="decision" value="approve">허락하고 구글로 로그인</button><button name="decision" value="deny">거절</button></form>`, headers);
}

export async function s256(verifier: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return btoa(String.fromCharCode(...new Uint8Array(digest))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/**
 * The client's (already validated) redirect URI with an OAuth error, its
 * state and our issuer (RFC 9207), as the library's authorizationErrorRedirect
 * builds it; written here so this file also loads outside workerd.
 */
export function errorRedirect(original: AuthRequest, issuer: string, description: string): string {
  const to = new URL(original.redirectUri);
  to.searchParams.set("error", "access_denied");
  to.searchParams.set("error_description", description);
  if (original.state) to.searchParams.set("state", original.state);
  to.searchParams.set("iss", issuer);
  return to.href;
}

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

/** Handles /authorize and /callback; undefined for any other path. */
export async function handleOwnerAuth(request: Request, env: OwnerAuthEnv, oauth: OAuthHelpers, fetchFn: typeof globalThis.fetch = (i, init) => globalThis.fetch(i, init)): Promise<Response | undefined> {
  const path = new URL(request.url).pathname;
  if (path !== "/authorize" && path !== "/callback") return undefined;
  if (!env.OWNER_EMAIL || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return page("설정이 끝나지 않았습니다", "<p>Worker 비밀값 OWNER_EMAIL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET을 넣어야 연결할 수 있습니다.</p>", undefined, 503);
  }
  try {
    if (path === "/authorize" && request.method === "GET") {
      const authRequest = await oauth.parseAuthRequest(request);
      const details = await oauth.describeConsent(authRequest);
      const consent = await oauth.beginConsent(authRequest);
      return consentPage(details, consent.handle, consent.headers);
    }
    if (path === "/authorize" && request.method === "POST") {
      const form = await request.formData();
      const handle = String(form.get("handle") ?? "");
      if (form.get("decision") !== "approve") {
        const denied = await oauth.denyConsent(request, handle);
        denied.headers.set("Location", denied.redirectTo);
        return new Response(null, { status: 302, headers: denied.headers });
      }
      const approved = await oauth.approveConsent(request, handle);
      const verifier = crypto.randomUUID() + crypto.randomUUID();
      const { state, headers } = await oauth.beginUpstream(approved.request, { data: { verifier }, headers: approved.headers });
      const google = new URL(GOOGLE_AUTHORIZE);
      for (const [k, v] of Object.entries({ client_id: env.GOOGLE_CLIENT_ID, redirect_uri: callbackUrl(request), response_type: "code", scope: "openid email", state, code_challenge: await s256(verifier), code_challenge_method: "S256", login_hint: env.OWNER_EMAIL, prompt: "select_account" })) google.searchParams.set(k, v);
      headers.set("Location", google.href);
      return new Response(null, { status: 302, headers });
    }
    if (path === "/callback" && request.method === "GET") {
      const { request: original, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
      const deny = (description: string) => {
        headers.set("Location", errorRedirect(original, new URL(request.url).origin, description));
        return new Response(null, { status: 302, headers });
      };
      const code = new URL(request.url).searchParams.get("code");
      if (!code) return deny("Google sign-in was cancelled");
      const token = await fetchFn(GOOGLE_TOKEN, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: callbackUrl(request), grant_type: "authorization_code", code_verifier: data.verifier }).toString(),
        signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
      });
      const tokenJson = await token.json().catch(() => ({})) as { access_token?: string };
      if (!token.ok || !tokenJson.access_token) return deny("Google sign-in failed");
      const info = await fetchFn(GOOGLE_USERINFO, { headers: { Authorization: `Bearer ${tokenJson.access_token}` }, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
      const user = await info.json().catch(() => ({})) as { email?: string; email_verified?: boolean };
      const owner = env.OWNER_EMAIL.trim().toLowerCase();
      if (!info.ok || user.email_verified !== true || user.email?.trim().toLowerCase() !== owner) return deny("Only the owner's Google account may connect");
      const { redirectTo } = await oauth.completeAuthorization({
        request: original,
        userId: "owner",
        metadata: { label: "owner" },
        scope: original.scope,
        props: { email: owner } satisfies OwnerProps,
      });
      headers.set("Location", redirectTo);
      return new Response(null, { status: 302, headers });
    }
    return new Response("허용하지 않는 요청입니다.", { status: 405 });
  } catch {
    // An invalid, expired or replayed request: shown here, never redirected to an unchecked address.
    return page("연결하지 못했습니다", "<p>요청이 잘못됐거나 만료됐습니다. Claude에서 연결을 처음부터 다시 시작하세요.</p>", undefined, 400);
  }
}
