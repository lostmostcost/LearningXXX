import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, session } from 'electron';
import { LAB_CANVAS, LAB_TOKEN, startLmsLab } from './lms-lab-server.ts';

import { createLabTransport } from "./lms-lab-transport.ts";

let transport: typeof fetch | undefined;
export const labFetch = () => transport;

export async function activateLmsLab(partition: string, profile: string, hostRoot: string, signedOut: boolean): Promise<void> {
  const video = await readFile(join(process.env.YOLO_LAB_HOST ?? hostRoot, 'test/fixtures/lms-lecture.mp4'));
  const service = await startLmsLab({ video, statePath: join(profile, 'lms-state.json'), now: () => new Date() });
  app.once('quit', service.close);
  const isolated = session.fromPartition(partition);

  transport = createLabTransport(service, {
    get: async origin => (await isolated.cookies.get({ url: origin })).map(cookie => `${cookie.name}=${cookie.value}`).join('; '),
    set: (origin, name, value) => isolated.cookies.set({ url: origin, name, value, path: '/', secure: true }),
  });

  const forward = transport;
  isolated.protocol.handle('https', request => forward(request));
  isolated.protocol.handle('http', () => new Response('LMS lab: blocked destination', { status: 403 }));
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (_request, done) => done({ cancel: true }));

  const canvas = `https://${LAB_CANVAS}`;
  for (const [name, value] of [['xn_api_token', LAB_TOKEN], ['_csrf_token', 'lab-csrf']] as const) {
    if (signedOut) await isolated.cookies.remove(canvas, name);
    else await isolated.cookies.set({ url: canvas, name, value, path: '/', secure: true });
  }
}


// A lab exercises collection and local study flows. External providers and
// process-launch or OS actions require a regular launch or a separate test.
export function labAllows(channel: string): boolean {
  return /^(?:collection|learning|catchup|watchlist|timetable|tasks|mcp|submit|recording)\./.test(channel) ||
    /^(?:app\.(?:build|preferences|setPreferences|loginItem|claudeStatus)|alerts\.skip|stt\.status|course\.(?:syllabus|refreshSyllabus|knowledge)|artifacts\.list|chats\.(?:list|read|readFile|copies|removeCopies)|assignment\.(?:drafts|files|changeFile|readFile)|materials\.change|study\.list|memo\.(?:get|save|pageText)|library\.(?:courses|manifest|asset|pdfTranslation)|credentials\.(?:status|saveSchool|saveCanvasToken|clear)|media\.(?:asset|list|videos|download|cancelDownload|original|queue|storage|mentions))$/.test(channel);
}
