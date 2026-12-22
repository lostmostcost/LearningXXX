import { DRIVE_SCOPE } from "./drive.ts";
import { escapeHtml, page, s256, type OwnerAuthEnv } from "./owner-auth.ts";

/**
 * /drive/connect: the owner gives this Worker access to their Google Drive.
 * Same Google client and the same /callback as the connector sign-in (one
 * redirect URI to register); a Drive sign-in is told apart by its state,
 * which only this flow stores. Only the owner's verified account is saved.
 */

const GOOGLE_AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO = "https://openidconnect.googleapis.com/v1/userinfo";
const STATE_PREFIX = "drive-state:";
const STATE_TTL_SECONDS = 600;
const AUTH_TIMEOUT_MS = 10_000;

export interface DriveAuthDeps {
  kv: KVNamespace;
  /** Saves the refresh token, then writes 서버/ once. */
  connect(refreshToken: string, email: string): Promise<void>;
  fetch?: typeof globalThis.fetch;
}

const callbackUrl = (request: Request) => `${new URL(request.url).origin}/callback`;

/** Handles /drive/connect, and /callback when it carries a Drive sign-in's state; undefined otherwise. */
export async function handleDriveAuth(request: Request, env: OwnerAuthEnv, deps: DriveAuthDeps): Promise<Response | undefined> {
  const url = new URL(request.url);
  const fetchFn = deps.fetch ?? ((i, init) => globalThis.fetch(i, init));
  if (url.pathname === "/callback") {
    const state = url.searchParams.get("state") ?? "";
    const verifier = state ? await deps.kv.get(STATE_PREFIX + state) : null;
    if (!verifier) return undefined;
    await deps.kv.delete(STATE_PREFIX + state);
    return finish(request, env, deps, fetchFn, verifier);
  }
  if (url.pathname !== "/drive/connect") return undefined;
  if (!env.OWNER_EMAIL || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) {
    return page("설정이 끝나지 않았습니다", "<p>Worker 비밀값 OWNER_EMAIL, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET을 넣어야 연결할 수 있습니다.</p>", undefined, 503);
  }
  if (request.method === "GET") {
    return page("구글 드라이브 연결", `<p>LMS 감시 서버가 확인 결과를 내 구글 드라이브의 <strong>YOLO UNIV/서버/</strong>에 쓰고, <strong>YOLO UNIV/받은 녹음/</strong> 폴더를 만듭니다. Mac 앱은 드라이브를 거쳐 이것을 받습니다.</p>
<p>구글이 <strong>드라이브 전체 보기·수정</strong> 권한을 묻습니다. 앱이 만든 YOLO UNIV 폴더를 찾아 그 안에 쓰려면 필요합니다. 서버는 YOLO UNIV 안의 <strong>서버</strong>·<strong>받은 녹음</strong> 폴더만 만들고 씁니다.</p>
<p>소유자 구글 계정(앱의 드라이브 동기화와 같은 계정)으로 로그인하세요.</p>
<form method="post"><button>구글로 연결</button></form>`);
  }
  if (request.method !== "POST") return new Response("허용하지 않는 요청입니다.", { status: 405 });
  const origin = request.headers.get("Origin");
  const fetchSite = request.headers.get("Sec-Fetch-Site");
  // page() sends Referrer-Policy: no-referrer, so the browser posts our own form with "Origin: null".
  // Sandboxed or foreign pages can send null too; Sec-Fetch-Site, which no page can set, tells them apart.
  const sameOrigin = !origin || origin === url.origin || (origin === "null" && fetchSite === "same-origin");
  if (!sameOrigin || fetchSite === "cross-site") {
    return page("요청을 거절했습니다", "<p>다른 사이트에서는 드라이브 연결을 시작할 수 없습니다.</p>", undefined, 403);
  }
  const state = crypto.randomUUID().replace(/-/g, "");
  const verifier = crypto.randomUUID() + crypto.randomUUID();
  await deps.kv.put(STATE_PREFIX + state, verifier, { expirationTtl: STATE_TTL_SECONDS });
  const google = new URL(GOOGLE_AUTHORIZE);
  for (const [k, v] of Object.entries({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: callbackUrl(request),
    response_type: "code",
    scope: `openid email ${DRIVE_SCOPE}`,
    state,
    code_challenge: await s256(verifier),
    code_challenge_method: "S256",
    access_type: "offline",
    prompt: "consent",
    login_hint: env.OWNER_EMAIL,
  })) google.searchParams.set(k, v);
  return new Response(null, { status: 302, headers: { Location: google.href, "Cache-Control": "no-store" } });
}

async function finish(request: Request, env: OwnerAuthEnv, deps: DriveAuthDeps, fetchFn: typeof globalThis.fetch, verifier: string): Promise<Response> {
  const fail = (text: string, status = 400) => page("드라이브를 연결하지 못했습니다", `<p>${escapeHtml(text)}</p><p><a href="/drive/connect">다시 연결</a></p>`, undefined, status);
  if (!env.OWNER_EMAIL || !env.GOOGLE_CLIENT_ID || !env.GOOGLE_CLIENT_SECRET) return fail("Worker 비밀값이 없습니다.", 503);
  const code = new URL(request.url).searchParams.get("code");
  if (!code) return fail("구글에서 연결을 취소했습니다.");
  const res = await fetchFn(GOOGLE_TOKEN, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ code, client_id: env.GOOGLE_CLIENT_ID, client_secret: env.GOOGLE_CLIENT_SECRET, redirect_uri: callbackUrl(request), grant_type: "authorization_code", code_verifier: verifier }).toString(),
    signal: AbortSignal.timeout(AUTH_TIMEOUT_MS),
  });
  const token = await res.json().catch(() => ({})) as { access_token?: string; refresh_token?: string; scope?: string };
  if (!res.ok || !token.access_token) return fail("구글 로그인을 마치지 못했습니다.");
  const revoke = () => fetchFn("https://oauth2.googleapis.com/revoke", { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, body: new URLSearchParams({ token: token.refresh_token ?? token.access_token! }).toString(), signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) }).catch(() => undefined);
  const info = await fetchFn(GOOGLE_USERINFO, { headers: { Authorization: `Bearer ${token.access_token}` }, signal: AbortSignal.timeout(AUTH_TIMEOUT_MS) });
  const user = await info.json().catch(() => ({})) as { email?: string; email_verified?: boolean };
  const owner = env.OWNER_EMAIL.trim().toLowerCase();
  if (!info.ok || user.email_verified !== true || user.email?.trim().toLowerCase() !== owner) {
    await revoke();
    return fail("소유자 구글 계정만 연결할 수 있습니다.", 403);
  }
  if (!token.scope?.split(" ").includes(DRIVE_SCOPE)) {
    await revoke();
    return fail("드라이브 권한이 빠졌습니다. 다시 연결하면서 구글 드라이브 항목을 체크하세요.");
  }
  if (!token.refresh_token) return fail("구글이 오래 쓰는 로그인을 주지 않았습니다. 다시 연결하세요.");
  await deps.connect(token.refresh_token, owner);
  return page("구글 드라이브를 연결했습니다", "<p>지금 한 번 쓰고, 이후 LMS를 수집하거나 자료·초안을 처리할 때마다 내 드라이브의 <strong>YOLO UNIV/서버/</strong>를 갱신합니다. 이 창은 닫아도 됩니다.</p>");
}
