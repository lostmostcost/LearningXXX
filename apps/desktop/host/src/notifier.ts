import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { courseLabel, duplicateCourseNames, todos, type CollectionManifest, type CourseLearningStatus, type LearningItem } from "@learningxxx/contracts";

/**
 * macOS notifications for a student who is not looking at the app: work due
 * soon (24 hours and 3 hours before), and notices, materials and assignments
 * that a collection brought in. Each alert is sent once and remembered on
 * disk, so restarting the app never repeats it. Items the student took off
 * the dashboard list are skipped. Nothing here talks to the LMS itself.
 */

export const WINDOWS_H = [24, 3] as const;
/** More alerts than this at once become one summary. */
export const MAX_SEPARATE = 3;
const KEEP_MS = 45 * 86_400_000;

export interface Alert { title: string; body: string; courseId?: string; section?: "tasks" | "notice" | "book" | "media" }
export interface NotifierCourse { id: string; title: string; accountKey: string }

export interface NotifierOptions {
  file: string;
  enabled: () => boolean;
  courses: () => Promise<NotifierCourse[]>;
  /** The LMS status, read again when older than the service's cache. */
  status: (courseId: string) => Promise<CourseLearningStatus | undefined>;
  manifest: (courseId: string) => Promise<CollectionManifest | undefined>;
  show: (alert: Alert) => void;
  now?: () => Date;
}

interface State { sent: Record<string, number>; seen: Record<string, string[]>; skip: string[] }

/** Same key as the dashboard's hidden list (hidden-todos.ts). */
export const itemKey = (courseId: string, item: Pick<LearningItem, "moduleItemId" | "sourceRef" | "title">) => `${courseId}:${item.moduleItemId ?? item.sourceRef ?? item.title}`;

const KIND: Record<LearningItem["kind"], string> = { video: "강의", material: "자료", live: "실시간 강의", file: "파일", assignment: "과제", quiz: "퀴즈", other: "할 일" };

