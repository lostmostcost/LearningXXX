/**
 * The local MCP connection against the real app with the synthetic LMS:
 * switched on in the settings with visible controls, then used the way Claude
 * Code uses it (the relay as a stdio server, run by this Electron as Node).
 * `--claude "질문"` also asks the Claude Code installed on this Mac, with only
 * this server and its tools allowed; that uses the student's own plan.
 */
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const electron = createRequire(import.meta.url)('electron');
const questions = process.argv.flatMap((a, i) => a === '--claude' ? [process.argv[i + 1]] : []);
const dir = mkdtempSync(join(tmpdir(), 'lx-mcp-')), profile = join(dir, 'profile');
// `--app "/path/YOLO UNIV.app"`: the built bundle instead of this checkout.
const bundle = process.argv.includes('--app') ? process.argv[process.argv.indexOf('--app') + 1] : undefined;
const runner = bundle ? join(bundle, 'Contents/MacOS/YOLO UNIV') : electron;
const relay = bundle ? join(bundle, 'Contents/Resources/app/apps/desktop/host/dist/mcp-relay.cjs') : fileURLToPath(new URL('../dist/mcp-relay.cjs', import.meta.url));
const child = spawn(process.execPath, [fileURLToPath(new URL('./app-control.mjs', import.meta.url)), '--mode', 'local', '--lms-date', '2026-09-09T12:00:00+09:00', '--profile', profile, '--out', dir, ...(bundle ? ['--app', bundle] : [])], { stdio: ['pipe', 'pipe', 'inherit'] });
const ended = once(child, 'close');
const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
let screen;
const receive = async () => { const l = await lines.next(); assert(!l.done, 'App stopped'); const r = JSON.parse(l.value); if (r.snapshot) screen = r.snapshot; return r; };
const send = (c) => { child.stdin.write(`${JSON.stringify(c)}\n`); return receive(); };
const until = async (what, seen) => { for (let i = 0; i < 90; i++) { await send({ op: 'snapshot' }); if (seen(screen)) return; await send({ op: 'wait', ms: 220 }); } throw new Error(`${what}\n${screen.text}`); };
const click = async (name) => {
  for (let i = 0; i < 6; i++) {
    await send({ op: 'snapshot' });
    const control = screen.controls.find((c) => c.name === name && !c.disabled);
    assert(control, `Missing ${name}: ${screen.controls.map((c) => c.name).join(', ')}`);
    const r = await send({ op: 'click', target: control.id });
    if (r.ok) return;
    assert(r.error?.startsWith('STALE_TARGET'), JSON.stringify(r));
  }
  throw new Error(`Could not click ${name}`);
};

