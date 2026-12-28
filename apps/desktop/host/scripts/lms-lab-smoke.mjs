/** Uses the public debug CLI and visible controls on the real renderer. */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'learningxxx-lms-lab-'));
const profile = join(dir, 'profile');
const driver = fileURLToPath(new URL('./app-control.mjs', import.meta.url));

async function visit(date, run, auth = 'signed-in') {
  const child = spawn(process.execPath, [driver, '--mode', 'local', '--lms-date', date,
    '--profile', profile, '--out', dir, '--lms-auth', auth], { stdio: ['pipe', 'pipe', 'inherit'] });
  const ended = once(child, 'close');
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let screenshot;
  const receive = async () => {
    const line = await lines.next();
    assert(!line.done, 'App stopped before responding');
    const result = JSON.parse(line.value);
    if (result.snapshot) screenshot = result.snapshot;
    return result;
  };
  const send = (command) => { child.stdin.write(JSON.stringify(command) + '\n'); return receive(); };
  const cmd = async (command) => {
    const result = await send(command);
    assert.equal(result.ok, true, JSON.stringify(result));
    return result;
  };
  const until = async predicate => {
    for (let t = 0; t < 70; t++) {
      if (predicate(screenshot)) return screenshot;
      await cmd({ op: 'wait', ms: 220 });
    }
    throw new Error(screenshot.text);
  };
  const find = (name, context) => {
    const control = screenshot.controls.find(c => (typeof name === 'string' ? c.name === name : name.test(c.name)) && (!context || c.context === context));
    assert(control, `Missing visible control ${name}\n${screenshot.controls.map(c => c.name).join(', ')}`);
    return control;
  };
  // The screen moved on between reading it and acting: nothing was done, so look again. Any other refusal fails the run.
  const act = async (pick, command) => {
    for (let i = 0; ; i++) {
      await cmd({ op: 'snapshot' });
      const result = await send({ ...command, target: pick().id });
      if (result.ok || i === 4 || !result.error?.startsWith('STALE_TARGET')) return assert.equal(result.ok, true, JSON.stringify(result));
    }
  };
  const click = (name, context) => act(() => find(name, context), { op: 'click' });
  const select = (name, value) => act(() => find(name), { op: 'select', value });
  const fill = (name, text) => act(() => find(name), { op: 'fill', text });
  const scroll = (name, dy) => act(() => find(name), { op: 'scroll', dy });
  try {
    const ready = await receive();
    assert.equal(ready.flow, 'debug');
    assert.equal(ready.source, 'lms-lab');
    assert.equal(ready.labDate, date);
    await run({ cmd, until, click, select, fill, scroll });
    await cmd({ op: 'stop' });
    assert.equal((await ended)[0], 0);
  } catch (error) {
    child.kill('SIGTERM');
    await ended;
    throw error;
  }
}

/** 나의 할 일 is below the getting-started card on the home screen. */
async function toOwnTasks({ until, cmd, scroll }) {
  await until(s => s.text.includes('시간표 확인') && /(지금|다음) 수업/.test(s.text));
  for (let i = 0; i < 6; i++) {
    const { snapshot } = await cmd({ op: 'snapshot' });
    if (snapshot.controls.some(c => c.name === '새 할 일' && !c.disabled)) break;
    await scroll('오늘 화면', 400);
  }
  await until(s => s.controls.some(c => c.name === '새 할 일' && !c.disabled));
}

await visit('2026-09-04T12:00:00+09:00', async ({ until, click, fill, scroll, cmd }) => {
  await until(s => s.text.includes('수집 완료'));
  await toOwnTasks({ until, cmd, scroll });
  await fill('새 할 일', '실습 교재 사기');
  await click('할 일 추가');
  await until(s => s.controls.some(c => c.name === '할 일 삭제'));
  await click('실습 교재 사기');
  await click('내 과목', '학기 탐색');
  await until(s => s.controls.some(c => /^실습 학기 · 디지털 논리\s+02분반$/.test(c.name)) &&
    s.controls.some(c => /^실습 학기 · 디지털 논리\s+03분반$/.test(c.name)));
  await cmd({ op: 'render', name: 'section-cards' });
  await click(/^실습 학기 · 디지털 논리\s+03분반$/);
  await click('강의 정보', '과목 활동');
  await until(s => s.text.includes('03분반 담당 교수'));
  await cmd({ op: 'render', name: 'section-heading' });
  await click('내 과목', '학기 탐색');
  await click(/^실습 학기 · 디지털 논리\s+02분반$/);
  await click('공지', '과목 활동');
  assert(!(await cmd({ op: 'snapshot' })).snapshot.text.includes('실습 공지'));
  await cmd({ op: 'render', name: 'before-opening' });
});

