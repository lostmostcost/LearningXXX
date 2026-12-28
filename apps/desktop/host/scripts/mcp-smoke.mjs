/**
 * The local MCP connection against the real app with the synthetic LMS:
 * switched on in the settings with visible controls, then used the way Claude
 * Code uses it (the relay as a stdio server, run by this Electron as Node).
 * `--claude "질문"` also asks the Claude Code installed on this Mac, with only
 * this server and its tools allowed; that uses the student's own plan.
 */
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const electron = createRequire(import.meta.url)('electron');
const question = process.argv.includes('--claude') ? process.argv[process.argv.indexOf('--claude') + 1] : undefined;
const dir = mkdtempSync(join(tmpdir(), 'lx-mcp-')), profile = join(dir, 'profile');
const relay = fileURLToPath(new URL('../dist/mcp-relay.cjs', import.meta.url));
const child = spawn(process.execPath, [fileURLToPath(new URL('./app-control.mjs', import.meta.url)), '--mode', 'local', '--lms-date', '2026-09-09T12:00:00+09:00', '--profile', profile, '--out', dir], { stdio: ['pipe', 'pipe', 'inherit'] });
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
  const p = spawn(electron, [relay, `--profile=${profile}`], { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: ['pipe', 'pipe', 'inherit'] });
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

  await click('설정'); await click('Claude Code'); await until('설정 화면', (s) => s.controls.some((c) => c.name === '연결 켜기'));
  await click('연결 켜기'); await until('켜짐', (s) => s.controls.some((c) => c.name === '연결 끄기'));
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

  if (question) {
    const config = join(dir, 'mcp.json');
    writeFileSync(config, JSON.stringify({ mcpServers: { 'yolo-univ': { command: electron, args: [relay, `--profile=${profile}`], env: { ELECTRON_RUN_AS_NODE: '1' } } } }));
    console.log(`\n== Claude Code ==\n${execFileSync('claude', ['-p', question, '--mcp-config', config, '--strict-mcp-config', '--allowedTools', 'mcp__yolo-univ,Read', '--add-dir', join(profile, 'YOLO UNIV'), '--output-format', 'text'], { cwd: dir, encoding: 'utf8', timeout: 150_000 })}`);
  }

  await click('연결 끄기'); await until('꺼짐', (s) => s.controls.some((c) => c.name === '연결 켜기'));
  assert.match((await claude.call('today')).text, /연결이 꺼져 있습니다/);
  await claude.end();
  await send({ op: 'stop' });
  assert.equal((await ended)[0], 0);
  console.log(`PASS: local MCP with the synthetic LMS\n${dir}`);
} catch (error) { child.kill('SIGTERM'); await ended; throw error; }
