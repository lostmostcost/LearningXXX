import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, test } from "node:test";
import { CollectionManifest, Course, Week } from "@learningxxx/contracts";
import { stableId } from "../src/discovery.ts";
import { CanvasClient, CollectionError, LearningXClient, collectResources, createDirectoryStore, validPayload, viewerDownloadLink } from "../src/index.ts";
import type { ResourceCollectionResult } from "../src/index.ts";
import { BASE, lms, noWait } from "./fake-lms.ts";

const COMMONS = "https://commons.example.test";
const TOKEN = "synthetic.lx.token";
const accountKey = "acct_synthalpha01";
const courseId = stableId("course", accountKey, "77", "1001");
const course = Course.parse({ id: courseId, accountKey, termId: "77", sourceCourseId: "1001", title: "합성 논리회로" });
const weeks = ["501", "502"].map((sid, order) => Week.parse({ id: stableId("week", courseId, sid), courseId, sourceWeekId: sid, label: `${order + 1}주차`, order }));
const lxId = (cid: string) => stableId("resource", courseId, "file", `commons:${cid}`);

type Content = { body: string; ext: string; updated: string | number; opened?: boolean; type?: string };

/** Synthetic LearningX + Commons following the real shapes (khu-ecampus-archive flow). */
function learningx() {
  const state = {
    token: TOKEN as string | undefined,
    contents: new Map<string, Content>([
      ["c0ffee01", { body: "%PDF-1.7 week one", ext: "pdf", updated: "2026-09-02 10:00:00" }],
      ["c0ffee02", { body: "%PDF-1.7 week two", ext: "pdf", updated: 1_788_000_000_000 }],
    ]),
    extra: [] as Record<string, unknown>[],
    calls: [] as { url: string; auth: string | null; referer: string | null }[],
    emOpened: new Set<string>(),
    errorPage: new Set<string>(),
    /** Commons without download_url (since 2026-11-29); the viewer info names the file. */
    noDownloadUrl: new Set<string>(),
    /** Replaces the viewer playing info of a content (WBS-118 refusals). */
    viewerInfo: new Map<string, { status?: number; xml: string }>(),
  };
  const playingInfo = (cid: string, ext: string) =>
    `<?xml version="1.0"?><content><content_playing_info><content_id>${cid}</content_id><content_type>sharedocs</content_type>` +
    `<content_download_uri>/index.php?module=xn_media_content2013&amp;act=dispXn_media_content2013DownloadWebFile&amp;content_id=${cid}&amp;file_subpath=contents%5Cweb_files%5Coriginal.${ext}</content_download_uri>` +
    `</content_playing_info></content>`;
  const item = (cid: string, title: string) => {
    const c = state.contents.get(cid)!;
    return {
      content_type: "attendance_item",
      title,
      url: `${BASE}/courses/1001/modules/items/${cid}`,
      content_data: {
        opened: c.opened ?? true,
        item_content_data: { content_id: cid, content_type: c.type ?? c.ext, file_name: `${title}.${c.ext}`, last_updated_date: c.updated },
      },
    };
  };
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = new Headers(init?.headers);
    state.calls.push({ url: url.href, auth: headers.get("authorization"), referer: headers.get("referer") });
    if (url.origin === BASE && url.pathname === "/learningx/api/v1/courses/1001/modules") {
      if (headers.get("authorization") !== `Bearer ${TOKEN}`) return new Response("{}", { status: 401 });
      return Response.json([
        { module_id: 501, title: "1주차", module_items: [item("c0ffee01", "1주차 강의자료"), { content_type: "assignment", title: "과제" }] },
        { module_id: 999, title: "2주차", module_items: [item("c0ffee02", "2주차 강의자료"), ...state.extra] },
      ]);
    }
    if (url.origin === COMMONS) {
      let m = /^\/CommonsCore2\/v2\/contents\/(\w+)$/.exec(url.pathname);
      if (m) {
        const c = state.contents.get(m[1]!);
        if (!c) return Response.json({ detail_code: 51 }, { status: 404 });
        return Response.json({ result: { download_url: state.noDownloadUrl.has(m[1]!) ? null : `${COMMONS}/dl/${m[1]}`, extension: c.ext } });
      }
      if (url.pathname === "/viewer/ssplayer/uniplayer_support/content.php") {
        const cid = url.searchParams.get("content_id")!;
        const custom = state.viewerInfo.get(cid);
        if (custom) return new Response(custom.xml, { status: custom.status ?? 200 });
        return new Response(playingInfo(cid, state.contents.get(cid)!.ext));
      }
      if (url.pathname === "/index.php") {
        const cid = url.searchParams.get("content_id")!;
        if (!state.emOpened.has(cid) || headers.get("referer") !== `${COMMONS}/em/${cid}`) return new Response("<!DOCTYPE html><html>error</html>", { status: 500 });
        return new Response(state.contents.get(cid)!.body);
      }
      m = /^\/em\/(\w+)$/.exec(url.pathname);
      if (m) {
        state.emOpened.add(m[1]!);
        return new Response("<html>viewer</html>");
      }
      m = /^\/dl\/(\w+)$/.exec(url.pathname);
      if (m) {
        // Like the real Commons: no viewer session or wrong Referer → 500 HTML error page.
        if (!state.emOpened.has(m[1]!) || headers.get("referer") !== `${COMMONS}/em/${m[1]}` || state.errorPage.has(m[1]!)) {
          return new Response("<!DOCTYPE html><html>error</html>", { status: state.errorPage.has(m[1]!) ? 200 : 500 });
        }
        return new Response(state.contents.get(m[1]!)!.body);
      }
    }
    assert.fail(`unexpected request ${url.href}`);
  }) as typeof globalThis.fetch;
  return { state, fetch };
}

