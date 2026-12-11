/**
 * The Worker's side of the Google Drive two-way sync (docs/specs/lms-remote-mcp.md
 * "드라이브에서의 자리"). With the owner's Drive connected, after each LMS check
 * the Worker writes what it knows into `YOLO UNIV/서버/` of the owner's Drive:
 * the change log the Mac app turns into notifications, a readable summary,
 * and its state. It also keeps a `YOLO UNIV/받은 녹음/` folder for recordings
 * the Mac app takes in and transcribes. Into the course folders it only adds
 * lecture files the app has not put there yet (materials.ts), tagged the way
 * the app tags its own, so the app takes them over instead of uploading again;
 * it never changes or removes anything there.
 *
 * Plain fetch to Google only. Every write is one request (multipart upload),
 * and a file whose content did not change is not sent again, so a check stays
 * well inside the Workers free plan's 50 requests per invocation.
 */

export const ROOT_FOLDER = "YOLO UNIV";
export const SERVER_FOLDER = "서버";
export const INBOX_FOLDER = "받은 녹음";
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER = "application/vnd.google-apps.folder";
const API_TIMEOUT_MS = 15_000;
const TRANSFER_TIMEOUT_MS = 30_000;
/** Marks the Worker's own files, so the app can tell them from the student's. */
const SERVER_PROPERTY = { yolo_server: "1" };

export interface DriveLink {
  refreshToken: string;
  email: string;
  connectedAt: string;
  rootId?: string | undefined;
  serverId?: string | undefined;
  inboxId?: string | undefined;
  /** File name in 서버/ → Drive id and the SHA-256 of what was last written. */
  files: Record<string, { id: string; sha: string }>;
  lastPushAt?: string | undefined;
  /** Korean, for the owner. Cleared by the next push that works. */
  error?: string | undefined;
  /** Google refused the refresh token: nothing is tried until the owner connects again. */
  expired?: boolean | undefined;
  /** Course folders the Worker found or made for lecture files: path under YOLO UNIV → id. */
  paths?: Record<string, string> | undefined;
}

export interface DriveFile {
  name: string;
  mimeType: string;
  text: string;
}

export interface DriveKeyValue {
  getValue<T>(key: string): T | undefined;
  setValue(key: string, value: unknown): void;
  deleteValue(key: string): void;
}

export interface DriveClientConfig {
  clientId: string;
  clientSecret: string;
}

export type DriveStatus =
  | { connected: false; howTo: string }
  | { connected: true; email: string; connectedAt: string; lastPushAt?: string | undefined; error?: string | undefined; expired: boolean; inboxFolder?: string | undefined; serverFolder?: string | undefined };

const LINK_KEY = "drive";
const ACCESS_KEY = "driveAccess";

class DriveFailure extends Error {
  readonly expired: boolean;
  readonly status: number | undefined;
  constructor(message: string, expired = false, status?: number) {
    super(message);
    this.expired = expired;
    this.status = status;
  }
}

