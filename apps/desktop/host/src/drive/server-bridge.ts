import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";
import { z } from "zod";
import { AUDIO_IMPORT_TYPES, type CourseMeeting } from "@learningxxx/contracts";
import { dateInName, MAX_AUDIO_BYTES } from "../audio-import.ts";
import { FOLDER, type DriveClient, type RemoteFile } from "./drive-api.ts";

/**
 * The Mac side of the owner's LMS server (services/lms-mcp, an owner-only
 * experiment). The server writes into the student's Drive and the app reads
 * it there on each Drive sync; the two never talk directly:
 *
 * - `YOLO UNIV/서버/변화 기록.jsonl`: new lines become Mac notifications.
 * - `YOLO UNIV/서버/서버 상태.json`: shown in settings (last check, login state).
 * - `YOLO UNIV/서버/자동 제출 규칙.json`: the server's submission rules, shown in
 *   settings; the student's pause, resume and remove requests go back in
 *   `서버/앱 신호.json`, which the server applies at its next check.
 * - `YOLO UNIV/받은 녹음/`: audio put there (by Claude Duet or the student) is
 *   downloaded to this Mac and offered in the course's "가져오기" with the
 *   course its time suggests; once imported it moves to `받은 녹음/가져옴/`.
 *
 * With no server folders in Drive nothing happens, so students without the
 * server see no difference.
 */

export const SERVER_FOLDER = "서버";
export const INBOX_FOLDER = "받은 녹음";
export const IMPORTED_FOLDER = "가져옴";
const CHANGE_LOG = "변화 기록.jsonl";
const SERVER_STATE = "서버 상태.json";
const RULES_FILE = "자동 제출 규칙.json";
const SIGNAL_FILE = "앱 신호.json";
const MAX_REQUESTS = 20;
/** More than this many new changes at once become one summary notification. */
const MAX_SINGLE_ALERTS = 4;
const MAX_LOG_BYTES = 20 * 1024 ** 2;

const Change = z.object({ seq: z.number().int(), at: z.string(), courseId: z.string(), course: z.string(), kind: z.string(), title: z.string(), detail: z.string() });
export type ServerChange = z.infer<typeof Change>;

const ServerState = z.object({
  lastRun: z.object({ at: z.string(), outcome: z.string(), message: z.string() }).partial().optional(),
  lastGoodRun: z.string().optional(),
  loginBlocked: z.boolean().optional(),
});

const RuleItem = z.object({ id: z.string().max(64), course: z.string().max(200), titleContains: z.string().max(100).optional(), kind: z.enum(["any", "text", "file"]).catch("any"), hoursBefore: z.number().int() });

const RulesFile = z.object({
  paused: z.boolean().default(false),
  dailyLimit: z.number().int().nonnegative().default(1),
  usedToday: z.number().int().nonnegative().default(0),
  rules: z.array(RuleItem).max(50).default([]),
  upcoming: z.array(z.object({ course: z.string().max(200), assignment: z.string().max(300), dueAt: z.string(), sendFrom: z.string(), draft: z.string().nullable() })).max(100).default([]),
  appliedRequests: z.array(z.string()).default([]),
});

const Request = z.object({ id: z.string(), at: z.string(), action: z.enum(["pause", "resume", "remove"]), ruleId: z.string().optional() });

const InboxEntry = z.object({
  driveId: z.string(),
  name: z.string(),
  path: z.string(),
  bytes: z.number().int().nonnegative(),
  /** When it was recorded: from its name, else when it reached Drive. */
  startedAt: z.string(),
  /** Whether startedAt came from the name (a recording time) or only the upload. */
  timeFromName: z.boolean(),
  courseId: z.string().optional(),
  receivedAt: z.string(),
});
export type InboxEntry = z.infer<typeof InboxEntry>;

