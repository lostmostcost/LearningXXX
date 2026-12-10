import { test } from 'node:test';
import assert from 'node:assert/strict';
import { CanvasClient, LearningXClient, listActiveCourses, createCommonsVideoResolver, KHU_COMMONS_MEDIA_ORIGINS } from '@learningxxx/collector';
import { readAssignment, submitFile, cannotSubmit } from '../src/assignment-submit.ts';
import type { CanvasHttp } from '../src/assignment-submit.ts';
import { LAB_CANVAS, LAB_TOKEN, startLmsLab } from '../src/lms-lab-server.ts';
import { mapLearningX } from '../src/learning-status.ts';
import { createLabTransport } from '../src/lms-lab-transport.ts';
import { parseLabDate } from '../../ui/src/lab-clock.ts';

test('the local HTTP lab exercises real collectors and the Canvas submission round trip across dates', async () => {
  let now = new Date('2026-09-04T03:00:00Z');
  const lab = await startLmsLab({ now: () => now, video: new Uint8Array([1, 2, 3, 4]) });
  const base = `https://${LAB_CANVAS}`;
  const send = createLabTransport(lab, { get: async () => '', set: async () => {} });
  const getAuthHeaders = async () => ({ Authorization: `Bearer ${LAB_TOKEN}` });
  const client = new CanvasClient({ fetch: send, getAuthHeaders });
  const lx = new LearningXClient({ fetch: send, getToken: async () => LAB_TOKEN });
  const http: CanvasHttp = { request: (path, options) => send(new URL(path, base), { ...options, headers: { Authorization: `Bearer ${LAB_TOKEN}` } }) };
  try {
    assert.equal((await fetch(lab.origin + '/api/v1/courses')).status, 403, 'anonymous loopback access is refused');
    assert.equal((await send('https://unexpected.example.test/')).status, 403);
    assert.deepEqual(await listActiveCourses(client), ['1001', '1002']);
    assert.deepEqual(await client.getList('/api/v1/courses/1001/discussion_topics'), []);
    assert.equal(mapLearningX(await lx.modules('1001')).items.find(item => item.kind === 'video')?.period, 'not_open');
    assert.match(cannotSubmit(await readAssignment(http, '1001', '7001'), 'lab.pdf', now)!, /아직/);
    now = new Date('2026-09-09T03:00:00Z');
    assert.equal((await client.getList('/api/v1/courses/1001/discussion_topics')).length, 1);
    const file = await lx.download('lab-doc', 'pdf');
    assert.match(Buffer.from(file.bytes).toString('ascii', 0, 5), /^%PDF-/);
    const download = await client.download('/files/9001/download');
    assert.equal(download.contentType, 'application/pdf');
    assert.equal((await new Response(download.body).arrayBuffer()).byteLength, file.bytes.byteLength);
    const resolveVideo = createCommonsVideoResolver({ contentId: 'lab-film', fetch: send, playerMediaOrigins: KHU_COMMONS_MEDIA_ORIGINS });
    assert.match((await resolveVideo()).url, /\/media\/lab.mp4$/);
    const before = await readAssignment(http, '1001', '7001');
    const request = { courseId: '1001', assignmentId: '7001', file: { name: 'lab.pdf', bytes: file.bytes, contentType: 'application/pdf' }, before, now };
    const first = await submitFile(http, request);
    assert.equal(first.attempt, 1);
    assert.deepEqual(await submitFile(http, request), first, 'retry observes the prior submission');
    now = new Date('2026-09-23T03:00:00Z');
    assert.equal(mapLearningX(await lx.modules('1001')).items.find(item => item.kind === 'video')?.attendance, 'absent');
    assert.match(cannotSubmit(await readAssignment(http, '1001', '7001'), 'lab.pdf', now)!, /잠가|끝났/);
  } finally {
    lab.close();
  }
});

test('LMS dates must specify seconds and an explicit zone', () => {
  assert.equal(parseLabDate('2026-09-09T12:00:00+09:00'), parseLabDate('2026-09-09T03:00:00Z'));
  assert.throws(() => parseLabDate('2026-09-09T12:00:00'));
});