/** A Claude Code session, as far as the relay can tell. */
function session() {
  const p = spawn(runner, [relay, `--profile=${profile}`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
  const answers = createInterface({ input: p.stdout })[Symbol.asyncIterator]();
  let id = 0;
  const ask = async (method, params = {}) => { p.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params })}\n`); return JSON.parse((await answers.next()).value).result; };
  return { ask, call: async (name, args = {}) => { const r = await ask('tools/call', { name, arguments: args }); return { text: r.content[0].text, isError: !!r.isError }; }, end: async () => { p.stdin.end(); await once(p, 'close'); } };
}

try {
  const ready = await receive();
  assert.equal(ready.source, 'lms-lab');
  await until('수집', (s) => s.text.includes('수집 완료'));
  const claude = session();
  assert.equal((await claude.ask('initialize', { protocolVersion: '2025-06-18' })).serverInfo.name, 'yolo-univ');
  assert.match((await claude.call('today')).text, /연결이 꺼져 있습니다/);

  // A new profile: the start card on the first screen has the button.
  await until('시작하기', (s) => s.controls.some((c) => c.name === 'Claude Code에 연결'));
  await send({ op: 'render', name: 'start-card' });
  await click('Claude Code에 연결'); await until('첫 질문', (s) => s.controls.some((c) => c.name === '터미널에서 물어보기'));
  await send({ op: 'render', name: 'start-card-connected' });
  await click('설정'); await click('Claude Code'); await until('연결됨', (s) => s.controls.some((c) => c.name === '연결 해제'));
  // The button put the plugin where Claude Code looks for it; a Claude Code with that folder finds it (no login, no request).
  const claudeHome = join(profile, 'claude-config'), plugin = join(claudeHome, 'skills/yolo-univ');
  const found = await new Promise((resolve) => execFile('claude', ['plugin', 'list'], { env: { ...process.env, CLAUDE_CONFIG_DIR: claudeHome }, cwd: dir }, (error, out) => resolve(error?.code === 'ENOENT' ? undefined : out)));
  const server = JSON.parse(readFileSync(join(plugin, '.mcp.json'), 'utf8')).mcpServers['yolo-univ'];
  assert.deepEqual([realpathSync(server.command), realpathSync(server.args[0])], [realpathSync(runner), realpathSync(relay)]);
  if (found === undefined) console.log('Claude Code is not on this Mac: the plugin was not looked up'); else assert.match(found, /yolo-univ/, found);
  const today = await claude.call('today');
  assert.equal(today.isError, false, today.text);
  const courses = JSON.parse((await claude.call('courses')).text).과목;
  assert(courses.some((c) => c.이름.includes('디지털 논리')) && courses.every((c) => c.주차.length));
  const all = JSON.parse((await claude.call('materials', { course: '디지털 논리 02분반' })).text), files = all.폴더.flatMap((f) => f.파일);
  console.log(all.폴더.map((f) => `${f.path.split('/YOLO UNIV/')[1]}: ${f.파일.map((x) => x.이름).join(', ')}`).join('\n'));
  const pdf = files.find((f) => f.이름.endsWith('.pdf'));
  assert(pdf && readFileSync(pdf.path).subarray(0, 4).toString() === '%PDF');
  const text = await claude.call('read_material', { path: pdf.path, pages: '1' });
  assert.match(text.text, /=== 1쪽 ===\n.*Synthetic LMS material/s);
  assert.match((await claude.call('learning_status', { course: '02분반' })).text, /주차별 항목/);
  assert.match((await claude.call('notices', { course: '02분반' })).text, /합성 공지입니다/);
  assert.equal((await claude.call('read_material', { path: '/etc/hosts' })).isError, true);
  assert.equal((await claude.call('materials', { course: '디지털 논리' })).isError, true, 'two sections share this name');
  const hits = JSON.parse((await claude.call('search', { query: 'truth tables', course: '02분반' })).text);
  assert(hits.찾은_곳.some((f) => f.파일.endsWith('.pdf') && f.내용[0].쪽), JSON.stringify(hits));
  // Files: a note saved, seen in the app, edited in the folder, and a file prepared for handing in.
  const call = async (name, args) => { const r = await claude.call(name, args); assert.equal(r.isError, false, `${name}: ${r.text}`); return r.text; };
  const here = async () => JSON.parse(await call('materials', { course: '02분반' })).폴더.flatMap((f) => f.파일);
  await click('닫기');
  const week = '1주차';
  const note = JSON.parse(await call('save_file', { course: '02분반', week, name: '클로드 정리.md', text: '# 정리 제목\n\n| 입력 | 출력 |\n|---|---|\n| 0 | 1 |\n\n수식 $a+b$' }));
  assert(readFileSync(note.path, 'utf8').startsWith('# 정리 제목'), JSON.stringify(note));
  assert.equal((await claude.call('save_file', { course: '02분반', week, name: '클로드 정리.md', text: '다른 글' })).isError, true, 'never replaced unasked');
  writeFileSync(note.path, '# 고친 제목\n\n**굵게** 고침');
  console.log(await call('save_file', { course: '02분반', path: note.path }));
  await call('add_to_memo', { course: '02분반', week, text: '클로드가 덧붙임' });
  await call('add_to_memo', { course: '02분반', week, text: '한 줄 더' });
  assert.match(readFileSync((await here()).find((f) => f.이름 === '내 메모.md').path, 'utf8'), /클로드가 덧붙임\n\n한 줄 더/);
  await call('my_todo', { action: 'add', text: '합성 할 일', due: '2026-09-12' });
  assert.match(await call('today'), /합성 할 일/);
  await call('my_todo', { action: 'done', text: '합성 할 일' });
  const work = JSON.parse(await call('assignments', { course: '02분반' })).과제;
  console.log(JSON.stringify(work));
  const target = work.find((w) => w.안내);
  assert.match(await call('read_material', { path: target.안내 }), /./);
  const draft = JSON.parse(await call('save_file', { course: '02분반', assignment: target.이름, name: '초안.md', text: '# 답안 초안' }));
  assert.match(await call('prepare_submission', { path: draft.path }), /이대로는 제출할 수 없음/, 'this assignment takes only PDF');
  const ready2 = JSON.parse(await call('save_file', { course: '02분반', assignment: target.이름, path: pdf.path }));
  const renamed = JSON.parse(await call('move_file', { path: ready2.path, name: '20260000_보고서' }));
  assert.match(renamed.path, /20260000_보고서\.pdf$/);
  assert.match(await call('prepare_submission', { path: renamed.path }), /아직 제출하지 않았음/);
  await until('제출 화면', (s) => s.text.includes('20260000_보고서.pdf') && s.controls.some((c) => c.name === '지금 제출' && !c.disabled));
  await send({ op: 'render', name: 'submission-from-claude' });
  assert.match(await call('assignments', { course: '02분반' }), /20260000_보고서\.pdf/);
  await click('취소');
  await click('강의 자료'); await until('주차', (s) => s.controls.some((c) => c.name === '학습 주차'));
  const weeks = screen.controls.find((c) => c.name === '학습 주차');
  await send({ op: 'select', target: weeks.id, value: '0' });
  await until('노트', (s) => s.controls.some((c) => c.name.includes('클로드 정리')));
  await click(screen.controls.find((c) => c.name.includes('클로드 정리')).name);
  await until('노트 본문', (s) => s.text.includes('고친 제목') && !s.text.includes('**굵게**'));
  await send({ op: 'render', name: 'note-from-claude' });
  await click('설정');
  // A recording from Claude Code: Chromium's synthetic tone, never this Mac's microphone.
  await click('닫기');
  const started = await claude.call('recording_start', { course: '02분반' });
  assert.equal(started.isError, false, started.text);
  await until('녹음 표시', (s) => /(^|\s)녹음 중(\s|$)/.test(s.text));
  await send({ op: 'render', name: 'recording-from-claude' });
  let status;
  for (let i = 0; i < 40; i++) { status = JSON.parse((await claude.call('recording_status')).text); if (parseInt(status.녹음.저장된_길이) >= 4) break; await send({ op: 'wait', ms: 300 }); }
  assert(parseInt(status.녹음.저장된_길이) >= 4, JSON.stringify(status));
  assert.equal((await claude.call('recording_start', { course: '03분반' })).isError, true, 'one recording at a time');
  const stopped = await claude.call('recording_stop');
  assert.equal(stopped.isError, false, stopped.text);
  await until('녹음 표시 사라짐', (s) => !/(^|\s)녹음 중(\s|$)/.test(s.text));
  await click('설정'); await click('Claude Code');
  console.log(started.text, stopped.text, (await claude.call('recording_status', { course: '02분반' })).text);
  assert.match((await claude.call('collect_now')).text, /새로 읽었습니다/);
  await until('사용 중', (s) => s.text.includes('1곳에서 사용 중'));
  await send({ op: 'render', name: 'claude-code-settings' });
  console.log(today.text.slice(0, 1800));

  if (questions.length) {
    // The plugin as the button wrote it. Only its reading tools are allowed by its own flows; --allow adds the others.
    console.log(execFileSync('claude', ['plugin', 'validate', plugin], { encoding: 'utf8' }));
    // Only this server, under the name the plugin gives it: never the connectors of the account on this Mac.
    const config = join(dir, 'mcp.json');
    writeFileSync(config, JSON.stringify({ mcpServers: { 'plugin_yolo-univ_yolo-univ': JSON.parse(readFileSync(join(plugin, '.mcp.json'), 'utf8')).mcpServers['yolo-univ'] } }));
    // A flow asks once to be used; after that only its reading tools need no question. --allow answers the others too.
    const allow = ['Read', 'Skill(yolo-univ:*)', ...(process.argv.includes('--allow') ? ['mcp__plugin_yolo-univ_yolo-univ'] : [])].join(',');
    const asked = (question) => new Promise((resolve, reject) => execFile('claude', ['-p', question, '--plugin-dir', plugin, '--mcp-config', config, '--strict-mcp-config', '--setting-sources', '', '--allowedTools', allow, '--add-dir', join(profile, 'YOLO UNIV'), '--output-format', 'stream-json', '--verbose'],
      { cwd: dir, timeout: 280_000, maxBuffer: 64 * 1024 * 1024 }, (error, said) => error && !said ? reject(error) : resolve(said)).stdin.end());
    // At the same time: they share the app, as several Claude Code sessions do.
    const answers = await Promise.all(questions.map(asked));
    for (const [n, said] of answers.entries()) {
      console.log(`\n== Claude Code: ${questions[n]} ==`);
      for (const line of said.trim().split('\n')) {
        const m = JSON.parse(line);
        for (const c of m.message?.content ?? []) if (c.type === 'tool_use') console.log('→', c.name.replace('mcp__plugin_yolo-univ_yolo-univ__', ''), JSON.stringify(c.input).slice(0, 160)); else if (c.type === 'tool_result' && c.is_error) console.log('  ✗', JSON.stringify(c.content).slice(0, 200));
        if (m.type === 'result') console.log(`\n${m.result}`);
      }
    }
  }

  await click('연결 해제'); await until('해제 확인', (s) => s.text.includes('연결을 해제할까요?'));
  await send({ op: 'render', name: 'disconnect' });
  await send({ op: 'click', target: screen.controls.findLast((c) => c.name === '연결 해제').id });
  await until('해제됨', (s) => s.controls.some((c) => c.name === 'Claude Code에 연결'));
  assert(!existsSync(plugin), 'The plugin stayed in Claude Code after disconnecting');
  assert.match((await claude.call('today')).text, /연결이 꺼져 있습니다/);
  await claude.end();
  await send({ op: 'stop' });
  assert.equal((await ended)[0], 0);
  console.log(`PASS: local MCP with the synthetic LMS\n${dir}`);
} catch (error) { child.kill('SIGTERM'); await ended; throw error; }