const State = z.object({
  lastSeq: z.number().int().optional(),
  logMd5: z.string().optional(),
  stateMd5: z.string().optional(),
  server: z.object({ checkedAt: z.string().optional(), lastGoodRun: z.string().optional(), outcome: z.string().optional(), message: z.string().optional(), loginBlocked: z.boolean() }).optional(),
  rulesMd5: z.string().optional(),
  rules: z.object({
    paused: z.boolean(), dailyLimit: z.number().int(), usedToday: z.number().int(),
    items: z.array(RuleItem),
    upcoming: z.array(z.object({ course: z.string(), assignment: z.string(), dueAt: z.string(), sendFrom: z.string(), hasDraft: z.boolean() })),
    applied: z.array(z.string()),
  }).optional(),
  /** This app's requests about the rules (newest last); `signalDirty` until written to Drive. */
  requests: z.array(Request).default([]),
  signalDirty: z.boolean().default(false),
  inbox: z.array(InboxEntry).default([]),
  /** Imported here; moved to 받은 녹음/가져옴/ on the next sync. */
  toMove: z.array(z.string()).default([]),
  /** Drive files already handled (imported, or not audio), never offered again. */
  handled: z.array(z.string()).default([]),
});
type State = z.infer<typeof State>;

export interface ServerAlert { title: string; body: string; courseId?: string; section?: "tasks" | "notice" | "media" }

export interface ServerRules {
  paused: boolean;
  dailyLimit: number;
  usedToday: number;
  items: { id: string; course: string; titleContains?: string | undefined; kind: "any" | "text" | "file"; hoursBefore: number }[];
  upcoming: { course: string; assignment: string; dueAt: string; sendFrom: string; hasDraft: boolean }[];
  pending: number;
}

export interface ServerStatus {
  checkedAt?: string | undefined;
  lastGoodRun?: string | undefined;
  outcome?: string | undefined;
  message?: string | undefined;
  loginBlocked: boolean;
  rules?: ServerRules | undefined;
}

export interface ServerBridgeOptions {
  /** `<drive-sync>/server-<account>`: this Mac only. */
  root: string;
  courses: () => Promise<{ courseId: string; title: string; meetings: readonly CourseMeeting[] }[]>;
  notify: (alert: ServerAlert) => void;
  now?: () => Date;
}

const DAYS = ["일", "월", "화", "수", "목", "금", "토"] as const;
const minutes = (hhmm: string) => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));
const HAS_TIME = /(20\d{2})[-_.]?(\d{2})[-_.]?(\d{2})[ _T-]?(\d{2})[:.\-h]?(\d{2})/;
const isAudio = (name: string) => (AUDIO_IMPORT_TYPES as readonly string[]).includes(extname(name).slice(1).toLowerCase());

/**
 * The course whose class the recording is from. A time from the file's name
 * must fall in a class (from 20 minutes before it starts to 10 after it
 * ends); a time that is only the upload must come up to 6 hours after a class
 * that day ended (the latest such class). One course or none.
 */
export function guessCourse(courses: readonly { courseId: string; meetings: readonly CourseMeeting[] }[], at: Date, fromName: boolean): string | undefined {
  const seoul = new Date(at.getTime() + 9 * 3600_000);
  const day = DAYS[seoul.getUTCDay()]!;
  const t = seoul.getUTCHours() * 60 + seoul.getUTCMinutes();
  const hits: { courseId: string; end: number }[] = [];
  for (const c of courses) {
    for (const m of c.meetings) {
      if (m.day !== day) continue;
      const start = minutes(m.start), end = minutes(m.end);
      const inClass = t >= start - 20 && t <= end + 10;
      if (fromName ? inClass : inClass || (t >= end && t <= end + 360)) hits.push({ courseId: c.courseId, end });
    }
  }
  if (!hits.length) return undefined;
  const latest = Math.max(...hits.map((h) => h.end));
  const ids = new Set(hits.filter((h) => h.end === latest).map((h) => h.courseId));
  return ids.size === 1 ? [...ids][0] : undefined;
}

