import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountKey, AppError, CourseMeeting as Meeting, Id, type CourseMeeting } from "@learningxxx/contracts";

/**
 * The course summary (course.md) that earlier versions of the app made with
 * Claude Code, and the class times found in it, which the timetable still
 * falls back on. Read only.
 */
const Meta = z.object({ generatedAt: z.string(), meetings: z.array(Meeting).default([]) });

export class CourseKnowledgeService {
  readonly #o: { root: string; accountKey: () => string | undefined };
  constructor(options: { root: string; accountKey: () => string | undefined }) { this.#o = options; }

  #dir(courseId: string): string {
    const key = this.#o.accountKey();
    if (!key) throw Object.assign(new Error("no account"), { appError: AppError.parse({ code: "AUTH_REQUIRED", message: "학교 자료를 먼저 수집해 계정을 확인하세요.", retryable: false }) });
    return join(this.#o.root, AccountKey.parse(key), Id.parse(courseId));
  }

  async get(courseId: string): Promise<{ markdown?: string; generatedAt?: string; meetings: CourseMeeting[] }> {
    const dir = this.#dir(courseId), markdown = await this.markdown(courseId);
    const meta = await readFile(join(dir, "meta.json"), "utf8").then((t) => Meta.parse(JSON.parse(t))).catch(() => undefined);
    return markdown && meta ? { markdown, generatedAt: meta.generatedAt, meetings: meta.meetings } : { meetings: [] };
  }

  /** Only the text, for the course's files. */
  async markdown(courseId: string): Promise<string | undefined> {
    try { return await readFile(join(this.#dir(courseId), "course.md"), "utf8"); } catch { return undefined; }
  }
}
