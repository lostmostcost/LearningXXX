import { createReadStream, createWriteStream } from "node:fs";
import { stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { FetchLike } from "./google-auth.ts";

/** What sync needs of a Drive file. */
export interface RemoteFile {
  id: string;
  name: string;
  mimeType: string;
  parents: string[];
  trashed: boolean;
  md5?: string | undefined;
  modifiedTime: string;
  size?: number | undefined;
  appProperties: Record<string, string>;
}
export interface RemoteChange { fileId: string; removed: boolean; file?: RemoteFile | undefined }

export type Content = { kind: "bytes"; data: Uint8Array; mimeType: string } | { kind: "file"; path: string; mimeType: string };

export const FOLDER = "application/vnd.google-apps.folder";
export const GOOGLE_DOC = "application/vnd.google-apps.document";

export class DriveError extends Error {
  readonly kind: "auth" | "quota" | "retry" | "missing" | "other";
  readonly status: number | undefined;
  constructor(message: string, kind: DriveError["kind"], status?: number) { super(message); this.kind = kind; this.status = status; }
}

/** The subset of the Drive v3 API sync uses; an in-memory fake implements the same interface in tests. */
export interface DriveClient {
  about(): Promise<{ email: string; usage?: number | undefined; limit?: number | undefined }>;
  findFolder(name: string, parentId: string): Promise<RemoteFile | undefined>;
  createFolder(name: string, parentId: string): Promise<RemoteFile>;
  create(name: string, parentId: string, content: Content, appProperties: Record<string, string>): Promise<RemoteFile>;
  update(id: string, change: { name?: string; addParent?: string; removeParent?: string; content?: Content; appProperties?: Record<string, string>; trashed?: boolean }): Promise<RemoteFile>;
  get(id: string): Promise<RemoteFile | undefined>;
  startPageToken(): Promise<string>;
  changes(pageToken: string): Promise<{ changes: RemoteChange[]; next?: string | undefined; newStartPageToken?: string | undefined }>;
  tagged(tag: string, pageToken?: string): Promise<{ files: RemoteFile[]; next?: string | undefined }>;
  /** Files and folders directly in a folder (not trashed). */
  children(parentId: string): Promise<RemoteFile[]>;
  download(id: string, dest: string, exportAs?: string): Promise<void>;
}

const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FIELDS = "id,name,mimeType,parents,trashed,md5Checksum,modifiedTime,size,appProperties";
const q = (s: string) => `'${s.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`;

interface RawFile { id: string; name: string; mimeType: string; parents?: string[]; trashed?: boolean; md5Checksum?: string; modifiedTime?: string; size?: string; appProperties?: Record<string, string> }
const parse = (f: RawFile): RemoteFile => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents ?? [], trashed: !!f.trashed, md5: f.md5Checksum, modifiedTime: f.modifiedTime ?? new Date(0).toISOString(), size: f.size ? Number(f.size) : undefined, appProperties: f.appProperties ?? {} });

/** Drive v3 over fetch; `token(true)` must return a refreshed token after a 401. */
export class GoogleDrive implements DriveClient {
  readonly token: (force?: boolean) => Promise<string>;
  readonly fetchFn: FetchLike;
  constructor(token: (force?: boolean) => Promise<string>, fetchFn: FetchLike = fetch) { this.token = token; this.fetchFn = fetchFn; }