/** "논리회로: 새 공지 '기말고사 안내'" style lines for the notification body. */
function changeLine(c: ServerChange): string {
  return `${c.course}: ${c.detail || c.title}`.slice(0, 200);
}

export class ServerBridge {
  readonly #o: ServerBridgeOptions;
  #state: State;

  constructor(options: ServerBridgeOptions) {
    this.#o = options;
    mkdirSync(join(options.root, "inbox"), { recursive: true, mode: 0o700 });
    let raw: unknown = {};
    try { raw = JSON.parse(readFileSync(this.#file, "utf8")); } catch { /* first run */ }
    const parsed = State.safeParse(raw);
    this.#state = parsed.success ? parsed.data : State.parse({});
    // A copy removed from this Mac (or never finished) is downloaded again.
    this.#state.inbox = this.#state.inbox.filter((e) => { try { return statSync(e.path).size === e.bytes; } catch { return false; } });
  }

  get #file() { return join(this.#o.root, "state.json"); }
  #now() { return (this.#o.now ?? (() => new Date()))(); }
  #save() {
    const temp = `${this.#file}.${randomUUID()}.tmp`;
    writeFileSync(temp, JSON.stringify(this.#state), { mode: 0o600 });
    renameSync(temp, this.#file);
  }

  status(): ServerStatus | undefined {
    const { server, rules } = this.#state;
    if (!server && !rules) return undefined;
    if (!rules) return server;
    const { applied, ...shown } = rules;
    const done = new Set(applied);
    return { ...(server ?? { loginBlocked: false }), rules: { ...shown, items: shown.items.map((r) => ({ ...r })), upcoming: shown.upcoming.map((u) => ({ ...u })), pending: this.#state.requests.filter((r) => !done.has(r.id)).length } };
  }

  /** Pause, resume or drop a rule: written to 서버/앱 신호.json on the next sync. */
  request(action: "pause" | "resume" | "remove", ruleId?: string): void {
    this.#state.requests = [...this.#state.requests, { id: randomUUID(), at: this.#now().toISOString(), action, ...(ruleId ? { ruleId } : {}) }].slice(-MAX_REQUESTS);
    this.#state.signalDirty = true;
    this.#save();
  }
  inbox(): InboxEntry[] { return this.#state.inbox.map((e) => ({ ...e })); }

  /** The student imported this file: its Mac copy goes, and the Drive file moves to 가져옴/ on the next sync. */
  imported(driveId: string): void {
    const entry = this.#state.inbox.find((e) => e.driveId === driveId);
    if (!entry) return;
    rmSync(entry.path, { force: true });
    this.#state.inbox = this.#state.inbox.filter((e) => e.driveId !== driveId);
    if (!this.#state.toMove.includes(driveId)) this.#state.toMove.push(driveId);
    if (!this.#state.handled.includes(driveId)) this.#state.handled.push(driveId);
    this.#save();
  }

  /** One pass, during a Drive sync. Problems here never stop the sync. */
  async run(drive: DriveClient, rootId: string, signal?: AbortSignal): Promise<void> {
    const top = await drive.children(rootId);
    const folder = (name: string) => top.find((f) => f.mimeType === FOLDER && f.name === name);
    const server = folder(SERVER_FOLDER);
    if (server) await this.#readServer(drive, server, await drive.children(server.id));
    signal?.throwIfAborted();
    const inbox = folder(INBOX_FOLDER);
    if (inbox) await this.#readInbox(drive, inbox, signal);
  }

  async #download(drive: DriveClient, file: RemoteFile): Promise<string> {
    const temp = join(this.#o.root, `${randomUUID()}.tmp`);
    try { await drive.download(file.id, temp); return readFileSync(temp, "utf8"); }
    finally { rmSync(temp, { force: true }); }
  }

  async #readServer(drive: DriveClient, folder: RemoteFile, files: RemoteFile[]): Promise<void> {
    if (this.#state.signalDirty) {
      const content = { kind: "bytes" as const, data: new TextEncoder().encode(`${JSON.stringify({ format: 1, requests: this.#state.requests }, null, 1)}\n`), mimeType: "application/json" };
      const existing = files.find((f) => f.name === SIGNAL_FILE);
      if (existing) await drive.update(existing.id, { content });
      else await drive.create(SIGNAL_FILE, folder.id, content, { yolo_app_signal: "1" });
      this.#state.signalDirty = false;
      this.#save();
    }
    const rulesFile = files.find((f) => f.name === RULES_FILE);
    if (!rulesFile && this.#state.rules) { delete this.#state.rules; delete this.#state.rulesMd5; this.#save(); }
    if (rulesFile && rulesFile.md5 !== this.#state.rulesMd5 && (rulesFile.size ?? 0) < 1024 ** 2) {
      let raw: unknown = {};
      try { raw = JSON.parse(await this.#download(drive, rulesFile)); } catch { /* unreadable: keep what was shown */ }
      const parsed = RulesFile.safeParse(raw);
      if (parsed.success) {
        const r = parsed.data;
        this.#state.rules = { paused: r.paused, dailyLimit: r.dailyLimit, usedToday: r.usedToday, items: r.rules, upcoming: r.upcoming.map(({ draft, ...u }) => ({ ...u, hasDraft: draft !== null })), applied: r.appliedRequests };
      }
      this.#state.rulesMd5 = rulesFile.md5;
      this.#save();
    }
    const stateFile = files.find((f) => f.name === SERVER_STATE);
    if (stateFile && stateFile.md5 !== this.#state.stateMd5 && (stateFile.size ?? 0) < 1024 ** 2) {
      const parsed = ServerState.safeParse(JSON.parse(await this.#download(drive, stateFile).catch(() => "{}")) as unknown);
      if (parsed.success) {
        const s = parsed.data;
        const wasBlocked = this.#state.server?.loginBlocked ?? false;
        this.#state.server = { checkedAt: s.lastRun?.at, lastGoodRun: s.lastGoodRun, outcome: s.lastRun?.outcome, message: s.lastRun?.message, loginBlocked: !!s.loginBlocked };
        if (s.loginBlocked && !wasBlocked) this.#o.notify({ title: "LMS 감시 서버가 멈췄습니다", body: "학교가 서버에 저장된 학번·비밀번호를 거절했습니다. 서버 비밀값을 고쳐 주세요." });
      }
      this.#state.stateMd5 = stateFile.md5;
      this.#save();
    }
    const log = files.find((f) => f.name === CHANGE_LOG);
    if (!log || log.md5 === this.#state.logMd5 || (log.size ?? 0) > MAX_LOG_BYTES) return;
    const changes: ServerChange[] = [];
    for (const line of (await this.#download(drive, log)).split("\n")) {
      if (!line.trim()) continue;
      try { const c = Change.safeParse(JSON.parse(line)); if (c.success) changes.push(c.data); } catch { /* a broken line is skipped */ }
    }
    const max = changes.reduce((m, c) => Math.max(m, c.seq), 0);
    // The first time (or after the server started over) only the place is remembered: old news is not announced.
    const since = this.#state.lastSeq;
    const fresh = since === undefined || max < since ? [] : changes.filter((c) => c.seq > since).sort((a, b) => a.seq - b.seq);
    if (fresh.length > MAX_SINGLE_ALERTS) {
      const courses = [...new Set(fresh.map((c) => c.course))];
      this.#o.notify({ title: `LMS 새 소식 ${fresh.length}건`, body: `${courses.slice(0, 3).join(", ")}${courses.length > 3 ? ` 외 ${courses.length - 3}과목` : ""}. 앱에서 과목을 열어 확인하세요.` });
    } else {
      for (const c of fresh) this.#o.notify({ title: `LMS 새 소식 · ${c.course}`, body: changeLine(c), courseId: c.courseId, section: c.kind === "announcement" ? "notice" : "tasks" });
    }
    this.#state.lastSeq = max;
    this.#state.logMd5 = log.md5;
    this.#save();
  }

  async #readInbox(drive: DriveClient, inbox: RemoteFile, signal?: AbortSignal): Promise<void> {
    const files = await drive.children(inbox.id);
    // Imported ones go to 가져옴/ so the inbox shows what is left.
    if (this.#state.toMove.length) {
      let done = files.find((f) => f.mimeType === FOLDER && f.name === IMPORTED_FOLDER);
      for (const id of [...this.#state.toMove]) {
        if (files.some((f) => f.id === id)) {
          done ??= await drive.createFolder(IMPORTED_FOLDER, inbox.id);
          await drive.update(id, { addParent: done.id, removeParent: inbox.id }).catch(() => undefined);
        }
        this.#state.toMove = this.#state.toMove.filter((x) => x !== id);
        this.#save();
      }
    }
    const present = new Set(files.map((f) => f.id));
    // Removed from Drive before it was imported: gone here too.
    for (const e of this.#state.inbox.filter((x) => !present.has(x.driveId))) rmSync(e.path, { force: true });
    this.#state.inbox = this.#state.inbox.filter((x) => present.has(x.driveId));
    this.#state.handled = this.#state.handled.filter((id) => present.has(id) || this.#state.toMove.includes(id));
    this.#save();
    const known = new Set([...this.#state.inbox.map((e) => e.driveId), ...this.#state.handled]);
    const fresh = files.filter((f) => f.mimeType !== FOLDER && !known.has(f.id) && !f.trashed);
    if (!fresh.length) return;
    const courses = await this.#o.courses().catch(() => []);
    const arrived: InboxEntry[] = [];
    for (const f of fresh) {
      signal?.throwIfAborted();
      if (!isAudio(f.name) || (f.size ?? 0) === 0 || (f.size ?? 0) > MAX_AUDIO_BYTES) {
        // Not a recording the app can take: left in Drive, and not looked at again.
        this.#state.handled.push(f.id);
        this.#save();
        continue;
      }
      const ext = extname(f.name).toLowerCase();
      const path = join(this.#o.root, "inbox", `${randomUUID()}${ext}`);
      try { await drive.download(f.id, path); }
      catch { rmSync(path, { force: true }); continue; } // tried again on the next sync
      const named = HAS_TIME.test(f.name) ? dateInName(f.name) : undefined;
      const startedAt = named ?? f.modifiedTime;
      const courseId = guessCourse(courses, new Date(startedAt), !!named);
      const entry: InboxEntry = { driveId: f.id, name: f.name.slice(0, 200), path, bytes: statSync(path).size, startedAt, timeFromName: !!named, ...(courseId ? { courseId } : {}), receivedAt: this.#now().toISOString() };
      this.#state.inbox.push(entry);
      this.#save();
      arrived.push(entry);
    }
    if (!arrived.length) return;
    const title = (id: string | undefined) => courses.find((c) => c.courseId === id)?.title;
    const guessed = new Set(arrived.map((e) => e.courseId));
    const one = guessed.size === 1 ? title([...guessed][0]) : undefined;
    this.#o.notify({
      title: `드라이브로 받은 녹음 ${arrived.length}개`,
      body: one
        ? `${one} 수업 녹음 같습니다. ${one} → 녹음 → '다른 앱으로 녹음한 파일 가져오기'에서 확인하고 가져오면 전사합니다.`
        : "과목을 열고 녹음 → '다른 앱으로 녹음한 파일 가져오기'에서 과목을 확인해 가져오면 전사합니다.",
      ...(one ? { courseId: [...guessed][0]! } : {}),
      section: "media",
    });
  }
}
