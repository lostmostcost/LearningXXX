import { CollectionError, collectionError } from "./errors.ts";
import { KHU_COMMONS_BASE_URL } from "./learningx.ts";
import { KHU_CANVAS_BASE_URL } from "./canvas-client.ts";

/** An authorized, expiring direct original; never persist this URL or headers. */
export interface VideoSource {
  url: string;
  referer: string;
  expectedBytes?: number;
}

export interface CommonsVideoOptions {
  contentId: string;
  /** Cookie-carrying fetch from the user's signed-in session. */
  fetch: typeof globalThis.fetch;
  commonsBaseUrl?: string;
  canvasBaseUrl?: string;
  /**
   * WBS-116: where the official Commons player's MP4 may be served from. Used
   * only when Commons offers no download link; empty means no fallback.
   */
  playerMediaOrigins?: readonly string[];
}

/** The CDN the KHU Commons player streams its progressive MP4 from (seen 2026-12-05). */
export const KHU_COMMONS_MEDIA_ORIGINS: readonly string[] = ["https://khu-cms-object.cdn.gov-ntruss.com"];

const decodeXml = (text: string) => text.replace(/&(amp|lt|gt|quot|apos);/g, (_m, e: string) => ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" })[e]!);

/**
 * The desktop HTML5 media of the player's content description: a progressive
 * MP4 and the token the player itself appends as a query value. Undefined when
 * the content offers no such file (streaming list, other method, other shape).
 */
export function playerMedia(xml: string): { uri: string; authKey?: string; authValue?: string } | undefined {
  const desktop = /<main_media\b[^>]*>[\s\S]*?<desktop\b[^>]*>([\s\S]*?)<\/desktop>/.exec(xml)?.[1];
  const html5 = desktop && /<html5\b[^>]*>([\s\S]*?)<\/html5>/.exec(desktop)?.[1];
  if (!html5) return undefined;
  if (/<method\b[^>]*>\s*([^<]*?)\s*<\/method>/.exec(html5)?.[1]?.toLowerCase() !== "progressive") return undefined;
  const media = /<media_uri\b([^>]*)>\s*(?:<!\[CDATA\[)?\s*([^<\]]*?)\s*(?:\]\]>)?\s*<\/media_uri>/.exec(html5);
  if (!media?.[2]) return undefined;
  const attr = (name: string) => { const v = new RegExp(`\\b${name}="([^"]*)"`).exec(media[1] ?? "")?.[1]; return v === undefined ? undefined : decodeXml(v); };
  const authKey = attr("auth_key"), authValue = attr("auth_value");
  return { uri: decodeXml(media[2]), ...(authKey !== undefined && authValue !== undefined ? { authKey, authValue } : {}) };
}

export function httpsOrigin(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw collectionError("SOURCE_CHANGED", "영상 주소 형식이 올바르지 않습니다."); }
  if (url.protocol !== "https:" || url.username || url.password) {
    throw collectionError("SOURCE_CHANGED", "영상 주소가 안전한 HTTPS 주소가 아닙니다.");
  }
  return url.origin;
}

