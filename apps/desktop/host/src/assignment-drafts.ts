import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import type { IpcResponse } from '@learningxxx/contracts';

export type AssignmentScope = { courseId: string; assignmentId: string };
/** A draft is shown without scripts, network or forms: its HTML came out of a conversation. */
export const DRAFT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src 'none'; base-uri 'none'; form-action 'none'; object-src 'none'";
const Version = z.object({ id: z.string().uuid(), createdAt: z.string(), hash: z.string().regex(/^[0-9a-f]{64}$/), pdf: z.boolean() });
/** As earlier versions wrote it; fields this version does not use are kept. */
const RecordSchema = z.looseObject({ account: z.string(), courseId: z.string().uuid(), assignmentId: z.string().uuid(), versions: z.array(Version).max(2000) });
type Record = z.infer<typeof RecordSchema>;
interface Options {
  root: string; accountKey(): string | undefined;
  show(path: string, how: 'open' | 'reveal'): Promise<void>;
}
const MAX_HTML = 2_000_000;
const hash = (s: string | Uint8Array) => createHash('sha256').update(s).digest('hex');
const fail: (message: string) => never = message => { throw Object.assign(new Error(message), { appError: { code: 'INVALID_REQUEST', message, retryable: false } }); };
const inside = (root: string, path: string) => { const p = relative(root, path); return p !== '..' && !p.startsWith('../') && !isAbsolute(p); };
const readRecord = (path: string): Record => {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 2_000_000) fail('과제 초안 기록이 올바르지 않습니다.');
    return RecordSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
  } finally { closeSync(fd); }
};

/**
 * Assignment drafts earlier versions of the app made with Claude. New drafts
 * come from the student's own Claude Code as files of the assignment folder;
 * this only keeps the old ones readable, every saved version of them, and
 * takes an edit of the newest one that arrives from Drive.
 */
export class AssignmentDrafts {
  readonly #o: Options;
  constructor(options: Options) {
    this.#o = options; mkdirSync(options.root, { recursive: true, mode: 0o700 });
    this.#boundary();
  }
  #boundary() { if (lstatSync(this.#o.root).isSymbolicLink()) fail('과제 초안 폴더 경계가 바뀌었습니다.'); }

  /** The record of one assignment, for the current account; undefined when no draft was ever made. */
  #find(scope: AssignmentScope): { key: string; record: Record } | undefined {
    this.#boundary();
    const account = this.#o.accountKey(); if (!account) return undefined;
    const key = hash(`${account}\n${scope.courseId}\n${scope.assignmentId}`), path = join(this.#o.root, `${key}.json`);
    if (!existsSync(path)) return undefined;
    let record: Record; try { record = readRecord(path); } catch { fail('과제 초안 기록을 읽지 못했습니다. 원본을 보존했습니다.'); }
    if (record.account !== account || record.courseId !== scope.courseId || record.assignmentId !== scope.assignmentId) fail('과제 초안 기록의 소속이 다릅니다.');
    return { key, record };
  }
  #file(key: string, name: string): string {
    const path = join(this.#o.root, key, name);
    if (!existsSync(path)) fail('보존된 초안 파일이 없습니다.');
    if (lstatSync(join(this.#o.root, key)).isSymbolicLink() || lstatSync(path).isSymbolicLink() || !inside(realpathSync(this.#o.root), realpathSync(path))) fail('보존된 초안 경계가 바뀌었습니다.');
    return path;
  }

  /** Every saved version, newest first. */
  list(scope: AssignmentScope): IpcResponse<'assignment.drafts'> {
    const versions = this.#find(scope)?.record.versions ?? [];
    return { drafts: versions.toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(v => ({ id: v.id, createdAt: v.createdAt, pdf: v.pdf, previewUrl: `assignment-preview://view/${scope.courseId}/${scope.assignmentId}/${v.id}` })) };
  }

  async preview(scope: AssignmentScope & { revision: string }): Promise<string> {
    const found = this.#find(scope), version = found?.record.versions.find(v => v.id === scope.revision);
    if (!found || !version) fail('이 과제의 초안 판이 아닙니다.');
    const handle = await open(this.#file(found.key, `${version.id}.html`), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat(); if (!stat.isFile() || stat.size > MAX_HTML) fail('보존된 초안 파일이 올바르지 않습니다.');
      const html = await handle.readFile('utf8');
      if (hash(html) !== version.hash) fail('보존된 초안이 변경됐습니다. 원본을 덮어쓰지 않았습니다.');
      return html;
    } finally { await handle.close(); }
  }

  async showPdf(scope: AssignmentScope & { revision: string; how: 'open' | 'reveal' }) {
    const found = this.#find(scope);
    if (!found?.record.versions.some(v => v.id === scope.revision && v.pdf)) fail('이 과제에서 출력한 PDF가 아닙니다.');
    await this.#o.show(this.#file(found.key, `${scope.revision}.pdf`), scope.how); return {};
  }

  /**
   * Google Drive sync: the newest saved draft (HTML, and its PDF when printed)
   * of each assignment of the course, for the current account. Read only.
   */
  driveFiles(courseId: string): { assignmentId: string; createdAt: string; html: { path: string; sha256: string }; pdf?: { path: string } }[] {
    const account = this.#o.accountKey(); if (!account) return [];
    const out: ReturnType<AssignmentDrafts['driveFiles']> = [];
    for (const name of readdirSync(this.#o.root).filter(n => /^[0-9a-f]{64}\.json$/.test(n))) {
      let r: Record; try { r = readRecord(join(this.#o.root, name)); } catch { continue; }
      if (r.account !== account || r.courseId !== courseId) continue;
      const latest = r.versions.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1);
      if (!latest) continue;
      const dir = join(this.#o.root, name.slice(0, -5)), html = join(dir, `${latest.id}.html`), pdf = join(dir, `${latest.id}.pdf`);
      if (!existsSync(html) || lstatSync(html).isSymbolicLink()) continue;
      out.push({ assignmentId: r.assignmentId, createdAt: latest.createdAt, html: { path: html, sha256: latest.hash }, ...(latest.pdf && existsSync(pdf) && !lstatSync(pdf).isSymbolicLink() ? { pdf: { path: pdf } } : {}) });
    }
    return out;
  }

  /** An edit of an old draft made in Drive becomes its newest version; the version before it stays. */
  async importExternalDraft(courseId: string, assignmentId: string, html: string): Promise<boolean> {
    if (!html.trim() || Buffer.byteLength(html) > MAX_HTML) return false;
    const found = this.#find({ courseId, assignmentId }); if (!found) return false;
    const { key, record } = found, digest = hash(html);
    if (record.versions.length >= 2000 || record.versions.toSorted((a, b) => a.createdAt.localeCompare(b.createdAt)).at(-1)?.hash === digest) return false;
    const dir = join(this.#o.root, key); mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (lstatSync(dir).isSymbolicLink()) fail('과제 초안 폴더 경계가 바뀌었습니다.');
    const id = randomUUID(), path = join(this.#o.root, `${key}.json`), tmp = `${path}.${randomUUID()}.tmp`;
    writeFileSync(join(dir, `${id}.html`), html, { flag: 'wx', mode: 0o600 });
    writeFileSync(tmp, JSON.stringify({ ...record, versions: [...record.versions, { id, hash: digest, createdAt: new Date().toISOString(), pdf: false }] }), { flag: 'wx', mode: 0o600 }); renameSync(tmp, path);
    return true;
  }
}
