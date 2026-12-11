import assert from "node:assert/strict";
import test from "node:test";
import { CookieJar, NotSchoolAddressError } from "../src/cookie-jar.ts";

test("keeps cookies set on redirect hops and sends them back by domain and path", async () => {
  const seen: Record<string, string> = {};
  const jar = new CookieJar({
    fetch: async (input, init) => {
      const url = new URL(String(input));
      seen[url.pathname] = new Headers(init?.headers).get("cookie") ?? "";
      if (url.pathname === "/a") return new Response(null, { status: 302, headers: { Location: "https://b.khu.ac.kr/b", "Set-Cookie": "wide=1; Domain=.khu.ac.kr; Path=/" } });
      if (url.pathname === "/b") return new Response(null, { status: 302, headers: { Location: "/c/d", "Set-Cookie": "only=2; Path=/c" } });
      return new Response("done");
    },
  });
  const res = await jar.fetch("https://a.khu.ac.kr/a");
  assert.equal(await res.text(), "done");
  assert.equal(seen["/b"], "wide=1");
  assert.equal(seen["/c/d"], "only=2; wide=1");
  assert.equal(jar.get("https://a.khu.ac.kr/", "only"), undefined, "a host-only cookie stays on its host");
});

test("refuses any address outside the school, also by redirect", async () => {
  const jar = new CookieJar({ fetch: async () => new Response(null, { status: 302, headers: { Location: "https://evil.example/steal" } }) });
  await assert.rejects(jar.fetch("https://example.com/"), NotSchoolAddressError);
  await assert.rejects(jar.fetch("http://khcanvas.khu.ac.kr/"), NotSchoolAddressError);
  await assert.rejects(jar.fetch("https://khcanvas.khu.ac.kr/"), NotSchoolAddressError);
});

test("manual redirect returns the 3xx but keeps its cookies; POST becomes GET after 302", async () => {
  const methods: string[] = [];
  const jar = new CookieJar({
    fetch: async (input, init) => {
      methods.push(`${init?.method} ${new URL(String(input)).pathname} ${init?.body ? "body" : "-"}`);
      if (new URL(String(input)).pathname === "/post") return new Response(null, { status: 302, headers: { Location: "/after", "Set-Cookie": "s=1" } });
      return new Response("ok");
    },
  });
  const manual = await jar.fetch("https://x.khu.ac.kr/post", { method: "POST", body: "a=1", redirect: "manual" });
  assert.equal(manual.status, 302);
  assert.equal(jar.get("https://x.khu.ac.kr/", "s"), "1");
  await jar.fetch("https://x.khu.ac.kr/post", { method: "POST", body: "a=1" });
  assert.deepEqual(methods.slice(1), ["POST /post body", "GET /after -"]);
});

test("expired and deleted cookies are dropped; the jar survives a save and load", () => {
  let now = 1_000_000;
  const jar = new CookieJar({ now: () => now });
  const url = new URL("https://khcanvas.khu.ac.kr/");
  jar.store(url, ["a=1; Max-Age=60", "b=2", "c=3; Max-Age=0"]);
  assert.equal(jar.header(url), "a=1; b=2");
  const again = new CookieJar({ saved: JSON.parse(JSON.stringify(jar.toJSON())), now: () => now });
  now += 61_000;
  assert.equal(again.header(url), "b=2");
});

test("strips Authorization across origins, rejects non-school cookie domains, and sets a default timeout signal", async () => {
  const seenAuth: Record<string, string | null> = {};
  let hadSignal = false;
  const jar = new CookieJar({
    fetch: async (input, init) => {
      const url = new URL(String(input));
      seenAuth[url.host] = new Headers(init?.headers).get("authorization");
      if (init?.signal) hadSignal = true;
      if (url.host === "a.khu.ac.kr") {
        return new Response(null, {
          status: 302,
          headers: { Location: "https://b.khu.ac.kr/next", "Set-Cookie": "bad=1; Domain=ac.kr; Path=/" },
        });
      }
      return new Response("ok");
    },
  });
  await jar.fetch("https://a.khu.ac.kr/start", { headers: { Authorization: "Bearer secret" } });
  assert.equal(seenAuth["a.khu.ac.kr"], "Bearer secret");
  assert.equal(seenAuth["b.khu.ac.kr"], null, "Authorization is stripped on cross-host redirect");
  assert.equal(jar.get("https://b.khu.ac.kr/", "bad"), undefined, "non-school domain cookie is ignored");
  assert.equal(hadSignal, true, "default timeout signal is attached");
});
