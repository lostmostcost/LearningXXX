import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { makeSyntheticPdf } from '../../ui/src/synthetic-pdf.ts';

export const LAB_CANVAS = 'khcanvas.khu.ac.kr';
export const LAB_COMMONS = 'commons.khu.ac.kr';
export const LAB_SSO = 'e-campus.khu.ac.kr';
const SYLLABUS = 'sugang.khu.ac.kr';
const STORAGE = 'khu-cms-object.cdn.gov-ntruss.com';
export const LAB_HOSTS = new Set([LAB_CANVAS, LAB_COMMONS, LAB_SSO, STORAGE, SYLLABUS]);
export const LAB_TOKEN = 'synthetic-canvas-token';
export const LAB_LOGIN = { id: 'test-student', password: 'test-password' };
const canvas = `https://${LAB_CANVAS}`;
const commons = `https://${LAB_COMMONS}`;
const assetHost = `https://${STORAGE}`;
const start = '2026-09-01T00:00:00Z';
const open = '2026-09-07T00:00:00Z';
const due = '2026-09-14T14:59:00Z';
const lock = '2026-09-21T14:59:00Z';
const pdf = makeSyntheticPdf({ pages: ['Synthetic LMS material', 'Boolean algebra and truth tables'] });
const course = { id: 1001, name: '실습 학기 · 디지털 논리 02분반', enrollment_term_id: 77 };
const seminar = { id: 1002, name: '실습 학기 · 디지털 논리 (03분반)', enrollment_term_id: 77 };
type LabState = { views: string[]; uploadSlot: number; uploaded: number; attempts: number; submittedAt: string | null };

function send(res: ServerResponse, body: object | string | Uint8Array, type = 'application/json', status = 200, extra = {}) {
  const content = typeof body === 'string' || body instanceof Uint8Array ? body : JSON.stringify(body);
  res.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(content), 'Cache-Control': 'no-store', ...extra });
  res.end(content);
}
const redirect = (res: ServerResponse, location: string) => send(res, '', 'text/plain', 302, { Location: location });

async function body(req: IncomingMessage, max: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > max) throw new Error('Synthetic request exceeds size limit');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, length);
}

