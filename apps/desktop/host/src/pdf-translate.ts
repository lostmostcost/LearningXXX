import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { z } from "zod";
import { AccountKey, AppError, Id, PreferredLanguage, type PdfTranslationSkip } from "@learningxxx/contracts";

/**
 * Translated copies of collected PDFs that earlier versions of the app made:
 * `<original's hash>.<language>.pdf`, with a JSON file of the pages in it.
 * Read only; the app makes no new ones.
 */
const Page = z.string().regex(/^\d{1,5}$/);
const Saved = z.object({
  pages: z.record(Page, z.array(z.string())),
  skipped: z.record(Page, z.enum(["scanned", "unsupported", "changed"])).default({}),
});

export interface PdfTranslationOptions {
  root: string;
  accountKey: () => string | undefined;
  /** Hash of the collected original. */
  sha256: (courseId: string, assetId: string) => Promise<string | undefined>;
}
export interface TranslatedPdf { languages: PreferredLanguage[]; language?: PreferredLanguage; bytes?: Uint8Array<ArrayBuffer>; pages: number[]; skipped: PdfTranslationSkip[] }

export class PdfTranslations {
  readonly #o: PdfTranslationOptions;
  constructor(options: PdfTranslationOptions) { this.#o = options; }

  /** The languages there is a copy in, and the copy in `language` (else the first). */
  async get(courseId: string, assetId: string, language?: PreferredLanguage): Promise<TranslatedPdf> {
    const key = this.#o.accountKey();
    if (!key) throw Object.assign(new Error("no account"), { appError: AppError.parse({ code: "AUTH_REQUIRED", message: "학교 자료를 먼저 수집해 계정을 확인하세요.", retryable: false }) });
    const sha256 = await this.#o.sha256(courseId, assetId);
    if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) return { languages: [], pages: [], skipped: [] };
    const base = join(this.#o.root, AccountKey.parse(key), Id.parse(courseId), sha256);
    const found: { language: PreferredLanguage; pages: number[]; skipped: PdfTranslationSkip[] }[] = [];
    for (const code of PreferredLanguage.options) {
      const saved = await readFile(`${base}.${code}.json`, "utf8").then((text) => Saved.parse(JSON.parse(text))).catch(() => undefined);
      if (!saved) continue;
      const skipped = Object.entries(saved.skipped).map(([page, reason]) => ({ page: Number(page), reason })).sort((a, b) => a.page - b.page);
      const off = new Set(skipped.map((s) => s.page)), pages = Object.keys(saved.pages).map(Number).filter((n) => !off.has(n)).sort((a, b) => a - b);
      if (pages.length) found.push({ language: code, pages, skipped });
    }
    const chosen = found.find((f) => f.language === language) ?? found[0];
    const bytes = chosen && await readFile(`${base}.${chosen.language}.pdf`).catch(() => undefined);
    return chosen && bytes ? { languages: found.map((f) => f.language), ...chosen, bytes: new Uint8Array(bytes) } : { languages: [], pages: [], skipped: [] };
  }
}