await visit('2026-09-09T12:00:00+09:00', async ({ until, click, select, scroll, cmd }) => {
  await until(s => s.text.includes('수집 완료'));
  await toOwnTasks({ until, cmd, scroll });
  // 나의 할 일 is one of the app's records: still there, and still done, after a restart.
  await until(s => s.controls.some(c => c.name.startsWith('실습 교재 사기') && c.checked !== false));
  await cmd({ op: 'render', name: 'own-tasks-after-restart' });
  await click('자료 수집');
  await until(s => s.text.includes('수집 완료'));
  await click('일정', '학기 탐색');
  await until(s => s.controls.some(c => c.name.includes('수요일 12:00–13:15')) &&
    s.controls.some(c => c.name.includes('목요일 10:30–11:45')));
  await cmd({ op: 'render', name: 'weekly-timetable' });
  await click(/02분반.*수요일 12:00–13:15/);
  await until(s => s.controls.some(c => c.name === '학습 주차'));
  await click('일정', '학기 탐색');
  await cmd({ op: 'resize', width: 700, height: 640 });
  await until(s => s.controls.some(c => c.name.includes('수요일 12:00–13:15')));
  const { snapshot: schedule } = await cmd({ op: 'render', name: 'weekly-timetable-narrow' });
  if (!schedule.controls.some(c => c.context === '온라인 강의' && c.name.startsWith('실습 온라인 강의'))) {
    const page = schedule.controls.find(c => c.name === '일정 화면');
    assert(page);
    await cmd({ op: 'scroll', target: page.id, dy: 450 });
  }
  await until(s => s.controls.some(c => c.context === '온라인 강의' && c.name.startsWith('실습 온라인 강의')));
  await cmd({ op: 'render', name: 'scheduled-online-lecture' });
  await click(/^실습 온라인 강의/, '온라인 강의');
  await until(s => s.controls.some(c => c.name === '학습 주차' && c.value === '1') &&
    s.controls.some(c => c.name.startsWith('동영상 강의 실습 온라인 강의')));
  await cmd({ op: 'resize', width: 1280, height: 800 });
  await click('내 과목', '학기 탐색');
  await click(/^실습 학기 · 디지털 논리\s+02분반$/);
  await click('강의 정보', '과목 활동');
  await until(s => s.text.includes('합성 교수'));
  await click('공지', '과목 활동');
  await click('실습 공지');
  await until(s => s.text.includes('합성 공지입니다.'));
  await click('강의 자료', '과목 활동');
  await select('학습 주차', '0');
  await click(/^Commons 실습 PDF.*미완료$/);
  await until(s => s.controls.some(c => c.ready && c.selectableText?.includes('Synthetic LMS material')) && s.controls.some(c => /^Commons 실습 PDF.* 완료$/.test(c.name)));
  await cmd({ op: 'render', name: 'collected-pdf' });
  await select('학습 주차', '1');
  await click(/동영상 강의 실습 온라인 강의.*원본 받기$/);
  await until(s => s.controls.some(c => c.name.endsWith('보관한 영상 재생')));
  await cmd({ op: 'render', name: 'downloaded-video' });
  await click('일괄 작업', '학기 탐색');
  await until(s => s.controls.some(c => c.name === '이어 보기' && !c.disabled));
  await click('백그라운드 재생');
  await click('이어 보기');
  await until(s => s.controls.some(c => c.name === '확인하고 시작' && !c.disabled));
  await click('확인하고 시작');
  await until(s => s.text.includes('모두 재생했습니다.'));
  await cmd({ op: 'render', name: 'lecture-completed' });
});

/** A draft and an explanation video as an earlier version of the app left them on disk. */
function leaveOldResults() {
  const data = join(realpathSync(profile), 'data'), courses = join(data, 'library/courses');
  const manifest = readdirSync(courses).map(id => JSON.parse(readFileSync(join(courses, id, 'current.json'), 'utf8'))).find(m => m.items.some(i => i.resource.title === '진리표 과제'));
  const sha = text => createHash('sha256').update(text).digest('hex');
  const { id: courseId, accountKey: account } = manifest.course, assignmentId = manifest.items.find(i => i.resource.title === '진리표 과제').resource.id;
  const key = sha(`${account}\n${courseId}\n${assignmentId}`), draft = '55555555-5555-4555-8555-555555555551', video = '55555555-5555-4555-8555-555555555552';
  const html = '<!doctype html><html lang="ko"><meta charset="utf-8"><body><h1>예전 버전에서 만든 합성 초안</h1><p>진리표 답안입니다.</p></body></html>';
  mkdirSync(join(data, 'assignment-workspaces', key), { recursive: true });
  writeFileSync(join(data, 'assignment-workspaces', key, `${draft}.html`), html);
  writeFileSync(join(data, 'assignment-workspaces', `${key}.json`), JSON.stringify({ account, courseId, assignmentId, sessionId: draft, past: [], error: '', versions: [{ id: draft, createdAt: '2026-09-10T03:00:00.000Z', hash: sha(html), pdf: false }] }));
  const directory = join(data, 'artifact-workflows/outputs', sha(account), sha(courseId), video);
  mkdirSync(directory, { recursive: true }); mkdirSync(join(data, 'artifact-workflows/index'), { recursive: true });
  writeFileSync(join(directory, 'explanation.mp4'), 'synthetic video');
  writeFileSync(join(data, 'artifact-workflows/index', `${video}.json`), JSON.stringify({ id: video, scope: { courseId, kind: 'video', weekId: manifest.weeks[0].id }, createdAt: '2026-09-10T03:00:00.000Z', phase: 'completed', error: '', account, directory,
    plan: { title: '진리표 읽기' }, files: ['mp4'], paths: { mp4: { relative: 'explanation.mp4', sha256: sha('synthetic video') } } }));
  // A conversation held in the app, a file it made, and its read-only copy of the course material.
  const chat = '55555555-5555-4555-8555-555555555553', folder = join(data, 'native-sessions', chat), copy = join(data, 'course-workspaces', chat, '01 1주차');
  mkdirSync(folder, { recursive: true }); mkdirSync(copy, { recursive: true });
  writeFileSync(join(data, 'app-state.json'), JSON.stringify({ schemaVersion: 1, sessions: [{ appSessionId: chat, mode: 'course', engine: 'chat', courseId, workspaceKey: `native-sessions/${chat}`, title: '진리표 질문', createdAt: '2026-09-10T03:00:00Z', lastUsedAt: '2026-09-10T04:00:00Z', status: 'idle' }] }));
  writeFileSync(join(folder, '회로 정리.md'), '# 진리표 요약\n\n두 입력이 모두 1이면 AND 출력은 1입니다.');
  writeFileSync(join(folder, '.chat-ui.json'), JSON.stringify({ messages: [{ id: 'a', role: 'user', text: '진리표가 뭐야?', tools: [] }, { id: 'b', role: 'assistant', text: '**진리표**는 입력과 출력을 모두 적은 표입니다.', tools: [] }] }));
  writeFileSync(join(copy, '강의.pdf'), Buffer.alloc(3_000_000)); chmodSync(join(copy, '강의.pdf'), 0o400); chmodSync(copy, 0o500);
}
leaveOldResults();

