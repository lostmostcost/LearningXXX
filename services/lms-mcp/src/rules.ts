import { DraftError, type DraftInfo, type Drafts } from "./drafts.ts";
import type { DriveFile } from "./drive.ts";
import type { Change, CourseSnapshot } from "./snapshot.ts";
import { seoulTime } from "./server-files.ts";

/**
 * Automatic submission rules (docs/specs/lms-remote-mcp.md "자동 제출 규칙").
 *
 * A rule the owner registers says: in this course, for assignments whose title
 * contains this text, hand in the draft Claude left N hours before the deadline
 * if the assignment is still not submitted. The Worker checks the rules after
 * each LMS check and submits without asking, so the guards are strict:
 *
 * - only an assignment the last check showed as not submitted, before its deadline;
 * - only the newest draft for it that was never sent, of the kind the rule allows;
 * - a draft a rule tried once is not tried again by a rule (a failure waits for the owner);
 * - an assignment the LMS shows as submitted is skipped (never resubmitted);
 * - at most DAILY_LIMIT rule submissions a day (Seoul time), failures included.
 */

export const RULES_FILE = "자동 제출 규칙.json";
/** What the Mac app asks of the rules (pause, resume, remove), in 서버/. */
export const SIGNAL_FILE = "앱 신호.json";
export const DAILY_LIMIT = 1;
const MAX_RULES = 20;

export interface SubmitRule {
  id: string;
  courseId: string;
  course: string;
  /** Part of the assignment title, case ignored; none means every assignment of the course. */
  titleContains?: string | undefined;
  kind: "any" | "text" | "file";
  hoursBefore: number;
  createdAt: string;
}

export interface RuleStore {
  getValue<T>(key: string): T | undefined;
  setValue(key: string, value: unknown): void;
}

export interface RulesOptions {
  store: RuleStore;
  drafts: Drafts;
  courses: () => CourseSnapshot[];
  record: (change: Change) => void;
  now?: () => Date;
}

const seoulDay = (iso: string) => new Date(Date.parse(iso) + 9 * 3_600_000).toISOString().slice(0, 10);

export class Rules {
  readonly #o: RulesOptions;

  constructor(options: RulesOptions) {
    this.#o = options;
  }

