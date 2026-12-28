import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { z } from 'zod';
import { ArtifactFile, ArtifactScope } from '@learningxxx/contracts';
import type { MadeArtifact } from '@learningxxx/contracts';

interface Options { root: string; accountKey(): string | undefined; show(path: string, how: 'open' | 'reveal'): Promise<void> }
/** As earlier versions wrote it. Only finished work is offered; unfinished records stay on disk untouched. */
const RecordSchema = z.object({
  id: z.string().uuid(), scope: ArtifactScope, createdAt: z.string(), phase: z.string(), account: z.string(), directory: z.string().optional(),
  plan: z.object({ title: z.string() }).optional(), files: z.array(ArtifactFile),
  paths: z.record(z.string(), z.object({ relative: z.string(), sha256: z.string().regex(/^[a-f0-9]{64}$/) })),
});
type Record = z.infer<typeof RecordSchema>;
const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const fail: (message: string) => never = message => { throw Object.assign(new Error(message), { appError: { code: 'INVALID_REQUEST', message, retryable: false } }); };
const inside = (root: string, path: string) => { const p = relative(root, path); return p !== '..' && !p.startsWith('../') && !isAbsolute(p); };
const titleOf = (r: Record) => r.plan?.title || (r.scope.kind === 'video' ? '설명 영상' : '발표 초안');

/** Explanation videos and slides earlier versions of the app made. They stay listed, openable and in Drive. */
export class MadeArtifacts {
  readonly #o: Options;
  readonly #records: Record[] = [];
  constructor(options: Options) {
    this.#o = options;
    for (const folder of [options.root, join(options.root, 'index'), this.#outputs]) {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (lstatSync(folder).isSymbolicLink()) fail('생성 결과 저장 폴더 경계가 바뀌었습니다.');
    }
    for (const name of readdirSync(join(options.root, 'index')).filter(n => /^[a-f0-9-]{36}\.json$/i.test(n))) {
      let fd: number | undefined;
      try {
        fd = openSync(join(options.root, 'index', name), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        const stat = fstatSync(fd); if (!stat.isFile() || stat.size > 2_000_000) continue;
        const r = RecordSchema.parse(JSON.parse(readFileSync(fd, 'utf8')));
        if (`${r.id}.json` === name && r.phase === 'completed') this.#records.push(r);
      } catch { /* A record that cannot be read is left as it is. */ }
      finally { if (fd !== undefined) closeSync(fd); }
    }
  }
  get #outputs() { return join(this.#o.root, 'outputs'); }
  #of(courseId: string): Record[] {
    const account = this.#o.accountKey();
    return account ? this.#records.filter(r => r.account === account && r.scope.courseId === courseId) : [];
  }

  list(courseId: string): MadeArtifact[] {
    return this.#of(courseId).toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)).map(r => ({ id: r.id, scope: r.scope, createdAt: r.createdAt, title: titleOf(r), files: r.files }));
  }

  /** Google Drive sync: the finished files of the course (current account), with their checked hashes. */
  driveFiles(courseId: string): { id: string; scope: ArtifactScope; title: string; files: { kind: ArtifactFile; path: string; sha256: string }[] }[] {
    return this.#of(courseId).flatMap(r => {
      let root: string; try { root = this.#directory(r); } catch { return []; }
      const files = r.files.flatMap(kind => {
        const saved = r.paths[kind]; if (!saved) return [];
        const path = join(root, saved.relative);
        return inside(root, path) && existsSync(path) && !lstatSync(path).isSymbolicLink() ? [{ kind, path, sha256: saved.sha256 }] : [];
      });
      return files.length ? [{ id: r.id, scope: r.scope, title: titleOf(r), files }] : [];
    });
  }

  async show(courseId: string, id: string, file: ArtifactFile, how: 'open' | 'reveal') {
    const r = this.#of(courseId).find(r => r.id === id), saved = r?.paths[file];
    if (!r || !r.files.includes(file) || !saved) fail('이 계정·과목에서 만든 파일이 아닙니다.');
    const root = this.#directory(r), path = join(root, saved.relative);
    if (!inside(root, path) || path === root) fail('출력 파일 경계가 바뀌었습니다.');
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(() => fail('출력 파일이 없습니다.'));
    try {
      if (!(await handle.stat()).isFile() || !inside(root, realpathSync(path))) fail('출력 파일이 올바르지 않습니다.');
      const hash = createHash('sha256');
      for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
      if (hash.digest('hex') !== saved.sha256) fail('보존된 출력 파일이 변경됐습니다. 원본을 덮어쓰지 않았습니다.');
    } finally { await handle.close(); }
    await this.#o.show(path, how); return {};
  }

  #directory(r: Record) {
    if (!r.directory || !isAbsolute(r.directory)) fail('보존 결과 폴더가 없습니다.');
    if (lstatSync(this.#o.root).isSymbolicLink() || lstatSync(this.#outputs).isSymbolicLink()) fail('결과 폴더 경계가 바뀌었습니다.');
    const root = realpathSync(this.#outputs), expected = join(root, digest(r.account), digest(r.scope.courseId));
    const path = realpathSync(r.directory);
    if (!inside(expected, path) || path === expected) fail('이 계정·과목의 출력 폴더가 아닙니다.');
    let current = root;
    for (const part of relative(root, r.directory).split('/')) { current = join(current, part); if (lstatSync(current).isSymbolicLink()) fail('출력 폴더에 링크를 사용할 수 없습니다.'); }
    return path;
  }
}