function setup() {
  const canvas = lms();
  const lx = learningx();
  const root = mkdtempSync(join(tmpdir(), "wbs039-"));
  const client = new CanvasClient({ baseUrl: BASE, fetch: canvas.fetch, getAuthHeaders: async () => ({}) });
  const learningxClient = new LearningXClient({ canvasBaseUrl: BASE, commonsBaseUrl: COMMONS, fetch: lx.fetch, getToken: async () => lx.state.token });
  const store = createDirectoryStore(root);
  const now = () => new Date("2026-11-01T09:00:00Z");
  const run = (previous?: CollectionManifest) => collectResources({ client, learningx: learningxClient, store, course, weeks, previous, now, retry: noWait() });
  return { lx, root, run };
}

const manifest = (r: ResourceCollectionResult): CollectionManifest =>
  CollectionManifest.parse({
    schemaVersion: 1, course, weeks, revision: 1, syncRunId: "55555555-5555-4555-8555-000000000001",
    generatedAt: "2026-11-01T09:00:00Z", items: r.items, tombstones: r.tombstones,
  });
const find = (r: ResourceCollectionResult, cid: string) => r.items.find((i) => i.resource.id === lxId(cid));
const downloads = (calls: { url: string }[]) => calls.filter((c) => c.url.includes("/dl/")).length;