  #now(): Date {
    return this.#o.now?.() ?? new Date();
  }

  list(): SubmitRule[] {
    return this.#o.store.getValue<SubmitRule[]>("rules") ?? [];
  }

  add(input: { courseId: string; titleContains?: string | undefined; kind?: string | undefined; hoursBefore: number }): SubmitRule {
    const course = this.#o.courses().find((c) => c.id === input.courseId);
    if (!course) throw new DraftError("서버가 읽은 과목 중에 없습니다. lms_overview의 courseId를 그대로 넣으세요.");
    if (!Number.isInteger(input.hoursBefore) || input.hoursBefore < 1 || input.hoursBefore > 72) throw new DraftError("hoursBefore는 1~72 사이의 정수(마감 몇 시간 전)로 주세요.");
    const kind = input.kind ?? "any";
    if (kind !== "any" && kind !== "text" && kind !== "file") throw new DraftError("kind는 any·text·file 중 하나입니다.");
    const titleContains = input.titleContains?.trim().slice(0, 100) || undefined;
    const list = this.list();
    if (list.length >= MAX_RULES) throw new DraftError(`규칙은 ${MAX_RULES}개까지입니다. 쓰지 않는 규칙을 지우세요.`);
    const rule: SubmitRule = { id: crypto.randomUUID(), courseId: course.id, course: course.name, ...(titleContains ? { titleContains } : {}), kind, hoursBefore: input.hoursBefore, createdAt: this.#now().toISOString() };
    this.#o.store.setValue("rules", [...list, rule]);
    return rule;
  }

  remove(id: string): SubmitRule {
    const list = this.list();
    const rule = list.find((r) => r.id === id);
    if (!rule) throw new DraftError("없는 규칙입니다. rules_list로 id를 확인하세요.");
    this.#o.store.setValue("rules", list.filter((r) => r.id !== id));
    return rule;
  }

  /** Ids of the app's requests already applied (the app shows the rest as pending). */
  appliedRequests(): string[] {
    return (this.#o.store.getValue<string[]>("signalsApplied") ?? []).slice(-50);
  }

  paused(): boolean {
    return this.#o.store.getValue<boolean>("rulesPaused") === true;
  }

  setPaused(paused: boolean): void {
    this.#o.store.setValue("rulesPaused", paused);
  }

  /**
   * Applies the app's requests from 앱 신호.json once each (by request id), in
   * the order they were made. Returns Korean lines for what changed.
   */
  applySignals(text: string | undefined): string[] {
    if (!text) return [];
    let requests: unknown;
    try { requests = (JSON.parse(text) as { requests?: unknown }).requests; } catch { return []; }
    if (!Array.isArray(requests)) return [];
    const applied = new Set(this.#o.store.getValue<string[]>("signalsApplied") ?? []);
    const done: string[] = [];
    const valid = requests
      .filter((x): x is { id: string; at: string; action: string; ruleId?: string } => !!x && typeof x === "object" && typeof (x as { id?: unknown }).id === "string" && typeof (x as { at?: unknown }).at === "string" && typeof (x as { action?: unknown }).action === "string")
      .sort((a, b) => a.at.localeCompare(b.at));
    for (const r of valid) {
      if (applied.has(r.id)) continue;
      applied.add(r.id);
      if (r.action === "pause") { this.setPaused(true); done.push("앱 요청: 자동 제출 멈춤"); }
      else if (r.action === "resume") { this.setPaused(false); done.push("앱 요청: 자동 제출 다시 켬"); }
      else if (r.action === "remove" && typeof r.ruleId === "string" && this.list().some((x) => x.id === r.ruleId)) {
        this.remove(r.ruleId);
        done.push("앱 요청: 규칙 삭제");
      }
    }
    this.#o.store.setValue("signalsApplied", [...applied].slice(-200));
    return done;
  }

  usedToday(): number {
    const today = seoulDay(this.#now().toISOString());
    return this.#o.drafts.log().filter((e) => e.how === "규칙 제출" && e.outcome !== "건너뜀" && seoulDay(e.at) === today).length;
  }

  #tried(): string[] {
    return this.#o.store.getValue<string[]>("ruleTried") ?? [];
  }

  /** Every assignment a rule covers now or later, with the draft it would send (if any). */
  plan(): { rule: SubmitRule; courseId: string; assignmentId: string; assignment: string; dueAt: string; sendFrom: string; draft?: DraftInfo }[] {
    const now = this.#now().getTime();
    const tried = new Set(this.#tried());
    const drafts = this.#o.drafts.list();
    const out: ReturnType<Rules["plan"]> = [];
    const seen = new Set<string>();
    for (const rule of this.list()) {
      const course = this.#o.courses().find((c) => c.id === rule.courseId);
      for (const item of course?.items ?? []) {
        const assignmentId = /^assignment:(\d+)$/.exec(item.sourceRef ?? "")?.[1];
        if (!assignmentId || !item.dueAt || seen.has(`${rule.courseId}:${assignmentId}`)) continue;
        const due = Date.parse(item.dueAt);
        if (!(due > now)) continue;
        if (item.submission?.state && item.submission.state !== "unsubmitted") continue;
        if (rule.titleContains && !item.title.toLowerCase().includes(rule.titleContains.toLowerCase())) continue;
        seen.add(`${rule.courseId}:${assignmentId}`);
        const draft = drafts.find((d) => d.courseId === rule.courseId && d.assignmentId === assignmentId && !d.submitted && !tried.has(d.id) && (rule.kind === "any" || rule.kind === d.kind));
        out.push({ rule, courseId: rule.courseId, assignmentId, assignment: item.title, dueAt: item.dueAt, sendFrom: new Date(due - rule.hoursBefore * 3_600_000).toISOString(), ...(draft ? { draft } : {}) });
      }
    }
    return out.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt));
  }

  /** The one submission a rule should make now, if any. */
  due(): ReturnType<Rules["plan"]>[number] | undefined {
    if (this.paused() || this.usedToday() >= DAILY_LIMIT) return undefined;
    const now = this.#now().getTime();
    return this.plan().find((p) => p.draft && Date.parse(p.sendFrom) <= now);
  }

  /**
   * Makes at most one rule submission. Returns a Korean line when it tried one
   * (so the caller gives Drive its own invocation), undefined when nothing was due.
   */
  async runOnce(): Promise<string | undefined> {
    const next = this.due();
    if (!next?.draft) return undefined;
    const { draft, rule } = next;
    // Marked before anything is sent: a crash mid-way must not become a second try.
    this.#o.store.setValue("ruleTried", [draft.id, ...this.#tried()].slice(0, 200));
    const logged = this.#o.drafts.log().length;
    try {
      const r = await this.#o.drafts.submit(draft.id, { ruleId: rule.id });
      return `규칙 제출: ${draft.course} · ${draft.assignment} (${r.attempt ?? "?"}번째)`;
    } catch (error) {
      const why = error instanceof Error ? error.message : "알 수 없는 오류";
      // A refusal before sending (already submitted, closed, wrong form) leaves no line yet.
      if (this.#o.drafts.log().length === logged) this.#o.drafts.note({ draftId: draft.id, course: draft.course, assignment: draft.assignment, how: "규칙 제출", ruleId: rule.id, outcome: "건너뜀", message: why });
      this.#o.record({ courseId: draft.courseId, courseName: draft.course, kind: "submit_skipped", ref: `assignment:${draft.assignmentId}`, title: draft.assignment, detail: `자동 제출 규칙이 초안을 내지 못함: ${why.slice(0, 200)}` });
      return `규칙 제출 못 함: ${draft.course} · ${draft.assignment}`;
    }
  }
}

/** `서버/자동 제출 규칙.json`: the rules and what they will do, for the owner and the app (a copy; edit with rules_set). */
export function rulesFile(rules: Rules): DriveFile {
  const plan = rules.plan();
  const body = {
    format: 1,
    note: "서버의 자동 제출 규칙입니다. 이 파일을 고쳐도 규칙은 바뀌지 않습니다. 추가는 Claude에게 rules_set으로, 멈추기·삭제는 Mac 앱 설정 → 구글 드라이브에서 합니다.",
    paused: rules.paused(),
    dailyLimit: DAILY_LIMIT,
    usedToday: rules.usedToday(),
    rules: rules.list(),
    appliedRequests: rules.appliedRequests(),
    upcoming: plan.map((p) => ({ course: p.rule.course, assignment: p.assignment, dueAt: p.dueAt, sendFrom: p.sendFrom, sendFromSeoul: seoulTime(p.sendFrom), draft: p.draft ? p.draft.id : null })),
  };
  return { name: RULES_FILE, mimeType: "application/json", text: `${JSON.stringify(body, null, 1)}\n` };
}
