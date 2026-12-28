import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import type { DriveSyncStatus } from "@learningxxx/contracts";
import type { SecretCipher } from "../credential-store.ts";
import { AppRecords } from "./app-records.ts";
import { DriveError, GoogleDrive, type DriveClient } from "./drive-api.ts";
import { DriveAuthError, authorize, refreshAccess, revoke, type FetchLike, type OAuthClient } from "./google-auth.ts";
import { ServerBridge, type InboxEntry, type ServerBridgeOptions } from "./server-bridge.ts";
import { writeSummary, type SummaryFile } from "./summary-files.ts";
import { SyncEngine, emptyState, fpHash, type Inbound, type LocalView, type SyncState } from "./sync-engine.ts";

/**
 * WBS-free "Google Drive sync" service: the student's own Google sign-in, the
 * schedule (on start, every few minutes while the app runs, after each LMS
 * collection, and on request), and what the settings screen shows. One sync
 * at a time; a request during a sync runs once more after it.
 */

const Settings = z.object({
  paused: z.boolean().catch(false).default(false),
  /** Opt-in: recordings and downloaded online lectures are large and include the professor's voice. */
  uploadRecordings: z.boolean().catch(false).default(false),
  uploadVideos: z.boolean().catch(false).default(false),
  notices: z.array(z.object({ at: z.string(), text: z.string() })).catch([]).default([]),
});
type Settings = z.infer<typeof Settings>;
const Secret = z.object({ refreshToken: z.string().min(1), email: z.string(), needsReconnect: z.boolean().default(false), access: z.enum(["full", "file"]).default("full") });
type Secret = z.infer<typeof Secret>;

export interface DriveSyncOptions {
  /** `<userData>/data/drive-sync`. */
  root: string;
  cipher: SecretCipher;
  client: () => OAuthClient | undefined;
  accountKey: () => string | undefined;
  /** The app's files as Drive should show them. */
  project: (input: { terms: Record<string, string>; recordings: boolean; videos: boolean }) => Promise<LocalView & { terms: Record<string, string>; summary?: readonly SummaryFile[] }>;
  inbound: Inbound;
  /** `<userData>/data`: the app's own records there are kept in Drive too and come back from it (app-records.ts). */
  dataRoot?: string;
  openExternal: (url: string) => Promise<void>;
  fetch?: FetchLike;
  drive?: (token: (force?: boolean) => Promise<string>) => DriveClient;
  now?: () => Date;
  onStatus?: (status: DriveSyncStatus) => void;
  intervalMs?: number;
  /** The owner's LMS server in Drive (server-bridge.ts): its courses' class times and how to alert. */
  server?: Pick<ServerBridgeOptions, "courses" | "notify">;
}

const MAX_NOTICES = 30;
const writeAtomic = (file: string, data: string | Buffer) => {
  const temp = `${file}.${randomUUID()}.tmp`;
  writeFileSync(temp, data, { mode: 0o600 });
  renameSync(temp, file);
};

export class DriveSync {
  readonly #o: DriveSyncOptions;
  #settings: Settings;
  #phase: DriveSyncStatus["phase"] = "idle";
  #progress: DriveSyncStatus["progress"];
  #lastError: string | undefined;
  #storage: DriveSyncStatus["storage"];
  #access: { token: string; expiresAt: number } | undefined;
  #connecting: AbortController | undefined;
  #running: Promise<void> | undefined;
  #again = false;
  #abort: AbortController | undefined;
  #timer: NodeJS.Timeout | undefined;
  #state: { account: string; value: SyncState } | undefined;
  #bridge: { account: string; value: ServerBridge } | undefined;

