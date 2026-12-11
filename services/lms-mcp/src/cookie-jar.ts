/**
 * A cookie jar with a fetch bound to it, for the school sign-in and the LMS
 * outside a browser. The Mac app gets this from Electron's session; a Worker
 * has to keep the cookies itself, across redirects too (the school sets its
 * cookies on 302 hops), and between runs (saved in the Durable Object).
 *
 * Requests go only to https hosts under khu.ac.kr: a redirect anywhere else is
 * refused, so neither the cookies nor the saved password can leave the school.
 */

export interface StoredCookie {
  name: string;
  value: string;
  domain: string;
  /** Without a Domain attribute the cookie goes back only to the exact host. */
  hostOnly: boolean;
  path: string;
  /** Epoch ms; absent for a session cookie, which lives as long as the jar. */
  expires?: number;
  secure: boolean;
}

const SCHOOL_HOST = /(^|\.)khu\.ac\.kr$/;
const MAX_REDIRECTS = 10;
const DEFAULT_TIMEOUT_MS = 15_000;
/** The school answers Chrome on a Mac, as it does for the app's Electron window. */
const USER_AGENT = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36";

export class NotSchoolAddressError extends Error {
  constructor() {
    super("학교 주소가 아닌 곳으로는 요청하지 않습니다.");
    this.name = "NotSchoolAddressError";
  }
}

export function assertSchoolUrl(url: URL): void {
  if (url.protocol !== "https:" || !SCHOOL_HOST.test(url.hostname)) throw new NotSchoolAddressError();
}

function domainMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

function defaultPath(url: URL): string {
  const path = url.pathname;
  if (!path.startsWith("/") || path === "/") return "/";
  const cut = path.lastIndexOf("/");
  return cut <= 0 ? "/" : path.slice(0, cut);
}

function pathMatches(requestPath: string, cookiePath: string): boolean {
  if (requestPath === cookiePath) return true;
  if (!requestPath.startsWith(cookiePath)) return false;
  return cookiePath.endsWith("/") || requestPath.charAt(cookiePath.length) === "/";
}

export class CookieJar {
  #cookies: StoredCookie[];
  readonly #now: () => number;
  readonly #fetch: typeof globalThis.fetch;
  readonly #timeoutMs: number;

  constructor(options: { saved?: readonly StoredCookie[]; now?: () => number; fetch?: typeof globalThis.fetch; timeoutMs?: number } = {}) {
    this.#now = options.now ?? (() => Date.now());
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.#cookies = (options.saved ?? []).filter((c) => c.expires === undefined || c.expires > this.#now());
  }

  /** For saving between runs. */
  toJSON(): StoredCookie[] {
    return this.#cookies.filter((c) => c.expires === undefined || c.expires > this.#now()).map((c) => ({ ...c }));
  }

  clear(): void {
    this.#cookies = [];
  }

  /** Reads Set-Cookie headers that `url` answered with. */
  store(url: URL, setCookies: readonly string[]): void {
    for (const line of setCookies) this.#storeOne(url, line);
  }

  #storeOne(url: URL, line: string): void {
    const [pair = "", ...attributes] = line.split(";");
    const eq = pair.indexOf("=");
    if (eq <= 0) return;
    const name = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    let domain = url.hostname;
    let hostOnly = true;
    let path = defaultPath(url);
    let expires: number | undefined;
    let maxAge: number | undefined;
    let secure = false;
    for (const attribute of attributes) {
      const at = attribute.indexOf("=");
      const key = (at < 0 ? attribute : attribute.slice(0, at)).trim().toLowerCase();
      const val = at < 0 ? "" : attribute.slice(at + 1).trim();
      if (key === "domain" && val) {
        const d = val.replace(/^\./, "").toLowerCase();
        if (!domainMatches(url.hostname, d) || !SCHOOL_HOST.test(d)) return; // never set cookies for another host or outside khu.ac.kr
        domain = d;
        hostOnly = false;
      } else if (key === "path" && val.startsWith("/")) path = val;
      else if (key === "expires") {
        const t = Date.parse(val);
        if (!Number.isNaN(t)) expires = t;
      } else if (key === "max-age" && /^-?\d+$/.test(val)) maxAge = Number(val);
      else if (key === "secure") secure = true;
    }
    if (maxAge !== undefined) expires = this.#now() + maxAge * 1000;
    this.#cookies = this.#cookies.filter((c) => !(c.name === name && c.domain === domain && c.path === path));
    if (expires !== undefined && expires <= this.#now()) return;
    this.#cookies.push({ name, value, domain, hostOnly, path, ...(expires !== undefined ? { expires } : {}), secure });
  }

  #matching(url: URL): StoredCookie[] {
    const now = this.#now();
    return this.#cookies
      .filter((c) => (c.expires === undefined || c.expires > now)
        && (c.hostOnly ? url.hostname === c.domain : domainMatches(url.hostname, c.domain))
        && pathMatches(url.pathname, c.path)
        && (!c.secure || url.protocol === "https:"))
      .sort((a, b) => b.path.length - a.path.length);
  }

  header(url: URL): string {
    return this.#matching(url).map((c) => `${c.name}=${c.value}`).join("; ");
  }

  /** Diagnostics: names of the cookies `url` would get, never their values. */
  names(url: string | URL): string[] {
    return this.#matching(new URL(url)).map((c) => c.name);
  }

  get(url: string | URL, name: string): string | undefined {
    return this.#matching(new URL(url)).find((c) => c.name === name)?.value;
  }

  /**
   * fetch through the jar. Redirects are followed here, one hop at a time, so
   * every hop's cookies are kept; with `redirect: "manual"` the 3xx itself is
   * returned (its cookies kept), which is how the Canvas client spots an
   * expired session.
   */
  readonly fetch: typeof globalThis.fetch = async (input, init) => {
    let url = new URL(input instanceof Request ? input.url : String(input));
    let method = (init?.method ?? "GET").toUpperCase();
    let body = init?.body;
    const headers = new Headers(init?.headers);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
      assertSchoolUrl(url);
      const sent = new Headers(headers);
      const cookie = this.header(url);
      if (cookie) sent.set("Cookie", cookie);
      if (!sent.has("User-Agent")) sent.set("User-Agent", USER_AGENT);
      const signal = init?.signal ?? (this.#timeoutMs > 0 ? AbortSignal.timeout(this.#timeoutMs) : undefined);
      const response = await this.#fetch(url, { method, headers: sent, redirect: "manual", ...(body !== undefined && body !== null ? { body } : {}), ...(signal ? { signal } : {}) });
      this.store(url, response.headers.getSetCookie());
      const location = response.headers.get("location");
      if (response.status < 300 || response.status >= 400 || location === null || init?.redirect === "manual") return response;
      await response.body?.cancel();
      const next = new URL(location, url);
      if (next.origin !== url.origin) headers.delete("Authorization");
      if (response.status === 303 || ((response.status === 301 || response.status === 302) && method === "POST")) {
        method = "GET";
        body = undefined;
        headers.delete("Content-Type");
      }
      headers.set("Referer", url.href);
      url = next;
    }
    throw new Error("학교 사이트의 주소 이동이 너무 많습니다.");
  };
}
