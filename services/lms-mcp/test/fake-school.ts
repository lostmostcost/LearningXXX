/**
 * A fake KHU sign-in in front of the real school-login.ts flow: the login page
 * sets the CSRF cookie, the form answers with the LearningX callback, and the
 * callback (after a redirect hop, as the school does) sets the token cookie.
 */
export const GOOD = { schoolId: "2026000000", password: "right-password" };

function jwt(expSeconds: number): string {
  const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
  return `${enc({ alg: "none" })}.${enc({ exp: expSeconds })}.sig`;
}

export function fakeSchool(options: { now: () => number }) {
  const calls: string[] = [];
  const fetch: typeof globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    calls.push(`${init?.method ?? "GET"} ${url.host}${url.pathname}`);
    const cookie = new Headers(init?.headers).get("cookie") ?? "";
    if (url.pathname === "/xn-sso/login.php") {
      return new Response("<form>", { headers: { "Set-Cookie": "xn_sso_csrf_token_for_this_login=csrf123; Path=/; Secure" } });
    }
    if (url.pathname === "/xn-sso/gw-cb.php" && init?.method === "POST") {
      if (!cookie.includes("xn_sso_csrf_token_for_this_login=csrf123")) return new Response("no csrf", { status: 400 });
      const form = new URLSearchParams(String(init.body));
      if (form.get("login_user_id") !== GOOD.schoolId || form.get("login_user_password") !== GOOD.password) return new Response("로그인 오류: 인증에 실패했습니다");
      return new Response(`<iframe src="https://khcanvas.khu.ac.kr/learningx/login/from_cc?result=ok&amp;x=1">`);
    }
    if (url.pathname === "/learningx/login/from_cc") {
      return new Response(null, { status: 302, headers: { Location: "/learningx/dashboard", "Set-Cookie": `xn_api_token=${jwt(Math.floor(options.now() / 1000) + 7200)}; Domain=khu.ac.kr; Path=/; Secure` } });
    }
    if (url.pathname === "/learningx/dashboard") return new Response("ok");
    return new Response("not found", { status: 404 });
  };
  return { fetch, calls };
}
