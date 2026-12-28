import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountKey, AppError, Id, type CollectionManifest, type ExamPack } from "@learningxxx/contracts";
import type { WeekNote } from "./week-notes.ts";

/**
 * Review, preview and exam notes that earlier versions of the app made with
 * Claude Code. Read only: new notes come from the student's own Claude Code
 * as files of the course.
 */

export type StudyKind = "review" | "preview";
const LABEL: Record<StudyKind, string> = { review: "복습 노트", preview: "예습 노트" };

const Saved = z.object({ markdown: z.string(), generatedAt: z.string() });
const SavedExam = Saved.extend({ weekIds: z.array(Id).min(1).max(40) });
export interface StudyNote { weekId: string; kind: StudyKind; markdown: string; generatedAt: string }

export interface StudyNotesOptions {
  root: string;
  accountKey: () => string | undefined;
  manifest: (courseId: string) => Promise<CollectionManifest | undefined>;
}

export class StudyNotes {
  readonly #o: StudyNotesOptions;
  constructor(options: StudyNotesOptions) { this.#o = options; }

  #dir(courseId: string): string {
    const key = this.#o.accountKey();
    if (!key) throw Object.assign(new Error("no account"), { appError: AppError.parse({ code: "AUTH_REQUIRED", message: "학교 자료를 먼저 수집해 계정을 확인하세요.", retryable: false }) });
    return join(this.#o.root, AccountKey.parse(key), Id.parse(courseId));
  }

  async list(courseId: string): Promise<StudyNote[]> {
    let dir: string;
    try { dir = this.#dir(courseId); } catch { return []; }
    const out: StudyNote[] = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const m = /^([0-9a-f-]{36})\.(review|preview)\.json$/.exec(name);
      if (!m) continue;
      try { out.push({ weekId: m[1]!, kind: m[2] as StudyKind, ...Saved.parse(JSON.parse(await readFile(join(dir, name), "utf8"))) }); } catch { /* skip a broken file */ }
    }
    return out.sort((a, b) => a.generatedAt.localeCompare(b.generatedAt));
  }

  /** The saved notes as course files: a week's notes in that week, exam packs (made for several weeks) without one. */
  async weekNotes(courseId: string): Promise<WeekNote[]> {
    const notes: WeekNote[] = (await this.list(courseId)).map((n) => ({ weekId: n.weekId, kind: "note", key: `study:${n.weekId}:${n.kind}`, modifiedAt: n.generatedAt, title: LABEL[n.kind], text: n.markdown }));
    const exams = await this.exams(courseId);
    if (!exams.length) return notes;
    const weeks = (await this.#o.manifest(courseId))?.weeks.toSorted((a, b) => a.order - b.order) ?? [];
    for (const e of exams) {
      const labels = weeks.filter((w) => e.weekIds.includes(w.id)).map((w) => w.label);
      const range = labels.length > 1 ? `${labels[0]}~${labels.at(-1)}` : labels[0];
      notes.push({ kind: "note", key: `study:exam:${e.id}`, modifiedAt: e.generatedAt, title: `시험 대비 노트${range ? ` (${range})` : ""}`, text: e.markdown });
    }
    return notes;
  }

  async exams(courseId: string): Promise<ExamPack[]> {
    let dir: string;
    try { dir = this.#dir(courseId); } catch { return []; }
    const out: ExamPack[] = [];
    for (const name of await readdir(dir).catch(() => [] as string[])) {
      const m = /^exam-([0-9a-f]{16})\.json$/.exec(name);
      if (!m) continue;
      try { out.push({ id: m[1]!, ...SavedExam.parse(JSON.parse(await readFile(join(dir, name), "utf8"))) }); } catch { /* skip a broken file */ }
    }
    return out.sort((a, b) => b.generatedAt.localeCompare(a.generatedAt));
  }
}