describe("LearningX lecture materials (WBS-039)", () => {
  test("opened PDFs are stored as file resources in their week, with the viewer session and Referer", async () => {
    const { lx, root, run } = setup();
    const r = await run();
    assert.deepEqual(r.errors, []);
    manifest(r);
    const one = find(r, "c0ffee01")!;
    assert.equal(one.resource.kind, "file");
    assert.equal(one.resource.weekId, weeks[0]!.id, "module_id matches the Canvas module");
    assert.equal(find(r, "c0ffee02")!.resource.weekId, weeks[1]!.id, "unknown module_id falls back to the week label");
    assert.equal(one.resource.updatedAt, "2026-09-02T01:00:00Z", "a zoneless date is Seoul time");
    assert.equal(find(r, "c0ffee02")!.resource.updatedAt, "2026-08-29T10:40:00Z", "epoch milliseconds");
    const asset = one.assets[0]!;
    assert.equal(asset.mediaType, "application/pdf");
    assert.equal(asset.originalName, "1주차 강의자료.pdf");
    assert.equal(readFileSync(join(root, asset.storageKey), "utf8"), "%PDF-1.7 week one");
    assert.equal(downloads(lx.state.calls), 2);
  });

  test("the token goes only to the LearningX API, never to Commons", async () => {
    const { lx, run } = setup();
    await run();
    for (const call of lx.state.calls) {
      assert.equal(call.auth !== null, call.url.includes("/learningx/api/"), call.url);
    }
  });

  test("generic LearningX files resolve their real format from Commons and are reused", async () => {
    const { lx, root, run } = setup();
    lx.state.contents.set("c0ffee01", { body: "%PDF-1.7 syllabus", ext: "pdf", type: "file", updated: "2026-09-02 10:00:00" });
    const first = await run();
    assert.deepEqual(first.errors, []);
    const one = find(first, "c0ffee01")!;
    assert.equal(one.assets[0]!.mediaType, "application/pdf");
    assert.equal(readFileSync(join(root, one.assets[0]!.storageKey), "utf8"), "%PDF-1.7 syllabus");
    assert.equal(one.resource.weekId, weeks[0]!.id);
    lx.state.calls.length = 0;
    const second = await run(manifest(first));
    assert.deepEqual(find(second, "c0ffee01"), one);
    assert.equal(lx.state.calls.some(c => c.url.startsWith(COMMONS)), false);
  });

  test("unsupported metadata on a generic file fails alone and keeps the previous original", async () => {
    const { lx, run } = setup();
    const first = await run();
    lx.state.contents.set("c0ffee01", { body: "not a document", ext: "exe", type: "file", updated: "2026-10-02 10:00:00" });
    lx.state.calls.length = 0;
    const second = await run(manifest(first));
    assert.equal(second.errors[0]?.code, "UNSUPPORTED_FORMAT");
    assert.deepEqual(find(second, "c0ffee01"), find(first, "c0ffee01"));
    assert.equal(lx.state.calls.some(c => c.url.includes("/dl/")), false);
    assert.ok(find(second, "c0ffee02"));
  });

  test("generic files without a filename use the resolved extension; closed files are never requested", async () => {
    const { lx, run } = setup();
    lx.state.contents.set("syllabus01", { body: "PK\u0003\u0004document", ext: "docx", updated: 1 });
    lx.state.extra.push(
      { content_type: "attendance_item", title: "강의계획서", content_data: { opened: true, item_content_data: { content_id: "syllabus01", content_type: "file" } } },
      { content_type: "attendance_item", title: "미공개", content_data: { opened: false, item_content_data: { content_id: "closed01", content_type: "file" } } },
    );
    const r = await run();
    assert.deepEqual(r.errors, []);
    assert.equal(find(r, "syllabus01")!.assets[0]!.originalName, "강의계획서.docx");
    assert.equal(lx.state.calls.some(c => c.url.includes("closed01")), false);
  });

  test("an unchanged material is reused without contacting Commons", async () => {
    const { lx, run } = setup();
    const first = await run();
    lx.state.calls.length = 0;
    const second = await run(manifest(first));
    assert.deepEqual(second.errors, []);
    assert.equal(lx.state.calls.filter((c) => c.url.startsWith(COMMONS)).length, 0);
    assert.equal(find(second, "c0ffee01")!.resource.revision, 1);
  });

  test("an updated material is downloaded again and its revision rises", async () => {
    const { lx, run } = setup();
    const first = await run();
    lx.state.contents.set("c0ffee01", { body: "%PDF-1.7 week one v2", ext: "pdf", updated: "2026-10-02 10:00:00" });
    const second = await run(manifest(first));
    assert.equal(find(second, "c0ffee01")!.resource.revision, 2);
    assert.equal(downloads(lx.state.calls), 3);
  });

  test("an HTML error page is never saved as a PDF; the previous good copy stays", async () => {
    const { lx, run } = setup();
    const first = await run();
    lx.state.contents.set("c0ffee01", { body: "%PDF-1.7 new", ext: "pdf", updated: "2026-10-03 10:00:00" });
    lx.state.errorPage.add("c0ffee01");
    const second = await run(manifest(first));
    assert.equal(second.errors[0]?.code, "DOWNLOAD_FAILED");
    assert.equal(second.errors[0]?.resourceSourceId, "commons:c0ffee01");
    assert.deepEqual(find(second, "c0ffee01"), find(first, "c0ffee01"));
  });

  test("movies and not-yet-open items are listed as skipped, not fetched", async () => {
    const { lx, run } = setup();
    lx.state.contents.set("feed0001", { body: "", ext: "mp4", type: "movie", updated: "2026-09-02 10:00:00" });
    lx.state.extra.push(
      { content_type: "attendance_item", title: "강의 영상", content_data: { item_content_data: { content_id: "feed0001", content_type: "movie" } } },
      { content_type: "attendance_item", title: "다음 주", content_data: { opened: false, item_content_data: { content_id: "not_open", content_type: "pdf" } } },
    );
    const r = await run();
    assert.deepEqual(r.skippedTypes, { Page: 1, ExternalUrl: 1, "learningx:movie": 1, "learningx:not_open": 1 });
    assert.equal(lx.state.calls.some((c) => c.url.includes("feed0001")), false);
  });

  test("without a LearningX sign-in the run stops as AUTH_REQUIRED", async () => {
    const { lx, run } = setup();
    lx.state.token = undefined;
    await assert.rejects(run(), (e) => e instanceof CollectionError && e.appError.code === "AUTH_REQUIRED");
    lx.state.token = "expired.token";
    await assert.rejects(run(), (e) => e instanceof CollectionError && e.appError.code === "AUTH_REQUIRED" && e.appError.detail?.httpStatus === 401);
  });

  test("WBS-118: without download_url the viewer's original file is downloaded", async () => {
    const { lx, run } = setup();
    lx.state.noDownloadUrl.add("c0ffee01");
    const r = await run();
    assert.deepEqual(r.errors, []);
    assert.ok(find(r, "c0ffee01"));
    const order = lx.state.calls.filter((c) => c.url.includes("c0ffee01")).map((c) => new URL(c.url).pathname);
    assert.deepEqual(order, ["/CommonsCore2/v2/contents/c0ffee01", "/em/c0ffee01", "/viewer/ssplayer/uniplayer_support/content.php", "/index.php"]);
    const info = lx.state.calls.find((c) => c.url.includes("content.php"))!;
    assert.equal(info.referer, `${COMMONS}/em/c0ffee01`);
    assert.equal(lx.state.calls.some((c) => c.url.includes("content.php?content_id=c0ffee02")), false, "download_url still wins");
  });

  test("WBS-118: a missing, foreign, mismatched or oversized viewer link is refused", async () => {
    const link = (uri: string) => `<content><content_playing_info><content_download_uri>${uri}</content_download_uri></content_playing_info></content>`;
    const cases: [{ status?: number; xml: string }, string, string][] = [
      [{ xml: "<content><content_playing_info></content_playing_info></content>" }, "SOURCE_CHANGED", "다운로드 주소"],
      [{ xml: link("https://evil.example.test/index.php?file_subpath=original.pdf") }, "SOURCE_CHANGED", "다른 주소"],
      [{ xml: link("/index.php?content_id=c0ffee01&amp;file_subpath=contents%5Cweb_files%5Coriginal.exe") }, "SOURCE_CHANGED", "형식"],
      [{ xml: link("/a") + link("/b") }, "SOURCE_CHANGED", "다운로드 주소"],
      [{ xml: link("<b>/index.php</b>") }, "SOURCE_CHANGED", "다운로드 주소"],
      [{ xml: "x".repeat(1024 * 1024 + 1) }, "SOURCE_CHANGED", "다운로드 주소"],
      [{ status: 404, xml: "" }, "SOURCE_CHANGED", "다운로드 주소"],
      [{ status: 503, xml: "" }, "DOWNLOAD_FAILED", "일시적"],
    ];
    for (const [info, code, words] of cases) {
      const { lx, run } = setup();
      lx.state.noDownloadUrl.add("c0ffee01");
      lx.state.viewerInfo.set("c0ffee01", info);
      const r = await run();
      assert.equal(r.errors[0]?.code, code, info.xml.slice(0, 80));
      assert.match(r.errors[0]!.message, new RegExp(words));
      assert.equal(find(r, "c0ffee01"), undefined);
      assert.equal(lx.state.calls.some((c) => !c.url.startsWith(COMMONS) && !c.url.startsWith(BASE)), false);
    }
  });

  test("WBS-118: viewer link parsing decodes entities and CDATA", () => {
    assert.equal(viewerDownloadLink("<content_download_uri>/i?a=1&amp;b=2</content_download_uri>"), "/i?a=1&b=2");
    assert.equal(viewerDownloadLink("<content_download_uri><![CDATA[/i?a=1&b=2]]></content_download_uri>"), "/i?a=1&b=2");
    assert.equal(viewerDownloadLink("<content_download_uri> </content_download_uri>"), undefined);
    assert.equal(viewerDownloadLink("none"), undefined);
  });

  test("payload check rejects HTML and wrong magic bytes", () => {
    const b = (s: string) => new Uint8Array(Buffer.from(s, "latin1"));
    assert.equal(validPayload(b("%PDF-1.4"), "pdf"), true);
    assert.equal(validPayload(b("  <!DOCTYPE html>"), "pdf"), false);
    assert.equal(validPayload(b("PK\x03\x04rest"), "pdf"), false);
    assert.equal(validPayload(b("PK\x03\x04rest"), "pptx"), true);
    assert.equal(validPayload(b(""), "pdf"), false);
  });
});