export function seoulTime(iso: string): string {
  const d = new Date(Date.parse(iso) + 9 * 3600_000);
  const days = ["일", "월", "화", "수", "목", "금", "토"];
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCMonth() + 1}월 ${d.getUTCDate()}일 (${days[d.getUTCDay()]}) ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`;
}

export class Notifier {
  readonly #o: NotifierOptions;
  #state: State | undefined;
  #busy: Promise<void> = Promise.resolve();

  constructor(options: NotifierOptions) { this.#o = options; }

  #now(): Date { return (this.#o.now ?? (() => new Date()))(); }

  async #load(): Promise<State> {
    if (this.#state) return this.#state;
    try {
      const raw = JSON.parse(await readFile(this.#o.file, "utf8")) as Partial<State>;
      this.#state = {
        sent: raw.sent && typeof raw.sent === "object" ? Object.fromEntries(Object.entries(raw.sent).filter(([, v]) => typeof v === "number")) : {},
        seen: raw.seen && typeof raw.seen === "object" ? Object.fromEntries(Object.entries(raw.seen).filter(([, v]) => Array.isArray(v)).map(([k, v]) => [k, (v as unknown[]).filter((x): x is string => typeof x === "string")])) : {},
        skip: Array.isArray(raw.skip) ? raw.skip.filter((x): x is string => typeof x === "string").slice(-2000) : [],
      };
    } catch {
      this.#state = { sent: {}, seen: {}, skip: [] };
    }
    return this.#state;
  }

  async #save(state: State): Promise<void> {
    const cutoff = this.#now().getTime() - KEEP_MS;
    for (const [key, at] of Object.entries(state.sent)) if (at < cutoff) delete state.sent[key];
    await mkdir(dirname(this.#o.file), { recursive: true });
    const tmp = `${this.#o.file}.tmp`;
    await writeFile(tmp, JSON.stringify(state), { mode: 0o600 });
    await rename(tmp, this.#o.file);
  }

  /** One check at a time; a failure never stops the next one. */
  #serial(work: () => Promise<void>): Promise<void> {
    const next = this.#busy.then(work, work);
    this.#busy = next.catch(() => undefined);
    return next;
  }

  #deliver(alerts: Alert[], summary: (n: number) => Alert): void {
    if (!alerts.length) return;
    if (alerts.length > MAX_SEPARATE) this.#o.show(summary(alerts.length));
    else for (const alert of alerts) this.#o.show(alert);
  }

  /** The dashboard's hidden items (kept on the student's Mac); they get no alerts. */
  setSkip(keys: readonly string[]): Promise<void> {
    return this.#serial(async () => {
      const state = await this.#load();
      state.skip = [...new Set(keys)].slice(-2000);
      await this.#save(state);
    });
  }

  /**
   * The next deadlines still to do, soonest first, for the menu bar: the same
   * list the alerts use (hidden items left out), whether alerts are on or not.
   */
  async upcoming(limit = 3): Promise<{ title: string; course: string; courseId: string; until: string }[]> {
    const state = await this.#load();
    const now = this.#now(), skip = new Set(state.skip);
    const out: { title: string; course: string; courseId: string; until: string }[] = [];
    const courses = await this.#o.courses();
    const duplicates = duplicateCourseNames(courses);
    for (const course of courses) {
      const status = await this.#o.status(course.id).catch(() => undefined);
      if (!status) continue;
      for (const todo of todos([status], now)) {
        if (!todo.until || todo.overdue || skip.has(itemKey(course.id, todo.item))) continue;
        out.push({ title: todo.item.title, course: courseLabel(course.title, duplicates), courseId: course.id, until: todo.until });
      }
    }
    return out.sort((a, b) => a.until.localeCompare(b.until)).slice(0, limit);
  }

  /** Work due within 24 h / 3 h that is still to do. */
  checkDeadlines(): Promise<void> {
    return this.#serial(async () => {
      if (!this.#o.enabled()) return;
      const state = await this.#load();
      const now = this.#now(), t = now.getTime();
      const skip = new Set(state.skip);
      const alerts: Alert[] = [];
      const courses = await this.#o.courses();
      const duplicates = duplicateCourseNames(courses);
      for (const course of courses) {
        const status = await this.#o.status(course.id).catch(() => undefined);
        if (!status) continue;
        for (const todo of todos([status], now)) {
          if (!todo.until || todo.overdue) continue;
          const key = itemKey(course.id, todo.item);
          if (skip.has(key)) continue;
          const left = Date.parse(todo.until) - t;
          // The narrowest window that applies; wider ones count as sent with it.
          const due = WINDOWS_H.filter((h) => left <= h * 3600_000);
          if (!due.length) continue;
          const id = (h: number) => `due:${course.accountKey}:${key}:${todo.until}:${h}`;
          if (due.every((h) => state.sent[id(h)] !== undefined)) continue;
          for (const h of due) state.sent[id(h)] = t;
          const hours = Math.min(...due);
          alerts.push({
            title: `마감 ${hours}시간 전 · ${KIND[todo.item.kind]}`,
            body: `${todo.item.title} · ${courseLabel(course.title, duplicates)} · ${seoulTime(todo.until)}까지`,
            courseId: course.id,
            section: "tasks",
          });
        }
      }
      if (alerts.length) await this.#save(state);
      this.#deliver(alerts, (n) => ({ title: `마감이 가까운 일 ${n}개`, body: "YOLO UNIV의 오늘의 학습에서 확인하세요." }));
    });
  }

  /**
   * After a collection: notices, materials and assignments that were not in
   * the course before. The first time a course is seen everything is only
   * remembered, so a new install is not flooded.
   */
  checkNew(courseIds?: readonly string[]): Promise<void> {
    return this.#serial(async () => {
      const state = await this.#load();
      const courses = await this.#o.courses();
      const duplicates = duplicateCourseNames(courses);
      const alerts: Alert[] = [];
      let changed = false;
      for (const course of courses) {
        if (courseIds && !courseIds.includes(course.id)) continue;
        const manifest = await this.#o.manifest(course.id).catch(() => undefined);
        if (!manifest) continue;
        const lms = manifest.items.map((i) => i.resource).filter((r) => r.source === "lms");
        const seenKey = `${course.accountKey}:${course.id}`;
        const before = state.seen[seenKey];
        // A union: an item missing from one partial run is not "new" when it comes back.
        state.seen[seenKey] = [...new Set([...(before ?? []), ...lms.map((r) => r.id)])].slice(-5000);
        changed = true;
        if (!before) continue;
        const known = new Set(before);
        const fresh = lms.filter((r) => !known.has(r.id));
        if (!fresh.length || !this.#o.enabled()) continue;
        const of = (kind: string) => fresh.filter((r) => r.kind === kind);
        const notices = of("notice"), assignments = of("assignment"), files = of("file");
        if (notices.length) alerts.push({ title: `새 공지 · ${courseLabel(course.title, duplicates)}`, body: notices.length === 1 ? notices[0]!.title : `${notices[0]!.title} 외 ${notices.length - 1}개`, courseId: course.id, section: "notice" });
        if (assignments.length) alerts.push({ title: `새 과제 · ${courseLabel(course.title, duplicates)}`, body: assignments.length === 1 ? assignments[0]!.title : `${assignments[0]!.title} 외 ${assignments.length - 1}개`, courseId: course.id, section: "tasks" });
        if (files.length) alerts.push({ title: `새 자료 ${files.length}개 · ${courseLabel(course.title, duplicates)}`, body: files.slice(0, 2).map((r) => r.title).join(", ") + (files.length > 2 ? " …" : ""), courseId: course.id, section: "book" });
      }
      if (changed) await this.#save(state);
      this.#deliver(alerts, (n) => ({ title: `새 공지·자료 알림 ${n}개`, body: "YOLO UNIV에서 과목별로 확인하세요." }));
    });
  }
}