export async function startLmsLab({ now, video, statePath }: { now: () => Date; video: Uint8Array; statePath?: string }) {
  const key = randomUUID();
  const saved = statePath ? await readFile(statePath, 'utf8').catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
    return undefined;
  }) : undefined;
  const state: LabState = saved ? JSON.parse(saved) : { views: [], uploadSlot: 0, uploaded: 0, attempts: 0, submittedAt: null };
  let saving = Promise.resolve();
  const persist = () => {
    if (!statePath) return Promise.resolve();
    const snapshot = JSON.stringify(state);
    const write = saving.catch(() => {}).then(async () => {
      await writeFile(statePath + '.tmp', snapshot, { mode: 0o600 });
      await rename(statePath + '.tmp', statePath);
    });
    saving = write;
    return write;
  };

  const route = async (req: IncomingMessage, res: ServerResponse) => {
    const host = String(req.headers['x-lab-host']);
    if (req.headers['x-lab-key'] !== key || !LAB_HOSTS.has(host)) return send(res, {}, 'application/json', 403);
    const url = new URL(req.url ?? '/', `https://${host}`);
    const path = url.pathname;
    const method = req.method;
    const at = now().toISOString();
    const opened = at >= open;
    const done = state.views.includes('11');
    const submission = state.attempts ? {
      workflow_state: 'submitted', attempt: state.attempts, submitted_at: state.submittedAt,
      late: (state.submittedAt ?? '') > due, attachments: [{ display_name: '실습-과제.pdf' }],
    } : { workflow_state: 'unsubmitted' };
    const assignment = {
      id: 7001, name: '진리표 과제', description: '<p>진리표를 PDF로 제출하세요.</p>',
      html_url: `${canvas}/courses/1001/assignments/7001`, updated_at: start,
      unlock_at: open, due_at: due, lock_at: lock, locked_for_user: at >= lock,
      submission_types: ['online_upload'], allowed_extensions: ['pdf'], allowed_attempts: 3, points_possible: 10, submission,
    };
    const attachment = { id: 9001, display_name: '실습 자료.pdf', filename: 'lab.pdf', 'content-type': 'application/pdf',
      size: pdf.byteLength, url: `${canvas}/files/9001/download`, updated_at: start, modified_at: start };
    const json = (value: object, status?: number) => send(res, value, 'application/json', status);
    const html = (value: string, status?: number) => send(res, `<!doctype html><meta charset=utf-8><title>합성 LMS</title>${value}`, 'text/html; charset=utf-8', status);

    if (host === LAB_SSO) {
      if (path === '/xn-sso/login.php') return send(res, '<form method="post" action="/xn-sso/gw-cb.php"><input type="hidden" name="csrf_token" value="lab-csrf"><label>합성 아이디 <input name="login_user_id"></label><label>합성 비밀번호 <input name="login_user_password" type="password"></label><button>로그인</button></form>', 'text/html; charset=utf-8', 200,
        { 'Set-Cookie': 'xn_sso_csrf_token_for_this_login=lab-csrf; Path=/; Secure' });
      if (path === '/xn-sso/gw-cb.php' && method === 'POST') {
        const form = new URLSearchParams((await body(req, 8192)).toString());
        return form.get('login_user_id') === LAB_LOGIN.id && form.get('login_user_password') === LAB_LOGIN.password && form.get('csrf_token') === 'lab-csrf'
          ? html(`<iframe src="${canvas}/learningx/login/from_cc?result=synthetic"></iframe>`) : html('로그인 오류', 401);
      }
    }
    if (host === LAB_COMMONS) {
      const media = /^(?:\/CommonsCore2\/v2\/contents\/|\/em\/|\/dl\/)(lab-doc|lab-film)$/.exec(path)?.[1];
      if (media && path.startsWith('/CommonsCore2/')) return json({ result: { download_url: media === 'lab-film' ? null : '/dl/lab-doc', extension: media === 'lab-film' ? 'mp4' : 'pdf' } });
      if (path === '/viewer/ssplayer/uniplayer_support/content.php' && url.searchParams.get('content_id') === 'lab-film') {
        return send(res, `<content><content_playing_info><main_media><desktop><html5><method>progressive</method><media_uri>${assetHost}/media/lab.mp4</media_uri></html5></desktop></main_media></content_playing_info></content>`, 'application/xml');
      }
      if (path === '/dl/lab-doc') return send(res, pdf, 'application/pdf');
      if (path === '/em/lab-doc') return html('<h1>실습 자료 뷰어</h1>');
      if (path === '/em/lab-film') return html(`<video src="${assetHost}/media/lab.mp4" controls preload="auto"></video>
        <button class="vc-front-screen-play-btn">재생</button>
        ${[1, 1.25, 1.5, 2].map(rate => `<button class="vc-pctrl-playback-rate-btn" id="vc-pctrl-playback-rate-${rate * 10}">${rate}</button>`).join('')}
        <script>const v = document.querySelector('video');
        document.querySelector('.vc-front-screen-play-btn').onclick = () => v.play();
        for (const button of document.querySelectorAll('.vc-pctrl-playback-rate-btn')) button.onclick = () => { v.playbackRate = Number(button.textContent); };
        v.onended = () => parent.postMessage('lab-film-complete', '${canvas}');</script>`);
    }
    if (host === STORAGE) {
      if (path === '/files/lab.pdf') return send(res, pdf, 'application/pdf');
      if (path === '/media/lab.mp4') {
        const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range ?? '');
        if (!range) return send(res, video, 'video/mp4', 200, { 'Accept-Ranges': 'bytes' });
        const first = Number(range[1]), last = Math.min(range[2] ? Number(range[2]) : video.length - 1, video.length - 1);
        if (first > last) return send(res, '', 'text/plain', 416, { 'Content-Range': `bytes */${video.length}` });
        return send(res, video.subarray(first, last + 1), 'video/mp4', 206, { 'Content-Range': `bytes ${first}-${last}/${video.length}` });
      }
      if (/^\/upload\/\d+$/.test(path) && method === 'POST') {
        const id = Number(path.split('/').at(-1));
        if (id !== state.uploadSlot || !(await body(req, 10 * 1024 * 1024)).length) return json({}, 400);
        state.uploaded = id;
        await persist();
        return redirect(res, `${canvas}/api/v1/files/${id}`);
      }
    }
    if (host === SYLLABUS && /^\/lab\/100[12]$/.test(path)) return html(`<h2>실습 강의계획서</h2>
      <p>담당 교수: ${path.endsWith('1001') ? '합성 교수' : '03분반 담당 교수'}</p><p>강의시간: ${path.endsWith('1001') ? '수 12:00–13:15' : '목 10:30–11:45'} 합성관 101호</p>
      <h3>평가</h3><p>과제와 퀴즈로 학습 내용을 확인합니다.</p>`);
    if (host !== LAB_CANVAS) return json({ error: 'Unsupported synthetic route' }, 404);
    if (path === '/learningx/login/from_cc' && url.searchParams.get('result') === 'synthetic') {
      return send(res, '합성 로그인 완료', 'text/html; charset=utf-8', 200, {
        'Set-Cookie': [`xn_api_token=${LAB_TOKEN}; Path=/; Secure`, '_csrf_token=lab-csrf; Path=/; Secure'],
      });
    }
    const authorized = req.headers.authorization === `Bearer ${LAB_TOKEN}` || req.headers.cookie?.split(/;\s*/).includes(`xn_api_token=${LAB_TOKEN}`);
    if (!authorized) {
      if (path.startsWith('/courses/')) return redirect(res, `https://${LAB_SSO}/xn-sso/login.php`);
      return json({ message: '합성 로그인이 필요합니다.' }, 401);
    }
    if (path === '/api/v1/users/self') return json({ id: 42, name: '합성 학생' });
    if (path === '/api/v1/courses') {
      if (url.searchParams.get('page') === '2') return json([seminar]);
      return send(res, [course], 'application/json', 200, { Link: `<${canvas}/api/v1/courses?page=2>; rel="next"` });
    }
    if (path === '/files/9001/download') return redirect(res, `${assetHost}/files/lab.pdf`);
    if (path === `/api/v1/files/${state.uploaded}` && state.uploaded) return json({ id: state.uploaded });
    const match = /^\/api\/v1\/courses\/(1001|1002)(.*)$/.exec(path);
    if (match) {
      const [, id, rest] = match;
      const primary = id === '1001';
      if (!rest) return json({ ...(primary ? course : seminar), syllabus_body: `<a href="https://${SYLLABUS}/lab/${id}">학교 강의계획서</a>` });
      if (rest === '/modules') return json([{ id: 501, name: '1주차', position: 1 }, { id: 502, name: '2주차', position: 2 }]);
      if (rest === '/modules/501/items') return json([{ id: 11, type: 'File', content_id: 9001 }]);
      if (rest === '/modules/502/items') return json(primary ? [{ id: 12, type: 'Assignment', content_id: 7001 }, { id: 13, type: 'Quiz', content_id: 8001 }] : []);
      if (rest === '/files/9001') return json(attachment);
      if (rest === '/discussion_topics') return json(opened ? [{ id: 6001, title: '실습 공지', message: '<p>합성 공지입니다.</p>', posted_at: open, attachments: [attachment] }] : []);
      if (rest === '/assignments') return json(primary ? [assignment, { id: 7002, name: '확인 퀴즈', quiz_id: 8001, due_at: due, updated_at: start }] : []);
      if (rest === '/quizzes') return json(primary ? [{ id: 8001, title: '확인 퀴즈', unlock_at: open, due_at: due, lock_at: lock }] : []);
      if (rest === '/enrollments') return json([{ user_id: 42, type: 'StudentEnrollment', grades: { current_score: state.attempts ? 100 : null } }]);
      if (primary && rest === '/assignments/7001' && method === 'GET') return json(assignment);
      if (primary && rest.startsWith('/assignments/7001/submissions') && method === 'POST') {
        if (!opened || at >= lock || state.attempts >= assignment.allowed_attempts) return json({}, 403);
        const input = new URLSearchParams((await body(req, 8192)).toString());
        if (rest.endsWith('/self/files')) {
          if (!input.get('name')?.endsWith('.pdf')) return json({}, 422);
          state.uploadSlot += 1;
          await persist();
          return json({ upload_url: `${assetHost}/upload/${state.uploadSlot}`, upload_params: { purpose: 'fixture' } });
        }
        if (input.get('submission[file_ids][]') !== String(state.uploaded) || !state.uploaded) return json({}, 422);
        state.attempts += 1; state.submittedAt = at;
        await persist();
        return json(submission);
      }
    }
    if (path === '/learningx/api/v1/courses/1001/modules') {
      return json([{ module_id: 501, title: '1주차', module_items: [{
        module_item_id: 11, content_type: 'attendance_item', title: 'Commons 실습 PDF', completed: done,
        url: `${canvas}/courses/1001/modules/items/11`,
        content_data: { opened: true, item_content_data: { content_id: 'lab-doc', content_type: 'pdf', last_updated_date: start } },
      }] }, { module_id: 502, title: '2주차', module_items: [{
        module_item_id: 14, content_id: 141, title: '실습 온라인 강의', content_type: 'attendance_item', completed: state.views.includes('14'),
        attendance_status: state.views.includes('14') ? 'attendance' : at > due ? 'absent' : 'none',
        content_data: { opened, use_attendance: true, lecture_period_status: !opened ? 'not_open' : at > due ? 'late_after' : 'open', unlock_at: open, due_at: due, lock_at: lock,
          item_content_data: { content_id: 'lab-film', content_type: 'movie', duration: 8, progress_support: true } },
      }] }]);
    }
    if (path === '/learningx/api/v1/courses/1002/modules') return json([]);
    if (path === '/learningx/api/v1/courses/1001/attendance_items/141') return json({ attendance_data: { progress: state.views.includes('14') ? 8 : 0 } });
    const progress = /^\/learningx\/api\/v1\/courses\/1001\/sections\/1\/components\/(11|14)\/progress\/forceSubmit$/.exec(path);
    if (progress && method === 'POST') {
      if (progress[1] === '14' && (!opened || at >= lock)) return json({}, 403);
      if (!state.views.includes(progress[1]!)) { state.views.push(progress[1]!); await persist(); }
      return json({ completed: true });
    }
    if (/^\/courses\/(1001|1002)\/modules\/items\/11$/.test(path)) {
      return html('<h1>실습 자료</h1><script>fetch("/learningx/api/v1/courses/1001/sections/1/components/11/progress/forceSubmit",{method:"POST"})</script>');
    }
    if (path === '/courses/1001/modules/items/14') return html(`<iframe src="/learningx/lti/lecture_attendance/141"></iframe>`);
    if (path === '/learningx/lti/lecture_attendance/141') return html(`<iframe src="${commons}/em/lab-film"></iframe>
      <button class="xnvc-progress-info-refresh_button">학습 상태 확인</button>
      <div class="xnvc-progress-info-container"><span class="xnvc-progress-info-text report-time"></span> <span class="xnvc-progress-info-text report-status"></span></div>
      <script>const refresh = async () => {
        const data = await (await fetch('/learningx/api/v1/courses/1001/attendance_items/141')).json();
        document.querySelector('.report-time').textContent = data.attendance_data.progress ? '학습 진행 상태: 8초(100%)' : '학습 진행 상태: 0초(0%)';
        document.querySelector('.report-status').textContent = data.attendance_data.progress ? '완료' : '미완료';
      };
      document.querySelector('button').onclick = refresh;
      addEventListener('message', async (event) => {
        if (event.origin === '${commons}' && event.data === 'lab-film-complete') {
          await fetch('/learningx/api/v1/courses/1001/sections/1/components/14/progress/forceSubmit', {method:'POST'}); await refresh();
        }
      }); refresh();</script>`);
    if (/^\/courses\/1001\/(quizzes\/8001|assignments\/7001)$/.test(path)) return html('<h1>합성 평가</h1>');
    return json({ error: 'Unsupported synthetic route' }, 404);
  };

  const server = createServer((req, res) => {
    void route(req, res).catch(() => {
      if (res.headersSent) res.destroy();
      else send(res, { error: 'Synthetic request failed' }, 'application/json', 500);
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => { server.off('error', reject); resolve(); });
  });
  server.unref();
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('LMS fixture address missing');
  return { origin: `http://127.0.0.1:${address.port}`, key, close: () => { server.closeAllConnections(); server.close(); } };
}