await visit('2026-09-23T12:00:00+09:00', async ({ until, click, select, cmd }) => {
  await until(s => s.text.includes('수집 완료'));
  await click('일정', '학기 탐색');
  await until(s => s.text.includes('디지털 논리 (02분반)') && s.text.includes('디지털 논리 (03분반)'));
  await click(/^마감 지난 과제/);
  await until(s => s.text.includes('진리표 과제') && /마감 (지남|지난)|기한 지남/.test(s.text));
  await cmd({ op: 'render', name: 'after-deadline' });
  await click(/^진리표 과제.*02분반/);
  await click('전에 만든 초안');
  await until(s => s.controls.some(c => c.name === '초안 판'));
  await cmd({ op: 'wait', ms: 600 });
  await cmd({ op: 'render', name: 'old-draft' });
  await click(/^과제 파일함/);
  await until(s => s.text.includes('과제 초안 (HTML)'));
  await cmd({ op: 'render', name: 'old-draft-in-files' });
  await click('제출·예약');
  await until(s => /제출 대상 과목 · 실습 학기 · 디지털 논리 \(02분반\)/.test(s.text.replace(/\s+/g, ' ')));
  await cmd({ op: 'render', name: 'submission-section' });
  await click('강의 자료', '과목 활동');
  await select('학습 주차', '0');
  await until(s => s.controls.some(c => c.name === '전에 만든 설명 영상 열기 · 진리표 읽기'));
  await cmd({ op: 'render', name: 'old-video' });
  await click('설정');
  await click('Claude Code', '설정 항목');
  await until(s => s.controls.some(c => c.name === '전에 하던 대화 보기'));
  await click('전에 하던 대화 보기');
  await until(s => s.text.includes('입력과 출력을 모두 적은 표입니다.') && s.controls.some(c => c.name === '미리보기'));
  await click('미리보기');
  await until(s => s.text.includes('두 입력이 모두 1이면 AND 출력은 1입니다.'));
  await cmd({ op: 'render', name: 'old-conversation' });
  await click('대화 닫기');
  await click('저장공간');
  await until(s => s.controls.some(c => c.name === '자료 사본 지우기'));
  await cmd({ op: 'render', name: 'old-copies' });
  await click('자료 사본 지우기');
  await until(s => s.text.includes('앱 안 채팅이 쓰던 자료 사본을 지울까요?'));
  await click('자료 사본 지우기');
  await until(s => s.text.includes('사본을 지워'));
});

await visit('2026-09-24T12:00:00+09:00', async ({ until, click, fill, cmd }) => {
  await until(s => s.controls.some(c => c.name === '자료 수집'));
  await click('자료 수집');
  await until(s => s.text.includes('NATIVE_REQUIRED'));
  await click('설정');
  await fill('아이디(학번)', 'test-student');
  await fill('비밀번호', 'test-password');
  await click('확인 후 저장');
  await until(s => s.text.includes('학교 로그인을 확인하고 저장했습니다.'));
  await click('닫기');
  await click('자료 수집');
  await until(s => s.text.includes('수집 완료'));
  await cmd({ op: 'render', name: 'after-login' });
}, 'signed-out');
console.log(JSON.stringify({ ok: true, flow: 'debug', screenshots: dir }));