/** Called for EVERY attempt so expired signed URLs are never reused on retry. */
export function createCommonsVideoResolver(options: CommonsVideoOptions): (signal?: AbortSignal) => Promise<VideoSource> {
  if (!/^[\w-]{1,64}$/.test(options.contentId)) throw collectionError("SOURCE_CHANGED", "영상 식별자가 올바르지 않습니다.");
  const commons = httpsOrigin(options.commonsBaseUrl ?? KHU_COMMONS_BASE_URL);
  const canvas = httpsOrigin(options.canvasBaseUrl ?? KHU_CANVAS_BASE_URL);
  const mediaOrigins = new Set((options.playerMediaOrigins ?? []).map(httpsOrigin));
  return async (signal) => {
    try {
      const send = async (url: string, headers: Record<string, string>) => {
        let response: Response;
        try { response = await options.fetch(url, { redirect: "manual", headers, ...(signal ? { signal } : {}) }); }
        catch { throw collectionError("DOWNLOAD_FAILED", "영상 서버에 연결하지 못했습니다.", { retryable: true }); }
        if (response.url && httpsOrigin(response.url) !== commons) {
          await response.body?.cancel();
          throw collectionError("SOURCE_CHANGED", "영상 응답이 허용한 서버를 벗어났습니다.");
        }
        // Never follow redirects with the authenticated session. A new login/source is needed.
        if ([401, 403].includes(response.status) || (response.status >= 300 && response.status < 400)) {
          await response.body?.cancel();
          throw collectionError("AUTH_REQUIRED", "영상 접근 권한이나 학교 로그인을 확인한 뒤 다시 실행하세요.");
        }
        if (response.status !== 200) {
          await response.body?.cancel();
          throw collectionError("DOWNLOAD_FAILED", "영상 원본 정보를 받지 못했습니다.", { retryable: response.status >= 500 || response.status === 429 });
        }
        return response;
      };
      // Bound metadata as well as the media stream; an error page is not metadata.
      const text = async (response: Response, what: string) => {
        const reader = response.body?.getReader();
        let out = "";
        if (!reader) return out;
        const decoder = new TextDecoder();
        let bytes = 0;
        try {
          for (;;) {
            const part = await reader.read();
            if (part.done) break;
            bytes += part.value.length;
            if (bytes > 1024 * 1024) throw collectionError("SOURCE_CHANGED", `${what}가 너무 큽니다.`);
            out += decoder.decode(part.value, { stream: true });
          }
          return out + decoder.decode();
        } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
      };
      const body = await text(await send(`${commons}/CommonsCore2/v2/contents/${options.contentId}`, { Accept: "application/json" }), "영상 원본 정보");
      let data: unknown;
      try { data = JSON.parse(body); } catch { throw collectionError("SOURCE_CHANGED", "영상 원본 정보를 읽지 못했습니다."); }
      const meta = (data as { result?: { download_url?: unknown; extension?: unknown } } | null)?.result;
      if (String(meta?.extension).toLowerCase() !== "mp4") {
        throw collectionError("UNSUPPORTED_FORMAT", "이 강의는 MP4 영상이 아닙니다. 권한 제한·DRM·스트리밍은 우회하지 않습니다.");
      }
      const viewer = `${commons}/em/${options.contentId}`;
      if (typeof meta?.download_url === "string") {
        let url: URL;
        try { url = new URL(meta.download_url, commons); } catch { throw collectionError("SOURCE_CHANGED", "영상 원본 주소가 올바르지 않습니다."); }
        if (httpsOrigin(url.href) !== commons) throw collectionError("SOURCE_CHANGED", "다른 서버로 안내된 영상 주소는 받지 않았습니다.");
        const opened = await send(viewer, { Referer: `${canvas}/` });
        await opened.body?.cancel();
        return { url: url.href, referer: viewer };
      }
      // WBS-116 (owner decision 2026-12-05): since 2026-11 Commons sends no download link,
      // even when signed in. Take the progressive MP4 the official player plays for this
      // lecture, the way the player asks for it. Never a streaming list, DRM or another server.
      const unavailable = () => collectionError("UNSUPPORTED_FORMAT", "학교가 이 강의의 다운로드도 재생용 MP4도 제공하지 않습니다. 권한 제한·DRM·스트리밍은 우회하지 않습니다.");
      if (!mediaOrigins.size) throw unavailable();
      const opened = await send(viewer, { Referer: `${canvas}/` });
      await opened.body?.cancel();
      const media = playerMedia(await text(await send(`${commons}/viewer/ssplayer/uniplayer_support/content.php?content_id=${options.contentId}`, { Referer: viewer }), "재생 정보"));
      if (!media) throw unavailable();
      let url: URL;
      try { url = new URL(media.uri); } catch { throw collectionError("SOURCE_CHANGED", "재생용 영상 주소가 올바르지 않습니다."); }
      if (!mediaOrigins.has(httpsOrigin(url.href))) throw collectionError("SOURCE_CHANGED", "다른 서버로 안내된 영상 주소는 받지 않았습니다.");
      if (!url.pathname.toLowerCase().endsWith(".mp4")) throw unavailable();
      if (media.authKey !== undefined) {
        if (!/^[\w-]{1,32}$/.test(media.authKey) || !media.authValue || media.authValue.length > 4096) throw collectionError("SOURCE_CHANGED", "재생용 영상 인증 정보가 올바르지 않습니다.");
        url.searchParams.set(media.authKey, media.authValue);
      }
      // Cross-origin, a browser sends only the origin; Chromium cancels a request with a fuller Referer.
      return { url: url.href, referer: `${commons}/` };
    } catch (error) {
      if (error instanceof CollectionError) throw error;
      throw collectionError("DOWNLOAD_FAILED", "영상 원본 정보를 받는 중 연결이 중단되었습니다.", { retryable: true });
    }
  };
}