  constructor(options: DriveSyncOptions) {
    this.#o = options;
    mkdirSync(options.root, { recursive: true, mode: 0o700 });
    let raw: unknown = {};
    try { raw = JSON.parse(readFileSync(this.#settingsFile, "utf8")); } catch { /* first run */ }
    this.#settings = Settings.parse(raw);
  }

  get #settingsFile() { return join(this.#o.root, "settings.json"); }
  get #secretFile() { return join(this.#o.root, "google.bin"); }
  #stateFile(account: string) { return join(this.#o.root, `state-${createHash("sha256").update(account).digest("hex").slice(0, 24)}.json`); }
  /** One per school account, like the sync state. */
  #server(account: string): ServerBridge | undefined {
    if (!this.#o.server) return undefined;
    if (this.#bridge?.account !== account) {
      const root = join(this.#o.root, `server-${createHash("sha256").update(account).digest("hex").slice(0, 24)}`);
      this.#bridge = { account, value: new ServerBridge({ root, ...this.#o.server, now: () => this.#now() }) };
    }
    return this.#bridge.value;
  }

  /** Recordings that came through Drive's 받은 녹음 folder and wait on this Mac. */
  inbox(): InboxEntry[] {
    const account = this.#o.accountKey();
    return account ? this.#server(account)?.inbox() ?? [] : [];
  }

  /** One of them was imported: it leaves the waiting list, and its Drive file moves to 가져옴/. */
  inboxImported(driveId: string): void {
    const account = this.#o.accountKey();
    if (!account) return;
    this.#server(account)?.imported(driveId);
    this.#emit();
    void this.trigger();
  }
  #now() { return (this.#o.now ?? (() => new Date()))(); }

  #saveSettings() { writeAtomic(this.#settingsFile, JSON.stringify(this.#settings)); }
  #cached: { value: Secret | undefined } | undefined;
  #secret(): Secret | undefined {
    if (this.#cached) return this.#cached.value;
    let value: Secret | undefined;
    if (this.#o.cipher.available()) try { value = Secret.parse(JSON.parse(this.#o.cipher.decrypt(readFileSync(this.#secretFile)))); } catch { /* none, or another Mac user's */ }
    this.#cached = { value };
    return value;
  }
  #saveSecret(secret: Secret) { writeAtomic(this.#secretFile, this.#o.cipher.encrypt(JSON.stringify(secret))); this.#cached = { value: secret }; }
  #dropSecret() { rmSync(this.#secretFile, { force: true }); this.#cached = { value: undefined }; }

  #loadState(account: string, email: string): SyncState {
    if (this.#state?.account === account && this.#state.value.email === email) return this.#state.value;
    let value: SyncState | undefined;
    try { value = JSON.parse(readFileSync(this.#stateFile(account), "utf8")) as SyncState; } catch { /* first sync */ }
    // Another Google account starts its own folder; the old account's state is not reused.
    if (value?.version !== 1 || value.email !== email) value = emptyState(email, createHash("sha256").update(`drive|${account}`).digest("hex").slice(0, 16));
    this.#state = { account, value };
    return value;
  }

  #notice(text: string) {
    this.#settings.notices = [{ at: this.#now().toISOString(), text }, ...this.#settings.notices].slice(0, MAX_NOTICES);
    this.#saveSettings();
  }
  #emit() { this.#o.onStatus?.(this.status()); }

  status(): DriveSyncStatus {
    const secret = this.#secret(), account = this.#o.accountKey();
    const state = secret && account ? this.#loadState(account, secret.email) : undefined;
    const bridge = secret && account ? this.#server(account) : undefined;
    return {
      configured: !!this.#o.client(), available: this.#o.cipher.available(), connected: !!secret, access: secret?.access ?? this.#o.client()?.access ?? "full", ...(secret?.email ? { email: secret.email } : {}),
      needsReconnect: !!secret?.needsReconnect, phase: this.#phase, ...(this.#progress ? { progress: this.#progress } : {}),
      paused: this.#settings.paused, uploadRecordings: this.#settings.uploadRecordings, uploadVideos: this.#settings.uploadVideos,
      ...(state?.lastSyncAt ? { lastSyncAt: state.lastSyncAt } : {}), ...(this.#lastError ? { lastError: this.#lastError } : {}),
      files: state ? Object.keys(state.files).length : 0, notices: this.#settings.notices.slice(0, 10),
      removed: (state?.removed ?? []).slice(0, 50).map(({ key, title, course, at, reason }) => ({ key, title, course, at, reason })),
      ignored: state ? Object.keys(state.ignored).length : 0, ...(this.#storage ? { storage: this.#storage } : {}),
      ...(bridge?.status() ? { server: bridge.status() } : {}), ...(bridge && bridge.inbox().length ? { inbox: bridge.inbox().length } : {}),
    };
  }

  /** Opens Google's consent page in the browser and waits for the student (up to 5 minutes). */
  async connect(): Promise<DriveSyncStatus> {
    const client = this.#o.client();
    if (!client) throw appError("NOT_FOUND", "이 앱에는 아직 구글 연결 설정이 없습니다(개발자 설정 필요).");
    if (!this.#o.cipher.available()) throw appError("INTERNAL", "이 Mac에서 안전한 저장소(키체인)를 쓸 수 없어 연결할 수 없습니다.");
    if (this.#connecting) throw appError("RUN_ALREADY_ACTIVE", "브라우저에서 구글 로그인을 기다리는 중입니다.");
    const abort = new AbortController();
    this.#connecting = abort; this.#phase = "connecting"; this.#lastError = undefined; this.#emit();
    try {
      const tokens = await authorize({ client, openExternal: this.#o.openExternal, signal: abort.signal, ...(this.#o.fetch ? { fetch: this.#o.fetch } : {}) });
      // Kept only once Google says whose Drive it is; a failure here leaves the earlier sign-in as it was.
      const token = async () => tokens.accessToken;
      const about = await (this.#o.drive?.(token) ?? new GoogleDrive(token, this.#o.fetch)).about();
      if (!about.email) throw new DriveError("구글 계정 정보를 읽지 못했습니다. 다시 연결해 주세요.", "other");
      const previous = this.#secret();
      this.#saveSecret({ refreshToken: tokens.refreshToken, email: about.email, needsReconnect: false, access: client.access ?? "full" });
      this.#access = { token: tokens.accessToken, expiresAt: tokens.expiresAt };
      if (previous && previous.refreshToken !== tokens.refreshToken) await revoke(previous.refreshToken, this.#o.fetch).catch(() => undefined);
      this.#storage = about.usage !== undefined ? { usage: about.usage, ...(about.limit ? { limit: about.limit } : {}) } : undefined;
      this.#notice(`구글 드라이브(${about.email})를 연결했습니다. 내 드라이브의 'YOLO UNIV' 폴더에 올립니다.`);
    } catch (error) {
      this.#lastError = error instanceof DriveAuthError || error instanceof DriveError ? error.message : "구글 연결을 마치지 못했습니다. 다시 시도하세요.";
    } finally {
      this.#connecting = undefined; this.#phase = "idle"; this.#emit();
    }
    if (this.#secret()?.email) this.trigger();
    return this.status();
  }

  cancelConnect(): DriveSyncStatus { this.#connecting?.abort(); return this.status(); }

  /** Signs out of Google on this Mac. Files already in Drive stay there; the app's data is untouched. */
  async disconnect(): Promise<DriveSyncStatus> {
    this.#abort?.abort();
    await this.#running?.catch(() => undefined);
    const secret = this.#secret();
    this.#dropSecret();
    this.#access = undefined; this.#storage = undefined; this.#lastError = undefined;
    if (secret) await revoke(secret.refreshToken, this.#o.fetch).catch(() => undefined);
    this.#notice("구글 드라이브 연결을 끊었습니다. 드라이브에 올린 파일과 앱의 자료는 그대로입니다.");
    this.#emit();
    return this.status();
  }

  configure(change: { paused?: boolean | undefined; uploadRecordings?: boolean | undefined; uploadVideos?: boolean | undefined }): DriveSyncStatus {
    for (const key of ["paused", "uploadRecordings", "uploadVideos"] as const) if (change[key] !== undefined) this.#settings[key] = change[key]!;
    this.#saveSettings();
    if (change.paused === true) this.#abort?.abort();
    if (change.paused === false || change.uploadRecordings || change.uploadVideos) this.trigger();
    this.#emit();
    return this.status();
  }

  async restore(key: string): Promise<DriveSyncStatus> {
    const secret = this.#secret(), account = this.#o.accountKey();
    if (!secret || !account) throw appError("NOT_FOUND", "구글 드라이브가 연결돼 있지 않습니다.");
    await this.#running?.catch(() => undefined);
    const state = this.#loadState(account, secret.email);
    const engine = new SyncEngine({ drive: this.#drive(), inbound: this.#o.inbound, tmpDir: join(this.#o.root, "tmp") });
    if (!(await engine.restore(state, key))) throw appError("NOT_FOUND", "되살릴 항목을 찾지 못했습니다.");
    writeAtomic(this.#stateFile(account), JSON.stringify(state));
    this.trigger();
    return this.status();
  }

  /** The YOLO UNIV folder in Drive on the web. */
  folderUrl(): string | undefined {
    const secret = this.#secret(), account = this.#o.accountKey();
    const id = secret && account ? this.#loadState(account, secret.email).rootId : undefined;
    return id ? `https://drive.google.com/drive/folders/${encodeURIComponent(id)}` : undefined;
  }

  /** Starts the schedule: shortly after launch, then every few minutes. */
  start() {
    if (this.#timer) return;
    const first = setTimeout(() => this.trigger(), 20_000); first.unref?.();
    this.#timer = setInterval(() => this.trigger(), this.#o.intervalMs ?? 5 * 60_000); this.#timer.unref?.();
  }

  async stop() {
    if (this.#timer) clearInterval(this.#timer);
    this.#timer = undefined;
    this.#connecting?.abort(); this.#abort?.abort();
    await this.#running?.catch(() => undefined);
  }

  /** Runs a sync now (or once more after the current one). Returns when it has ended. */
  trigger(): Promise<void> {
    if (this.#running) { this.#again = true; return this.#running; }
    const work = (async () => {
      try { do { this.#again = false; await this.#sync(); } while (this.#again); }
      finally { this.#running = undefined; }
    })();
    this.#running = work;
    return work;
  }

  #drive(): DriveClient {
    const token = async (force = false) => {
      if (!force && this.#access && this.#access.expiresAt - 60_000 > Date.now()) return this.#access.token;
      const client = this.#o.client(), secret = this.#secret();
      if (!client || !secret) throw new DriveAuthError("구글 드라이브가 연결돼 있지 않습니다.", "expired");
      let fresh: { accessToken: string; expiresAt: number };
      try { fresh = await refreshAccess(client, secret.refreshToken, this.#o.fetch); }
      catch (error) { if (error instanceof DriveAuthError && error.code === "expired") this.#saveSecret({ ...secret, needsReconnect: true }); throw error; }
      this.#access = { token: fresh.accessToken, expiresAt: fresh.expiresAt };
      return fresh.accessToken;
    };
    return this.#o.drive?.(token) ?? new GoogleDrive(token, this.#o.fetch);
  }

  async #keepCopy({ courseId, weekId, name, title, text }: { courseId: string; weekId?: string | undefined; name: string; title: string; text: string }) {
    const path = join(this.#o.root, "tmp", `${randomUUID()}.md`);
    mkdirSync(join(this.#o.root, "tmp"), { recursive: true, mode: 0o700 });
    try { writeFileSync(path, text, { mode: 0o600 }); await this.#o.inbound.importExternal({ courseId, weekId, path, name, title }); }
    finally { rmSync(path, { force: true }); }
  }

  async #sync(): Promise<void> {
    const secret = this.#secret(), account = this.#o.accountKey();
    if (!secret?.email || secret.needsReconnect || this.#settings.paused || !this.#o.client() || this.#connecting) return;
    if (!account) { this.#lastError = "학교 자료를 먼저 수집하면 동기화를 시작합니다."; this.#emit(); return; }
    const abort = new AbortController();
    this.#abort = abort; this.#phase = "syncing"; this.#progress = { done: 0 }; this.#emit();
    const state = this.#loadState(account, secret.email);
    const save = async () => {
      if (this.#o.accountKey() !== account) throw new DriveError("학교 계정이 바뀌어 동기화를 멈췄습니다.", "other");
      writeAtomic(this.#stateFile(account), JSON.stringify(state));
    };
    try {
      const drive = this.#drive();
      const about = await drive.about();
      if (about.email && about.email !== secret.email) throw new DriveError("연결된 구글 계정이 바뀌었습니다. 설정에서 다시 연결해 주세요.", "auth");
      this.#storage = about.usage !== undefined ? { usage: about.usage, ...(about.limit ? { limit: about.limit } : {}) } : undefined;
      // The app's records first: what this Mac lost is back before anything is compared with Drive.
      const progress = (p: { done: number; total?: number; current?: string }) => { this.#progress = p; this.#emit(); };
      const records = this.#o.dataRoot ? new AppRecords({ dataRoot: this.#o.dataRoot, account, email: secret.email, tag: state.tag, drive, notice: (t) => this.#notice(t), progress, signal: abort.signal, keepCopy: (copy) => this.#keepCopy(copy) }) : undefined;
      if (records) {
        await records.pull();
        await records.pullOriginals(fpHash);
        if (!state.rootId) {
          const kept = await records.syncRecord();
          if (kept) { state.terms = { ...kept.terms, ...state.terms }; state.tombstones = [...new Set([...state.tombstones, ...kept.tombstones])]; }
        }
      }
      const view = await this.#o.project({ terms: state.terms, recordings: this.#settings.uploadRecordings, videos: this.#settings.uploadVideos });
      state.terms = { ...view.terms, ...state.terms };
      const engine = new SyncEngine({ drive, inbound: this.#o.inbound, tmpDir: join(this.#o.root, "tmp"), now: () => this.#now(), notice: (t) => this.#notice(t), progress: (p) => { this.#progress = p; this.#emit(); } });
      // Lists that come back only at the next start are not complete yet: nothing is taken out of Drive because of them.
      await engine.run(state, records?.pending ? { ...view, certain: new Set() } : view, save, abort.signal);
      if (state.rootId) await records?.push(state.rootId, { terms: state.terms, tombstones: state.tombstones });
      if (state.rootId && view.summary) { state.summary = await writeSummary(drive, { rootId: state.rootId, tag: state.tag, files: view.summary, state: state.summary }); await save(); }
      // The owner's LMS server: its news and the recordings sent through Drive. Never fails the sync.
      if (state.rootId) await this.#server(account)?.run(drive, state.rootId, abort.signal).catch(() => { abort.signal.throwIfAborted(); });
      this.#lastError = undefined;
    } catch (error) {
      if (abort.signal.aborted) this.#lastError = undefined;
      else if (error instanceof DriveAuthError) this.#lastError = error.message;
      else if (error instanceof DriveError) this.#lastError = error.message;
      else this.#lastError = (error as { appError?: { message?: string } }).appError?.message ?? "동기화를 마치지 못했습니다. 다음 동기화 때 이어서 합니다.";
      await save().catch(() => undefined);
    } finally {
      this.#abort = undefined; this.#phase = "idle"; this.#progress = undefined; this.#emit();
    }
  }
}

function appError(code: "NOT_FOUND" | "INTERNAL" | "RUN_ALREADY_ACTIVE", message: string): Error {
  return Object.assign(new Error(message), { appError: { code, message, retryable: false } });
}