  async #call(url: string, init: RequestInit = {}, retried = false): Promise<Response> {
    const token = await this.token(retried);
    let res: Response;
    try { res = await this.fetchFn(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } }); }
    catch { throw new DriveError("구글 드라이브에 연결하지 못했습니다. 인터넷 연결을 확인하세요.", "retry"); }
    if (res.status === 401 && !retried && !(init.body instanceof ReadableStream)) return this.#call(url, init, true);
    if (res.ok) return res;
    const body = await res.json().catch(() => ({})) as { error?: { errors?: { reason?: string }[] } };
    const reason = body.error?.errors?.[0]?.reason ?? "";
    if (res.status === 401) throw new DriveError("구글 연결이 만료됐습니다. 설정에서 다시 연결해 주세요.", "auth", 401);
    if (reason === "storageQuotaExceeded") throw new DriveError("구글 드라이브 저장공간이 가득 찼습니다. 공간을 비우거나 녹음·영상 원본 올리기를 끄세요.", "quota", res.status);
    if (res.status === 404) throw new DriveError("드라이브에서 파일을 찾지 못했습니다.", "missing", 404);
    if (res.status === 429 || res.status >= 500 || reason === "rateLimitExceeded" || reason === "userRateLimitExceeded") throw new DriveError("구글 드라이브가 잠시 요청을 받지 않습니다. 몇 분 뒤 다시 시도합니다.", "retry", res.status);
    throw new DriveError(`구글 드라이브 요청이 거절됐습니다(${res.status}).`, "other", res.status);
  }
  async #json<T>(url: string, init?: RequestInit): Promise<T> { return await (await this.#call(url, init)).json() as T; }

  async about() {
    const r = await this.#json<{ user?: { emailAddress?: string }; storageQuota?: { usage?: string; limit?: string } }>(`${API}/about?fields=user(emailAddress),storageQuota(usage,limit)`);
    return { email: r.user?.emailAddress ?? "", usage: r.storageQuota?.usage ? Number(r.storageQuota.usage) : undefined, limit: r.storageQuota?.limit ? Number(r.storageQuota.limit) : undefined };
  }
  async findFolder(name: string, parentId: string) {
    const query = `name = ${q(name)} and ${q(parentId)} in parents and mimeType = ${q(FOLDER)} and trashed = false`;
    const r = await this.#json<{ files: RawFile[] }>(`${API}/files?${new URLSearchParams({ q: query, fields: `files(${FIELDS})`, pageSize: "10", spaces: "drive" })}`);
    return r.files[0] ? parse(r.files[0]) : undefined;
  }
  async createFolder(name: string, parentId: string) {
    return parse(await this.#json<RawFile>(`${API}/files?fields=${FIELDS}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ name, mimeType: FOLDER, parents: [parentId] }) }));
  }
  async #upload(url: string, method: "POST" | "PATCH", metadata: object, content: Content): Promise<RemoteFile> {
    const size = content.kind === "bytes" ? content.data.byteLength : (await stat(content.path)).size;
    const start = await this.#call(url, { method, headers: { "content-type": "application/json; charset=UTF-8", "x-upload-content-type": content.mimeType, "x-upload-content-length": String(size) }, body: JSON.stringify(metadata) });
    const location = start.headers.get("location");
    if (!location?.startsWith("https://")) throw new DriveError("구글 드라이브가 올리기를 시작하지 않았습니다.", "retry");
    const body = content.kind === "bytes" ? content.data : Readable.toWeb(createReadStream(content.path)) as ReadableStream<Uint8Array>;
    let res: Response;
    try { res = await this.fetchFn(location, { method: "PUT", headers: { "content-type": content.mimeType, "content-length": String(size) }, body, ...(content.kind === "file" ? { duplex: "half" } : {}) } as RequestInit); }
    catch { throw new DriveError("파일을 올리는 중 연결이 끊겼습니다. 다음 동기화 때 다시 올립니다.", "retry"); }
    if (!res.ok) {
      const reason = ((await res.json().catch(() => ({}))) as { error?: { errors?: { reason?: string }[] } }).error?.errors?.[0]?.reason;
      if (reason === "storageQuotaExceeded") throw new DriveError("구글 드라이브 저장공간이 가득 찼습니다. 공간을 비우거나 녹음·영상 원본 올리기를 끄세요.", "quota", res.status);
      throw new DriveError("파일을 올리지 못했습니다. 다음 동기화 때 다시 올립니다.", res.status >= 500 || res.status === 429 ? "retry" : "other", res.status);
    }
    return parse(await res.json() as RawFile);
  }
  create(name: string, parentId: string, content: Content, appProperties: Record<string, string>) {
    return this.#upload(`${UPLOAD}/files?uploadType=resumable&fields=${FIELDS}`, "POST", { name, parents: [parentId], appProperties, mimeType: content.mimeType }, content);
  }
  async update(id: string, change: { name?: string; addParent?: string; removeParent?: string; content?: Content; appProperties?: Record<string, string>; trashed?: boolean }) {
    const params = new URLSearchParams({ fields: FIELDS });
    if (change.addParent) params.set("addParents", change.addParent);
    if (change.removeParent) params.set("removeParents", change.removeParent);
    const metadata = { ...(change.name !== undefined ? { name: change.name } : {}), ...(change.appProperties ? { appProperties: change.appProperties } : {}), ...(change.trashed !== undefined ? { trashed: change.trashed } : {}) };
    if (change.content) { params.set("uploadType", "resumable"); return this.#upload(`${UPLOAD}/files/${encodeURIComponent(id)}?${params}`, "PATCH", metadata, change.content); }
    return parse(await this.#json<RawFile>(`${API}/files/${encodeURIComponent(id)}?${params}`, { method: "PATCH", headers: { "content-type": "application/json" }, body: JSON.stringify(metadata) }));
  }
  async get(id: string) {
    try { return parse(await this.#json<RawFile>(`${API}/files/${encodeURIComponent(id)}?fields=${FIELDS}`)); }
    catch (e) { if (e instanceof DriveError && e.kind === "missing") return undefined; throw e; }
  }
  async startPageToken() { return (await this.#json<{ startPageToken: string }>(`${API}/changes/startPageToken`)).startPageToken; }
  async changes(pageToken: string) {
    const r = await this.#json<{ changes?: { fileId: string; removed?: boolean; file?: RawFile }[]; nextPageToken?: string; newStartPageToken?: string }>(`${API}/changes?${new URLSearchParams({ pageToken, pageSize: "500", spaces: "drive", includeRemoved: "true", fields: `nextPageToken,newStartPageToken,changes(fileId,removed,file(${FIELDS}))` })}`);
    return { changes: (r.changes ?? []).map((c) => ({ fileId: c.fileId, removed: !!c.removed, file: c.file ? parse(c.file) : undefined })), next: r.nextPageToken, newStartPageToken: r.newStartPageToken };
  }
  async tagged(tag: string, pageToken?: string) {
    const params = new URLSearchParams({ q: `appProperties has { key='ya' and value=${q(tag)} } and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: "1000", spaces: "drive" });
    if (pageToken) params.set("pageToken", pageToken);
    const r = await this.#json<{ files: RawFile[]; nextPageToken?: string }>(`${API}/files?${params}`);
    return { files: r.files.map(parse), next: r.nextPageToken };
  }
  async children(parentId: string) {
    const out: RemoteFile[] = [];
    let pageToken: string | undefined;
    do {
      const params = new URLSearchParams({ q: `${q(parentId)} in parents and trashed = false`, fields: `nextPageToken,files(${FIELDS})`, pageSize: "1000", spaces: "drive" });
      if (pageToken) params.set("pageToken", pageToken);
      const r = await this.#json<{ files: RawFile[]; nextPageToken?: string }>(`${API}/files?${params}`);
      out.push(...r.files.map(parse));
      pageToken = r.nextPageToken;
    } while (pageToken);
    return out;
  }
  async download(id: string, dest: string, exportAs?: string) {
    const url = exportAs ? `${API}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(exportAs)}` : `${API}/files/${encodeURIComponent(id)}?alt=media`;
    const res = await this.#call(url);
    if (!res.body) throw new DriveError("파일을 내려받지 못했습니다.", "retry");
    await pipeline(Readable.fromWeb(res.body as import("node:stream/web").ReadableStream<Uint8Array>), createWriteStream(dest, { mode: 0o600 }));
  }
}