async function sha256(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return [...new Uint8Array(bytes)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const quote = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;
const folderUrl = (id: string | undefined) => (id ? `https://drive.google.com/drive/folders/${id}` : undefined);

export class DriveSync {
  readonly #store: DriveKeyValue;
  readonly #client: () => DriveClientConfig | undefined;
  readonly #fetch: typeof globalThis.fetch;
  readonly #now: () => Date;

  constructor(o: { store: DriveKeyValue; client: () => DriveClientConfig | undefined; fetch?: typeof globalThis.fetch; now?: () => Date }) {
    this.#store = o.store;
    this.#client = o.client;
    this.#fetch = o.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#now = o.now ?? (() => new Date());
  }

  /** Saves the owner's Drive sign-in. A new account starts with fresh folders. */
  connect(refreshToken: string, email: string): void {
    const old = this.#store.getValue<DriveLink>(LINK_KEY);
    const keep = old && old.email === email ? { rootId: old.rootId, serverId: old.serverId, inboxId: old.inboxId, files: old.files, paths: old.paths } : { files: {} };
    this.#store.setValue(LINK_KEY, { ...keep, refreshToken, email, connectedAt: this.#now().toISOString() } satisfies DriveLink);
    this.#store.deleteValue(ACCESS_KEY);
  }

  status(): DriveStatus {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    if (!link) return { connected: false, howTo: "서버 주소 뒤에 /drive/connect를 열어 구글 드라이브를 연결하세요." };
    return {
      connected: true,
      email: link.email,
      connectedAt: link.connectedAt,
      lastPushAt: link.lastPushAt,
      error: link.error,
      expired: !!link.expired,
      inboxFolder: folderUrl(link.inboxId),
      serverFolder: folderUrl(link.serverId),
    };
  }

  /**
   * Writes the files into 서버/ (skipping those whose content is unchanged).
   * Returns what happened in one Korean line; never throws.
   */
  async push(files: readonly DriveFile[]): Promise<string> {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    if (!link) return "드라이브 연결 안 됨";
    if (link.expired) return "드라이브 연결 만료: 다시 연결 필요";
    const save = () => this.#store.setValue(LINK_KEY, link);
    try {
      link.rootId = await this.#folder(link, link.rootId, ROOT_FOLDER, "root");
      link.serverId = await this.#folder(link, link.serverId, SERVER_FOLDER, link.rootId);
      link.inboxId = await this.#folder(link, link.inboxId, INBOX_FOLDER, link.rootId);
      save();
      // One listing of 서버/ shows which files are still there (deleted or trashed ones are written again).
      const q = `${quote(link.serverId)} in parents and trashed = false`;
      const listed = await (await this.#call(link, `${API}/files?${new URLSearchParams({ q, fields: "files(id,name)", pageSize: "100", spaces: "drive", orderBy: "createdTime" })}`)).json() as { files?: { id: string; name: string }[] };
      const present = new Map<string, string>();
      for (const f of listed.files ?? []) if (!present.has(f.name)) present.set(f.name, f.id);
      const ids = new Set(present.values());
      let written = 0;
      for (const file of files) {
        const sha = await sha256(file.text);
        const known = link.files[file.name];
        const id = known && ids.has(known.id) ? known.id : present.get(file.name);
        if (known?.sha === sha && id === known.id) continue;
        link.files[file.name] = { id: await this.#write(link, id, link.serverId, file), sha };
        written += 1;
        save();
      }
      link.lastPushAt = this.#now().toISOString();
      delete link.error;
      save();
      return `드라이브에 ${written}개 씀`;
    } catch (error) {
      const failure = error instanceof DriveFailure ? error : new DriveFailure("구글 드라이브에 연결하지 못했습니다. 다음 확인 때 다시 시도합니다.");
      link.error = failure.message;
      if (failure.expired) {
        link.expired = true;
        this.#store.deleteValue(ACCESS_KEY);
      }
      save();
      return `드라이브 실패: ${failure.message}`;
    }
  }

  /**
   * A small text file the app left in 서버/ (e.g. 앱 신호.json), or undefined
   * when there is none, Drive is not connected, or it cannot be read. Never throws.
   */
  async read(name: string, maxBytes = 256 * 1024): Promise<string | undefined> {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    if (!link?.serverId || link.expired) return undefined;
    try {
      const q = `name = ${quote(name)} and ${quote(link.serverId)} in parents and trashed = false`;
      const found = await (await this.#call(link, `${API}/files?${new URLSearchParams({ q, fields: "files(id,size)", pageSize: "1", spaces: "drive", orderBy: "modifiedTime desc" })}`)).json() as { files?: { id: string; size?: string }[] };
      const file = found.files?.[0];
      if (!file || Number(file.size ?? 0) > maxBytes) return undefined;
      return await (await this.#call(link, `${API}/files/${encodeURIComponent(file.id)}?alt=media`)).text();
    } catch {
      return undefined;
    }
  }

  /**
   * Any file in the owner's Drive by id, for a file draft too large for a tool call.
   * Google Docs/Sheets/Slides have no file to send, so they are refused.
   */
  async download(id: string, maxBytes: number): Promise<{ name: string; mimeType: string; bytes: Uint8Array }> {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    if (!link) throw new DriveFailure("서버에 구글 드라이브가 연결되어 있지 않습니다. 서버 주소 뒤에 /drive/connect로 연결하세요.");
    if (link.expired) throw new DriveFailure("구글 드라이브 연결이 만료됐습니다. 서버 주소 뒤에 /drive/connect를 열어 다시 연결하세요.", true);
    const meta = await (await this.#call(link, `${API}/files/${encodeURIComponent(id)}?fields=id,name,mimeType,size,trashed`)).json() as { name?: string; mimeType?: string; size?: string; trashed?: boolean };
    if (meta.trashed) throw new DriveFailure("휴지통에 있는 드라이브 파일입니다.");
    if (meta.mimeType?.startsWith("application/vnd.google-apps.")) throw new DriveFailure("구글 문서·시트·슬라이드는 파일이 아닙니다. PDF나 docx로 내보내 드라이브에 저장한 뒤 그 파일을 주세요.");
    if (meta.size === undefined || Number(meta.size) > maxBytes) throw new DriveFailure(`드라이브 파일이 ${Math.round(maxBytes / 1_000_000)}MB보다 큽니다.`);
    const bytes = new Uint8Array(await (await this.#call(link, `${API}/files/${encodeURIComponent(id)}?alt=media`, {}, false, TRANSFER_TIMEOUT_MS)).arrayBuffer());
    if (bytes.byteLength > maxBytes) throw new DriveFailure(`드라이브 파일이 ${Math.round(maxBytes / 1_000_000)}MB보다 큽니다.`);
    return { name: meta.name ?? "", mimeType: meta.mimeType ?? "application/octet-stream", bytes };
  }

  /** Connected and not expired: lecture files may be written. */
  usable(): boolean {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    return !!link && !link.expired;
  }

  /** The `yk` of every file the app (or the Worker for it) tagged with this account's `ya`. */
  async taggedKeys(tag: string): Promise<Set<string>> {
    const link = this.#linked();
    const out = new Set<string>();
    let token: string | undefined;
    do {
      const params = new URLSearchParams({ q: `appProperties has { key='ya' and value=${quote(tag)} } and trashed = false`, fields: "nextPageToken,files(appProperties)", pageSize: "1000", spaces: "drive" });
      if (token) params.set("pageToken", token);
      const page = await (await this.#call(link, `${API}/files?${params}`)).json() as { nextPageToken?: string; files?: { appProperties?: Record<string, string> }[] };
      for (const f of page.files ?? []) if (f.appProperties?.yk) out.add(f.appProperties.yk);
      token = page.nextPageToken;
    } while (token);
    return out;
  }

  /**
   * A new file in `YOLO UNIV/<segments…>` (folders found by name or made),
   * in one resumable upload. Returns its id.
   */
  async addFile(segments: readonly string[], file: { name: string; mimeType: string; bytes: Uint8Array; appProperties: Record<string, string> }): Promise<string> {
    const link = this.#linked();
    const save = () => this.#store.setValue(LINK_KEY, link);
    if (!this.#verified.has("") || !link.rootId) link.rootId = await this.#folder(link, link.rootId, ROOT_FOLDER, "root");
    this.#verified.add("");
    link.paths ??= {};
    let parent = link.rootId;
    for (let i = 0; i < segments.length; i += 1) {
      const path = segments.slice(0, i + 1).join("/");
      const known = link.paths[path];
      parent = this.#verified.has(path) && known ? known : await this.#folder(link, known, segments[i]!, parent);
      link.paths[path] = parent;
      this.#verified.add(path);
    }
    save();
    const start = await this.#call(link, `${UPLOAD}/files?uploadType=resumable&fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json; charset=UTF-8", "X-Upload-Content-Type": file.mimeType, "X-Upload-Content-Length": String(file.bytes.byteLength) },
      body: JSON.stringify({ name: file.name, parents: [parent], mimeType: file.mimeType, appProperties: file.appProperties }),
    });
    const session = start.headers.get("location");
    await start.body?.cancel();
    if (!session || !session.startsWith(`${UPLOAD}/`)) throw new DriveFailure("드라이브가 올릴 주소를 주지 않았습니다.");
    const done = await this.#call(link, session, { method: "PUT", headers: { "Content-Type": file.mimeType }, body: file.bytes as Uint8Array<ArrayBuffer> }, false, TRANSFER_TIMEOUT_MS);
    return (await done.json() as { id: string }).id;
  }

  readonly #verified = new Set<string>();

  #linked(): DriveLink {
    const link = this.#store.getValue<DriveLink>(LINK_KEY);
    if (!link) throw new DriveFailure("구글 드라이브가 연결되어 있지 않습니다.");
    if (link.expired) throw new DriveFailure("구글 드라이브 연결이 만료됐습니다. 서버 주소 뒤에 /drive/connect를 열어 다시 연결하세요.", true);
    return link;
  }

  #markExpired(link: DriveLink, message: string): void {
    link.expired = true;
    link.error = message;
    this.#store.deleteValue(ACCESS_KEY);
    this.#store.setValue(LINK_KEY, link);
  }

  async #access(link: DriveLink, force = false): Promise<string> {
    const cached = this.#store.getValue<{ token: string; expiresAt: number }>(ACCESS_KEY);
    if (!force && cached && cached.expiresAt - 60_000 > this.#now().getTime()) return cached.token;
    const client = this.#client();
    if (!client) throw new DriveFailure("GOOGLE_CLIENT_ID·GOOGLE_CLIENT_SECRET 비밀값이 없습니다.");
    const res = await this.#fetch(TOKEN_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: client.clientId, client_secret: client.clientSecret, refresh_token: link.refreshToken, grant_type: "refresh_token" }).toString(),
      signal: AbortSignal.timeout(API_TIMEOUT_MS),
    });
    const json = await res.json().catch(() => ({})) as { access_token?: string; expires_in?: number; error?: string };
    if (json.error === "invalid_grant" || json.error === "unauthorized_client") {
      const msg = "구글 드라이브 연결이 만료됐거나 취소됐습니다. 서버 주소 뒤에 /drive/connect를 열어 다시 연결하세요.";
      this.#markExpired(link, msg);
      throw new DriveFailure(msg, true);
    }
    if (!res.ok || !json.access_token) throw new DriveFailure("구글 로그인 갱신에 실패했습니다. 다음 확인 때 다시 시도합니다.");
    this.#store.setValue(ACCESS_KEY, { token: json.access_token, expiresAt: this.#now().getTime() + (json.expires_in ?? 3600) * 1000 });
    return json.access_token;
  }

  async #call(link: DriveLink, url: string, init: RequestInit = {}, retried = false, timeoutMs = API_TIMEOUT_MS): Promise<Response> {
    const token = await this.#access(link, retried);
    const res = await this.#fetch(url, {
      ...init,
      headers: { ...(init.headers as Record<string, string> | undefined), Authorization: `Bearer ${token}` },
      signal: init.signal ?? AbortSignal.timeout(timeoutMs),
    });
    if (res.status === 401 && !retried) {
      await res.body?.cancel();
      return this.#call(link, url, init, true, timeoutMs);
    }
    if (res.ok) return res;
    const body = await res.json().catch(() => ({})) as { error?: { errors?: { reason?: string }[] } };
    const reason = body.error?.errors?.[0]?.reason ?? "";
    if (res.status === 404) throw new DriveFailure("드라이브에서 파일을 찾지 못했습니다.", false, 404);
    if (res.status === 403 && (reason === "insufficientPermissions" || reason === "accessNotConfigured" || reason === "SERVICE_DISABLED")) {
      const expired = reason === "insufficientPermissions";
      const msg = expired
        ? "드라이브 권한이 없습니다. /drive/connect에서 다시 연결하며 드라이브 항목을 체크하세요."
        : "구글 클라우드 프로젝트에서 Google Drive API를 켜야 합니다.";
      if (expired) this.#markExpired(link, msg);
      throw new DriveFailure(msg, expired, 403);
    }
    if (reason === "storageQuotaExceeded") throw new DriveFailure("구글 드라이브 저장공간이 가득 찼습니다.", false, res.status);
    throw new DriveFailure(`구글 드라이브가 요청을 거절했습니다(${res.status}). 다음 확인 때 다시 시도합니다.`, false, res.status);
  }

  /** The folder's id: the one remembered if it is still there, else found by name, else made. */
  async #folder(link: DriveLink, known: string | undefined, name: string, parent: string): Promise<string> {
    if (known) {
      const res = await this.#call(link, `${API}/files/${encodeURIComponent(known)}?fields=id,trashed,parents`).catch((e: unknown) => {
        if (e instanceof DriveFailure && e.status === 404) return undefined;
        throw e;
      });
      const f = res ? await res.json() as { trashed?: boolean; parents?: string[] } : undefined;
      if (f && !f.trashed && (parent === "root" || f.parents?.includes(parent))) return known;
      // Gone, trashed or moved away: the files in it are found again below, by name.
      link.files = name === SERVER_FOLDER ? {} : link.files;
    }
    const q = `name = ${quote(name)} and ${quote(parent)} in parents and mimeType = ${quote(FOLDER)} and trashed = false`;
    const found = await (await this.#call(link, `${API}/files?${new URLSearchParams({ q, fields: "files(id)", pageSize: "1", spaces: "drive", orderBy: "createdTime" })}`)).json() as { files?: { id: string }[] };
    if (found.files?.[0]) return found.files[0].id;
    const made = await (await this.#call(link, `${API}/files?fields=id`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER, parents: [parent] }),
    })).json() as { id: string };
    return made.id;
  }

  /** One multipart request: update the file in 서버/, or make it when there is none. */
  async #write(link: DriveLink, id: string | undefined, parent: string, file: DriveFile): Promise<string> {
    const boundary = `yolo${crypto.randomUUID().replace(/-/g, "")}`;
    const body = (metadata: object) => [
      `--${boundary}`,
      "Content-Type: application/json; charset=UTF-8",
      "",
      JSON.stringify(metadata),
      `--${boundary}`,
      `Content-Type: ${file.mimeType}; charset=UTF-8`,
      "",
      file.text,
      `--${boundary}--`,
      "",
    ].join("\r\n");
    const headers = { "Content-Type": `multipart/related; boundary=${boundary}` };
    if (id) {
      try {
        const res = await this.#call(link, `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=multipart&fields=id,trashed`, { method: "PATCH", headers, body: body({ name: file.name, trashed: false }) });
        return (await res.json() as { id: string }).id;
      } catch (error) {
        if (!(error instanceof DriveFailure && error.status === 404)) throw error;
      }
    }
    const res = await this.#call(link, `${UPLOAD}/files?uploadType=multipart&fields=id`, {
      method: "POST",
      headers,
      body: body({ name: file.name, parents: [parent], mimeType: file.mimeType, appProperties: SERVER_PROPERTY }),
    });
    return (await res.json() as { id: string }).id;
  }
}
