import { readFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Whether a file sync no longer finds in the app is lost rather than deleted.
 *
 * The app never deletes the files its records live in: a cleared memo, a file
 * taken off a course or a removed announcement is written into the record. So
 * a record that is missing or unreadable, or one that still names the file,
 * means this Mac lost something, and the copy in Drive must stay. Kinds the
 * app has no way to delete (transcripts, notes, the course summary, the
 * syllabus and learning status) are always kept.
 */
export async function lostRecord(dataRoot: string, account: string, key: string, courseId: string): Promise<boolean> {
  const read = async (...path: string[]): Promise<Record<string, unknown> | undefined> => {
    try {
      const value: unknown = JSON.parse(await readFile(join(dataRoot, ...path), "utf8"));
      return value && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
    } catch { return undefined; }
  };
  const list = (value: unknown): Record<string, unknown>[] | undefined => Array.isArray(value) ? value as Record<string, unknown>[] : undefined;
  const at = key.indexOf(":"), kind = key.slice(0, at), id = key.slice(at + 1);
  switch (kind) {
    // LMS items: they leave when the LMS stops listing them, and the course's collected list was read.
    case "asset": case "resource": return false;
    case "memo": {
      const memo = await read("memos", account, courseId, `${id.startsWith("none:") ? "none" : id}.json`);
      return typeof memo?.text !== "string" || memo.text.trim() !== "";
    }
    case "external": {
      const items = list((await read("external-materials", account, `${courseId}.json`))?.items);
      return !items || items.some((x) => x.resourceId === id);
    }
    case "assignment": case "draft": case "artifact": {
      const files = list((await read("assignment-files", account, `${courseId}.json`))?.files);
      return !files || files.some((x) => x.id === id || x.sourceKey === key);
    }
    // A missing catalog is made again empty at start, so an empty one says nothing about what was removed.
    case "mentions": return !list((await read("media", "accounts", account, "catalog.json"))?.assets)?.length;
    default: return true;
  }
}
