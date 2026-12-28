import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, readFile, rename, stat, unlink, utimes, writeFile } from "node:fs/promises";
import { join } from "node:path";

/**
 * Finding words in a course's files, and the text of its PDFs. Text once taken
 * out of a PDF is kept on this Mac by the file's content, so that a search over
 * a whole semester reads each PDF only once.
 */
const KEEP = 1_500;

export class PdfTexts {
  readonly #o: { dir: string; extract: (bytes: Uint8Array) => Promise<string[]> };
  readonly #recent = new Map<string, string[]>();
  #written = 0;
  constructor(options: { dir: string; extract: (bytes: Uint8Array) => Promise<string[]> }) { this.#o = options; }

  /** The text of each page; `undefined` for a PDF that cannot be read (locked, damaged). */
  async pages(path: string): Promise<string[] | undefined> {
    const s = await stat(path), key = `${path}:${s.size}:${s.mtimeMs}`, recent = this.#recent.get(key);
    if (recent) return recent;
    const bytes = await readFile(path), file = join(this.#o.dir, `${createHash("sha256").update(bytes).digest("hex")}.json`);
    let pages = await this.#kept(file);
    if (!pages) {
      try { pages = await this.#o.extract(new Uint8Array(bytes)); } catch { return undefined; }
      await this.#keep(file, pages).catch(() => undefined);
    }
    this.#recent.set(key, pages);
    if (this.#recent.size > 8) this.#recent.delete(this.#recent.keys().next().value!);
    return pages;
  }

  /** Whether it can be read without taking the PDF apart. */
  async #kept(file: string): Promise<string[] | undefined> {
    try {
      const pages: unknown = JSON.parse(await readFile(file, "utf8"));
      if (!Array.isArray(pages) || !pages.every((p) => typeof p === "string")) return undefined;
      const now = new Date(); await utimes(file, now, now).catch(() => undefined);
      return pages;
    } catch { return undefined; }
  }
  async #keep(file: string, pages: string[]) {
    await mkdir(this.#o.dir, { recursive: true, mode: 0o700 });
    const temp = `${file}.${randomUUID()}.tmp`;
    await writeFile(temp, JSON.stringify(pages), { mode: 0o600 }); await rename(temp, file);
    if (this.#written++ % 100 === 0) await this.#prune();
  }
  /** Least recently used texts go first; each can be made again. */
  async #prune() {
    const names = (await readdir(this.#o.dir)).filter((n) => n.endsWith(".json"));
    if (names.length <= KEEP) return;
    const aged = await Promise.all(names.map(async (n) => ({ n, at: (await stat(join(this.#o.dir, n))).mtimeMs })));
    for (const { n } of aged.sort((a, b) => a.at - b.at).slice(0, names.length - KEEP)) await unlink(join(this.#o.dir, n)).catch(() => undefined);
  }
}

/** Letters and digits only, and where each came from: PDFs break words and lines anywhere. */
export function letters(text: string): { plain: string; at: number[] } {
  let plain = ""; const at: number[] = [];
  let i = 0;
  for (const ch of text) {
    if (/[\p{L}\p{N}]/u.test(ch)) for (const c of ch.toLowerCase()) { plain += c; for (let k = 0; k < c.length; k += 1) at.push(i); }
    i += ch.length;
  }
  return { plain, at };
}

export interface Query { whole: string; words: string[] }
export const toQuery = (text: string): Query => {
  const words = [...new Set(text.normalize("NFC").split(/\s+/).map((w) => letters(w).plain).filter(Boolean))];
  return { whole: words.join(""), words };
};

export interface Hit { /** How many of the words are here. */ words: number; score: number; text: string }
/** Undefined when none of the words is here. */
export function match(raw: string, query: Query): Hit | undefined {
  const text = raw.normalize("NFC"), { plain, at } = letters(text);
  const found = query.words.map((w) => plain.indexOf(w)).filter((i) => i >= 0);
  if (!found.length) return undefined;
  const whole = plain.indexOf(query.whole), first = whole >= 0 ? whole : Math.min(...found);
  const from = Math.max(0, at[first]! - 70), to = Math.min(text.length, at[first]! + 170);
  const times = query.words.reduce((n, w) => n + Math.min(5, plain.split(w).length - 1), 0);
  return { words: found.length, score: (whole >= 0 ? 100 : 0) + found.length * 20 + times, text: `${from ? "…" : ""}${text.slice(from, to).replace(/\s+/g, " ").trim()}${to < text.length ? "…" : ""}` };
}

/** A long text in parts, each with where it starts. */
export function parts(text: string, size = 1_500): { from: number; text: string }[] {
  const out: { from: number; text: string }[] = [];
  for (let from = 0; from < text.length;) {
    let end = Math.min(text.length, from + size);
    if (end < text.length) { const line = text.lastIndexOf("\n", end); if (line > from + size / 2) end = line + 1; }
    out.push({ from, text: text.slice(from, end) }); from = end;
  }
  return out;
}
