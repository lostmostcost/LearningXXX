import type { SyncRun, DriveSyncStatus, HostPush, IpcChannel, IpcResponse, OwnTask, Run, RunEvent, Session } from "@learningxxx/contracts";
import { SAMPLE_MEDIA, SAMPLE_TRANSCRIPT, SAMPLE_JOBS, SAMPLE_RECORDINGS } from "./transcript-fixtures.ts";
import type { Recording } from "@learningxxx/contracts";
import { syntheticAudio } from "./TranscriptDemo.tsx";
import { INTENT_LABEL } from "./selection.ts";
import { FIXTURE_MANIFEST } from "./fixtures.ts";
import type { ComposerDraft } from "@learningxxx/contracts";

/**
 * Stand-in host for `?fixture` only, so the chat flow can be tried in a plain
 * browser. It answers session and run calls in memory and streams a canned
 * reply; it never runs the CLI or touches files. The real app uses preload.
 */
export function installFakeHost(courseTitle: string): void {
  const sessions: Session[] = [];
  const staged = new Map<string, { id: string; appSessionId: string; name: string; bytes: number; confirmed: boolean }>();
  const runs = new Map<string, { run: Run; seq: number; timer?: ReturnType<typeof setInterval> }>();
  const listeners = new Set<(m: unknown) => void>();
  const now = () => new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
  const push = (message: HostPush) => listeners.forEach((l) => l(message));
  const ok = (data: unknown) => Promise.resolve({ ok: true, data });
  const fail = (code: string, message: string) => Promise.resolve({ ok: false, error: { code, message, retryable: false } });
  const update = (id: string, patch: Partial<Session>) => {
    const i = sessions.findIndex((s) => s.appSessionId === id);
    sessions[i] = { ...sessions[i]!, ...patch } as Session;
    return sessions[i]!;
  };

  const event = (run: Run, seq: number, type: RunEvent["type"], payload: unknown) =>
    push({ kind: "run.event", event: { schemaVersion: 1, eventId: crypto.randomUUID(), runId: run.runId, seq, occurredAt: now(), type, payload } as RunEvent });

  type Chat = IpcResponse<'chat.state'>;
  const chats = new Map<string, Chat>();
  const chatTimers = new Map<string, ReturnType<typeof setTimeout>>();
  const sampleOutput = { id: '1'.repeat(32), name: '회로-정리.md', location: '회로-정리.md', where: 'folder', bytes: 105, modifiedAt: now(), kind: 'text', openable: true };
  const hasOutput = (id: string) => chats.get(id)?.messages.some(m => m.role === 'assistant');
  const freshChat = (): Chat => ({ messages: [], busy: false, connected: true, error: '', model: 'sonnet', effort: 'default', mode: 'auto', models: [
    { value: 'sonnet', displayName: 'Sonnet · 합성', supportedEffortLevels: ['low', 'medium', 'high'], supportsAutoMode: true },
    { value: 'haiku', displayName: 'Haiku · 합성' },
  ], commands: [{ name: 'compact', description: '대화 문맥 압축', argumentHint: '' }, { name: 'code-review', description: '변경 사항 검토', argumentHint: '' }, { name: 'init', description: 'CLAUDE.md 작성', argumentHint: '' }], permissions: [], totalCost: 0, tokens: 0, sessionId: crypto.randomUUID() });
  const finishChat = (id: string) => {
    const chat = chats.get(id)!; clearTimeout(chatTimers.get(id)); chat.busy = false; chat.permissions = [];
    chat.messages.push({ id: crypto.randomUUID(), role: 'assistant', text: '강의 자료를 함께 살펴볼게요.\n\n**조합 논리회로**는 현재 입력에 따라 출력이 결정되는 회로예요.\n\n- **AND**: 두 입력이 모두 1일 때\n- **OR**: 하나라도 1일 때\n- **NOT**: 입력을 반전\n\n| A | B | AND |\n|---|---|---|\n| 0 | 1 | 0 |\n| 1 | 1 | 1 |\n\nAND의 출력은 $Y = A \\cdot B$, NOR는\n\n$$\nY = \\overline{A + B}\n$$\n\n부품값 $5와 $10은 그대로 보입니다.\n\n```verilog\nassign y = a & b;\n```\n\n다음으로 진리표를 같이 작성해볼까요?\n\n*합성 UI 예제 · 실제 Claude 응답이 아닙니다.*', tools: [{ id: 'fixture-tool', name: 'Read · synthetic.pdf', input: '{"file_path":"/tmp/synthetic.pdf"}' }] });
    const index = sessions.findIndex(s => s.appSessionId === id);
    if (sessions[index]?.awaitingTitle) {
      const { awaitingTitle: _, ...session } = sessions[index];
      const title = '조합 논리와 진리표';
      sessions[index] = { ...session, title };
      push({ kind: 'chat.title', appSessionId: id, title });
    }
  };
  const fakeViewed = new Set<string>();
  type FakeStep = { kind: string; courseId: string; courseTitle: string; title: string; ref: string; state: string; message?: string };
  const fakeCatchUp: { plan?: { planId: string; steps: FakeStep[] } | undefined; state: { phase: string; steps: FakeStep[]; startedAt?: string; finishedAt?: string; transcriptionPaused: boolean }; timer?: ReturnType<typeof setTimeout> } = { state: { phase: "idle", steps: [], transcriptionPaused: false } };
  let fakeCatchUpDone = false;
  // WBS-121: a synthetic lecture queue; each lecture "plays" for a moment, then counts as completed.
  type FakeWatch = { courseId: string; courseTitle: string; title: string; ref: string; state: string; message?: string };
  const fakeWatch: { plan?: { planId: string; steps: FakeWatch[] } | undefined; state: { phase: string; steps: FakeWatch[]; rate?: number; background?: boolean; startedAt?: string; finishedAt?: string }; timer?: ReturnType<typeof setTimeout> } = { state: { phase: "idle", steps: [] } };
  const fakeWatched = new Set<string>();
  let fakeRec: { id: string; courseId: string; bytes: number } | undefined;
  const fakeCorrections: (typeof SAMPLE_TRANSCRIPT)[] = [];
  let fakeReadable = false;
  let fakeLanguage = "en";
  let fakeTheme = "system";
  let fixtureExams: { id: string; weekIds: string[]; markdown: string; generatedAt: string }[] = [];
  let fakeLoginItem = false;
  let fixtureOwnTimes: { day: string; start: string; end: string; place?: string }[] | undefined;
  const fixtureTimes = () => fresh && !collection ? [] : [{ courseId: FIXTURE_MANIFEST.course.id, title: FIXTURE_MANIFEST.course.title, ...(fixtureOwnTimes ? { meetings: fixtureOwnTimes, source: 'manual' } : { meetings: [{ day: '화', start: '09:00', end: '10:15', place: '합성관 101' }], source: 'syllabus' }) }];
  let fixtureTasks: OwnTask[] = [];
  let fakeAutomation = { transcribe: true, correct: false, readable: false, mentions: false, courseMd: false, review: false, preview: false, alerts: true, autoSync: true, menuBar: true, classAlerts: true };
  let fakeCredentials = { school: true, schoolRejected: false, canvasToken: false, available: true };
  const fakeTranslations = new Map<string, string[]>();
  const fakeMentions: Record<string, unknown>[] = [];
  // WBS-065: one synthetic recording made before weeks were chosen (startedAt in the second fixture week), to try confirming its week.
  let fakeRecordings: Recording[] = SAMPLE_RECORDINGS.slice(0, 1).map((r) => ({ ...r, startedAt: "2026-09-09T01:00:00Z" }));
  // Distinct synthetic weeks exercise browsing without real microphone/files.
  const weekSources = FIXTURE_MANIFEST.weeks.slice(0, 2).map((week, index) => {
    const assetId = `26000000-0000-4000-8000-${String(90 + index).padStart(12, '0')}`;
    const recordingId = `26000000-0000-4000-8000-${String(92 + index).padStart(12, '0')}`;
    const asset = { ...SAMPLE_MEDIA, id: assetId, courseId: FIXTURE_MANIFEST.course.id, title: `합성 ${week.label} 녹음`, source: { type: 'recording' as const, recordingId } };
    const recording = { ...SAMPLE_RECORDINGS[0]!, id: recordingId, courseId: FIXTURE_MANIFEST.course.id, title: asset.title, weekId: week.id, originalAssetId: asset.id };
    const transcript = { ...SAMPLE_TRANSCRIPT, id: `26000000-0000-4000-8000-${String(94 + index).padStart(12, '0')}`, sourceAssetId: asset.id, segments: [{ startMs: 0, endMs: 2500, text: `${week.label} 녹음의 전사 예제입니다.` }] };
    return { asset, recording, transcript };
  });
  fakeRecordings.push(...weekSources.map(source => source.recording));
  const forCourse = (courseId: unknown) => fakeRecordings.filter((r) => r.courseId === String(courseId) || r.id === SAMPLE_RECORDINGS[0]!.id).map((r) => ({ ...r, courseId: String(courseId) }));
  // `?fixture=mic` (WBS-064 checks): recording works with a generated tone in place of the
  // microphone, so the recording screen can be tried without opening a real one.
  const SYNTHETIC_MIC = new URLSearchParams(location.search).get("fixture") === "mic";
  if (SYNTHETIC_MIC && navigator.mediaDevices) {
    navigator.mediaDevices.getUserMedia = async () => {
      const context = new AudioContext();
      const tone = context.createOscillator();
      const out = context.createMediaStreamDestination();
      tone.connect(out);
      tone.start();
      return out.stream;
    };
  }
  // Getting started: `?fresh` is a Mac that just installed the app (no Claude Code, no engine, nothing saved).
  const fresh = new URLSearchParams(window.location.search).has('fresh');
  let collection: SyncRun | undefined;
  if (fresh) fakeCredentials = { ...fakeCredentials, school: false };
  let fakeClaude: 'ready' | 'not_installed' | 'not_logged_in' = fresh ? 'not_installed' : 'ready';
  let fixtureEngine = fresh || new URLSearchParams(window.location.search).has('engineMissing') ? 'missing' : 'ready';
  let fixtureJob = new URLSearchParams(window.location.search).has('engineMissing') ? { ...SAMPLE_JOBS[3]!, errorCode: 'ENGINE_UNAVAILABLE' } : SAMPLE_JOBS[2]!;
  const engineStatus = () => ({ state: fixtureEngine, message: fixtureEngine === 'installing' ? '음성 모델 준비 중 · 합성 예시' : fixtureEngine === 'ready' ? '이 Mac에서 자동 전사할 준비가 됐습니다.' : '전사 엔진 또는 음성 모델 준비가 필요합니다.' });
  const fixtureMemos = new Map<string, { text: string; updatedAt: string | null; canUndo: boolean }>();
  const memoKey = (p: Record<string, unknown>) => `${String(p.courseId)}/${String(p.weekId ?? '')}`;
  const assignmentSessions = new Map<string, string>();
  const assignmentState = (p: Record<string, unknown>) => {
    const entry = FIXTURE_MANIFEST.items.find(e => e.resource.id === p.assignmentId);
    if (!entry?.assignment) return fail('NOT_FOUND', '합성 과제를 찾을 수 없습니다.');
    let sessionId = assignmentSessions.get(entry.resource.id);
    if (!sessionId || p.reset) {
      sessionId = crypto.randomUUID();
      sessions.push({ appSessionId: sessionId, engine: 'chat', mode: 'course', courseId: FIXTURE_MANIFEST.course.id,
        title: '새 대화', awaitingTitle: true, assignmentChat: true, workspaceKey: `native-sessions/${sessionId}`,
        createdAt: now(), lastUsedAt: now(), status: 'idle' });
      assignmentSessions.set(entry.resource.id, sessionId);
    }
    return ok({ sessionId, title: entry.resource.title, phase: 'idle', error: '', sourceToken: 'a'.repeat(64),
      sources: [{ id: 'instructions', title: '과제 안내', status: 'available', required: true, characters: 150 }], versions: [] });
  };
  // Google Drive sync: synthetic account and history only; nothing leaves the page.
  let mcpEnabled = false;
  const mcpStatus = () => ({ enabled: mcpEnabled, listening: mcpEnabled, sessions: 0, command: "claude mcp add --scope user yolo-univ --env ELECTRON_RUN_AS_NODE=1 -- '/Applications/YOLO UNIV.app/Contents/MacOS/YOLO UNIV' '/Applications/YOLO UNIV.app/Contents/Resources/app/apps/desktop/host/dist/mcp-relay.cjs'" });
  const driveStart = new URLSearchParams(window.location.search).get('drive');
  let fakeDrive: DriveSyncStatus = {
    configured: driveStart !== 'unconfigured', available: true, connected: driveStart === 'connected', access: new URLSearchParams(window.location.search).get('driveAccess') === 'file' ? 'file' as const : 'full' as const, needsReconnect: false, phase: 'idle' as 'idle' | 'connecting' | 'syncing',
    paused: false, uploadRecordings: false, uploadVideos: false, files: driveStart === 'connected' ? 128 : 0, ignored: driveStart === 'connected' ? 1 : 0,
    ...(driveStart === 'connected' ? { email: 'student@example.com', lastSyncAt: now(), storage: { usage: 2.4 * 1024 ** 3, limit: 15 * 1024 ** 3 }, server: { checkedAt: now(), lastGoodRun: now(), outcome: 'ok', message: '과목 6개 확인, 변화 0건.', loginBlocked: false }, inbox: 1 } : {}),
    notices: driveStart === 'connected' ? [
      { at: now(), text: "드라이브에 새로 넣은 'AI 요약.md'을 합성 과목의 직접 추가한 자료로 가져왔습니다." },
      { at: now(), text: "드라이브에서 고친 'OT.pdf'을 직접 추가한 자료 'OT (Drive에서 고침)'로 가져왔습니다. 앱의 원래 자료도 그대로 있습니다." },
    ] : [] as { at: string; text: string }[],
    removed: driveStart === 'connected' ? [{ key: 'asset:synthetic', title: '1주차 실습 안내.pdf', course: '합성 과목', at: now(), reason: 'drive-deleted' as const }] : [] as { key: string; title: string; course: string; at: string; reason: 'drive-deleted' | 'replaced' }[],
  };
  const driveStatus = () => ok(structuredClone(fakeDrive));
  const fixtureAssignmentItem = FIXTURE_MANIFEST.items.find((i) => i.resource.kind === "assignment");
  const fixtureCustomFolderId = "11111111-1111-4111-8111-0000000000f1";
  let fakeCustomFolders: Array<{ id: string; title: string; createdAt: string; updatedAt: string }> = [
    { id: fixtureCustomFolderId, title: "팀 프로젝트 발표", createdAt: now(), updatedAt: now() },
  ];
  let fakeVaultFiles: Array<{
    id: string; courseId: string; folderId: string; role: "reference" | "draft" | "submission";
    name: string; title: string; mediaType: string; bytes: number; sha256: string;
    origin: "student" | "ai_draft" | "ai_slides" | "lms_submission" | "app_submission" | "drive_import" | "drive_edit";
    attempt?: number; submittedAt?: string; archived?: boolean; createdAt: string; updatedAt: string; text?: string;
  }> = fixtureAssignmentItem ? [
    {
      id: "11111111-1111-4111-8111-0000000000e1", courseId: FIXTURE_MANIFEST.course.id, folderId: fixtureAssignmentItem.resource.id,
      role: "reference", name: "진리표_자료조사.md", title: "진리표_자료조사.md", mediaType: "text/markdown",
      bytes: 1280, sha256: "a".repeat(64), origin: "student", createdAt: now(), updatedAt: now(),
      text: "# 진리표 자료조사\n\n- AND, OR, NOT 게이트 정리\n",
    },
    {
      id: "11111111-1111-4111-8111-0000000000e2", courseId: FIXTURE_MANIFEST.course.id, folderId: fixtureAssignmentItem.resource.id,
      role: "draft", name: "과제 초안.pdf", title: "과제 초안 (PDF)", mediaType: "application/pdf",
      bytes: 184200, sha256: "b".repeat(64), origin: "ai_draft", createdAt: now(), updatedAt: now(),
    },
    {
      id: "11111111-1111-4111-8111-0000000000e3", courseId: FIXTURE_MANIFEST.course.id, folderId: fixtureAssignmentItem.resource.id,
      role: "submission", name: "2026_1주차_제출본.pdf", title: "2026_1주차_제출본.pdf", mediaType: "application/pdf",
      bytes: 210400, sha256: "c".repeat(64), origin: "lms_submission", attempt: 1, submittedAt: "2026-11-08T09:12:00Z", archived: false, createdAt: now(), updatedAt: now(),
    },
    {
      id: "11111111-1111-4111-8111-0000000000e4", courseId: FIXTURE_MANIFEST.course.id, folderId: fixtureCustomFolderId,
      role: "reference", name: "발표대본_초안.md", title: "발표대본_초안.md", mediaType: "text/markdown",
      bytes: 2048, sha256: "d".repeat(64), origin: "drive_import", createdAt: now(), updatedAt: now(),
      text: "# 발표 대본 초안\n\n안녕하세요, 합성 팀 발표입니다.\n",
    },
  ] : [];
  const vaultList = (courseId: string) => {
    const lmsFolders = FIXTURE_MANIFEST.items.filter((i) => i.resource.kind === "assignment").map((i) => ({
      id: i.resource.id, courseId, kind: "lms" as const, title: i.resource.title, dueAt: i.assignment?.dueAt ?? null,
      createdAt: i.resource.updatedAt, updatedAt: i.resource.updatedAt,
    }));
    const allFolders = [
      ...lmsFolders,
      ...fakeCustomFolders.map((f) => ({ ...f, courseId, kind: "custom" as const, dueAt: null })),
    ].map((folder) => {
      const owned = fakeVaultFiles.filter((f) => f.courseId === courseId && f.folderId === folder.id);
      return {
        ...folder,
        fileCount: owned.length,
        referenceCount: owned.filter((f) => f.role === "reference").length,
        draftCount: owned.filter((f) => f.role === "draft").length,
        submissionCount: owned.filter((f) => f.role === "submission").length,
      };
    });
    return {
      folders: allFolders,
      files: fakeVaultFiles.filter((f) => f.courseId === courseId).map(({ text: _t, ...rest }) => rest),
    };
  };
  const handlers: Partial<Record<IpcChannel, (p: Record<string, unknown>) => Promise<unknown>>> = {
    "collection.status": () => ok({ current: collection }),
    "collection.run": () => {
      const id = crypto.randomUUID();
      collection = { schemaVersion: 1, id, accountKey: FIXTURE_MANIFEST.course.accountKey,
        trigger: "manual", scope: "all_courses", startedAt: now(), endedAt: now(), status: "succeeded", errors: [] };
      push({ kind: "collection.progress", syncRun: collection });
      return ok({ syncRunId: id });
    },
    "library.courses": () => ok({ courses: fresh && !collection ? [] : [FIXTURE_MANIFEST.course] }),
    "library.manifest": ({ courseId }) => ok({ manifest: (!fresh || collection) && courseId === FIXTURE_MANIFEST.course.id ? FIXTURE_MANIFEST : undefined }),
    'assignment.open': assignmentState,
    'assignment.state': assignmentState,
    'assignment.files': (p) => ok(vaultList(String(p.courseId))),
    'assignment.createFolder': (p) => {
      const title = String(p.title ?? '').trim();
      const folder = { id: crypto.randomUUID(), title, createdAt: now(), updatedAt: now() };
      fakeCustomFolders = [...fakeCustomFolders, folder];
      return ok({ folder: { ...folder, courseId: String(p.courseId), kind: 'custom', dueAt: null, fileCount: 0, referenceCount: 0, draftCount: 0, submissionCount: 0 } });
    },
    'assignment.renameFolder': (p) => {
      const folderId = String(p.folderId), title = String(p.title ?? '').trim();
      fakeCustomFolders = fakeCustomFolders.map((f) => (f.id === folderId ? { ...f, title, updatedAt: now() } : f));
      const found = vaultList(String(p.courseId)).folders.find((f) => f.id === folderId);
      return found ? ok({ folder: found }) : fail('NOT_FOUND', '폴더를 찾을 수 없습니다.');
    },
    'assignment.deleteFolder': (p) => {
      const folderId = String(p.folderId);
      fakeCustomFolders = fakeCustomFolders.filter((f) => f.id !== folderId);
      fakeVaultFiles = fakeVaultFiles.filter((f) => f.folderId !== folderId);
      return ok({});
    },
    'assignment.chooseFiles': (p) => ok({
      planId: '11111111-1111-4111-8111-0000000000f9',
      files: p.mode === 'folder'
        ? [
          { id: '11111111-1111-4111-8111-0000000000fa', name: '과거_보고서.pdf', relativePath: 'KHU/과거_보고서.pdf', bytes: 42100 },
          { id: '11111111-1111-4111-8111-0000000000fb', name: '실습코드.sql', relativePath: 'KHU/실습코드.sql', bytes: 1840 },
        ]
        : [{ id: '11111111-1111-4111-8111-0000000000fa', name: '참고_메모.md', relativePath: '참고_메모.md', bytes: 1024 }],
    }),
    'assignment.importFiles': (p) => {
      const items = (p.items as Array<{ id: string; folderId: string; role: 'reference' | 'draft' | 'submission'; title?: string }>) ?? [];
      for (const item of items) {
        const name = item.title || '가져온_파일.md';
        fakeVaultFiles = [...fakeVaultFiles, {
          id: crypto.randomUUID(), courseId: String(p.courseId), folderId: item.folderId, role: item.role,
          name, title: name, mediaType: name.endsWith('.pdf') ? 'application/pdf' : 'text/plain',
          bytes: 2048, sha256: crypto.randomUUID().replace(/-/g, '').repeat(2), origin: 'student',
          createdAt: now(), updatedAt: now(), text: `# ${name}\n\n합성 가져오기 파일입니다.\n`,
        }];
      }
      return ok({ added: items.length, skipped: 0, failed: [] });
    },
    'assignment.changeFile': (p) => {
      const fileId = String(p.fileId);
      if (p.remove) fakeVaultFiles = fakeVaultFiles.filter((f) => f.id !== fileId);
      else fakeVaultFiles = fakeVaultFiles.map((f) => (f.id === fileId ? {
        ...f,
        ...(p.folderId ? { folderId: String(p.folderId) } : {}),
        ...(p.role ? { role: p.role as 'reference' | 'draft' | 'submission' } : {}),
        ...(p.title ? { title: String(p.title) } : {}),
        updatedAt: now(),
      } : f));
      return ok({});
    },
    'assignment.openFile': () => ok({}),
    'assignment.readFile': (p) => {
      const found = fakeVaultFiles.find((f) => f.id === String(p.fileId));
      return found
        ? ok({ mediaType: found.mediaType, bytes: new TextEncoder().encode(found.text ?? `# ${found.title}\n`) })
        : fail('NOT_FOUND', '파일을 찾을 수 없습니다.');
    },
    'assignment.syncSubmissions': () => ok({ checked: 1, downloaded: 0, skipped: 1, errors: [] }),
    'memo.get': p => ok(fixtureMemos.get(memoKey(p)) ?? { text: '', updatedAt: null, canUndo: false }),
    'memo.save': p => {
      const key = memoKey(p), previous = fixtureMemos.get(key);
      if ((previous?.updatedAt ?? null) !== p.base) return fail('INVALID_REQUEST', '다른 곳에서 바뀐 합성 메모입니다. 다시 불러오세요.');
      const memo = { text: String(p.text), updatedAt: new Date().toISOString(), canUndo: false };
      fixtureMemos.set(key, memo); return ok({ ...memo });
    },
    'memo.pageText': () => ok({ text: 'Synthetic PDF page text · 합성 메모 예제' }),
    'stt.status': () => ok(engineStatus()),
    'app.claudeStatus': () => ok({ state: fakeClaude, message: fakeClaude === 'ready' ? 'Claude Code가 구독 계정으로 로그인돼 있습니다.' : '합성 예시: Claude Code 준비 필요', ...(fakeClaude === 'ready' ? { version: '2.1.317' } : {}), checkedAt: new Date().toISOString() }),
    // The fixture's Terminal: installing then logging in, one step per press.
    // Course summary and study notes, synthetic: no Claude Code runs in the fixture.
    'course.knowledge': () => ok({ markdown: '# 합성 과목 요약\n\n합성 예제입니다.', generatedAt: now(), stale: false, meetings: [], running: false }),
    'study.list': () => ok({ notes: [], exams: fixtureExams }),
    'study.exam': async (p) => {
      await new Promise((r) => setTimeout(r, 600));
      const weekIds = (p.weekIds as string[]).slice();
      const pack = { id: 'f'.repeat(16 - String(weekIds.length).length) + weekIds.length, weekIds, markdown: `# 시험 대비: 합성 범위 ${weekIds.length}개 주차\n\n## 예상 문제\n1. 합성 문제(진리표)\n\n## 예상 문제 답·풀이\n1. 합성 답`, generatedAt: now() };
      fixtureExams = [pack, ...fixtureExams.filter((e) => e.id !== pack.id)];
      return ok(pack);
    },
    // As in the installed app: opening at login can be turned on and off.
    'app.loginItem': () => ok({ available: true, enabled: fakeLoginItem, needsApproval: false }),
    'app.setLoginItem': (p) => { fakeLoginItem = !!p.enabled; return ok({ available: true, enabled: fakeLoginItem, needsApproval: false }); },
    // A synthetic professor email draft; nothing is sent and no mail app opens in the fixture.
    'mail.draft': (p) => ok({ subject: `[${FIXTURE_MANIFEST.course.title}] ${p.kind === 'absence' ? '결석 사유 말씀드립니다' : '문의드립니다'}`, body: `합성교수 교수님, 안녕하세요.\n[학과] [학번] [이름]입니다.\n\n${p.detail}\n\n확인 부탁드립니다. 감사합니다.\n[이름] 드림`, to: 'synthetic.prof@example.ac.kr', professor: '합성교수' }),
    'mail.open': () => ok({}),
    // A synthetic timetable as if read from the syllabus; the student may change it.
    'tasks.list': () => ok({ tasks: fixtureTasks, hidden: [] }),
    'tasks.save': (p) => {
      const old = fixtureTasks.find(t => t.id === p.id), base = old ?? { id: crypto.randomUUID(), text: '', done: false, dueAt: null, updatedAt: '' };
      const next = { ...base, ...(typeof p.text === 'string' ? { text: p.text } : {}), ...(typeof p.done === 'boolean' ? { done: p.done } : {}), updatedAt: new Date().toISOString() };
      fixtureTasks = old ? fixtureTasks.map(t => t.id === old.id ? next : t) : [...fixtureTasks, next];
      return ok({ tasks: fixtureTasks });
    },
    'tasks.remove': (p) => { fixtureTasks = fixtureTasks.filter(t => t.id !== p.id); return ok({ tasks: fixtureTasks }); },
    'tasks.import': () => ok({ tasks: fixtureTasks }),
    'tasks.setHidden': () => ok({}),
    'mcp.status': () => ok(mcpStatus()),
    'mcp.setEnabled': (p) => { mcpEnabled = p.enabled === true; return ok(mcpStatus()); },
    'timetable.get': () => ok({ courses: fixtureTimes() }),
    'timetable.set': (p) => { if (p.meetings === null) fixtureOwnTimes = undefined; else fixtureOwnTimes = p.meetings as typeof fixtureOwnTimes; return ok({ courses: fixtureTimes() }); },
    // The fixture's save dialog: as if the student chose the default file.
    'calendar.export': () => ok({ saved: true, deadlines: 3, classes: 2, fileName: 'YOLO UNIV 학기 일정.ics' }),
    'app.claudeSetup': () => { fakeClaude = fakeClaude === 'not_installed' ? 'not_logged_in' : 'ready'; return ok({}); },
    'stt.prepare': () => { fixtureEngine = 'installing'; setTimeout(() => { if (fixtureEngine === 'installing') { fixtureEngine = 'ready'; fixtureJob = SAMPLE_JOBS[2]!; } }, 1800); return ok(engineStatus()); },
    'stt.cancel': () => { fixtureEngine = 'missing'; return ok(engineStatus()); },
    'media.videos': () => ok({ videos: [{ sourceId: 'synthetic01', title: '합성 1차시 강의', week: '1주차' }, { sourceId: 'synthetic02', title: '합성 2차시 강의', week: '1주차' }] }),
    'media.pauseTranscription': () => ok({ paused: true }),
    'media.resumeTranscription': () => ok({ paused: false }),
    'media.cancelTranscription': () => ok({}),
    'media.list': p => ok({ assets: [{ ...SAMPLE_MEDIA, courseId: String(p.courseId) }, ...weekSources.filter(source => source.asset.courseId === p.courseId).map(source => source.asset)], recordings: forCourse(p.courseId), importedDocs: { [SAMPLE_MEDIA.id]: fakeReadable ? ['readable', 'corrections', 'readable_app'] : ['readable', 'corrections'] }, jobs: [fixtureJob], transcripts: fixtureJob.status === 'succeeded' ? [SAMPLE_TRANSCRIPT, ...fakeCorrections, ...weekSources.map(source => source.transcript)] : [], downloads: [] }),
    'media.original': async () => ok({ bytes: new Uint8Array(await syntheticAudio().arrayBuffer()), mediaType: 'audio/wav' }),
    'media.retry': () => { fixtureJob = SAMPLE_JOBS[2]!; return ok({}); },
    'media.open': () => ok({}),
    'chat.open': p => { const id = String(p.appSessionId); if (!chats.has(id)) chats.set(id, freshChat()); chats.get(id)!.connected = true; return ok(structuredClone(chats.get(id))); },
    'chat.state': p => ok(structuredClone(chats.get(String(p.appSessionId)))),
    'chat.outputs': p => ok({ files: hasOutput(String(p.appSessionId)) ? [sampleOutput] : [], folder: '합성 작업 폴더' }),
    'chat.readOutput': p => hasOutput(String(p.appSessionId)) && p.id === sampleOutput.id
      ? ok({ text: '# 진리표 요약\n\n두 입력이 모두 1이면 AND 출력은 1입니다.' })
      : fail('INVALID_REQUEST', '이 대화에서 파일을 찾지 못했습니다.'),
    'chat.configure': p => { const chat = chats.get(String(p.appSessionId))!; if (p.model) { chat.model = String(p.model); chat.effort = 'default'; } if (p.effort) chat.effort = String(p.effort); if (p.mode) chat.mode = String(p.mode); return ok(structuredClone(chat)); },
    'chat.send': p => { const id = String(p.appSessionId), chat = chats.get(id)!; if (chat.busy) return fail('INVALID_REQUEST', '응답 중입니다.'); chat.messages.push({ id: String(p.requestId), role: 'user', text: String(p.text), tools: [] }); chat.busy = true; if (String(p.text).includes('권한')) chat.permissions.push({ id: crypto.randomUUID(), tool: 'Write', input: { file_path: '/tmp/learningxxx-example.md', content: '합성 예제' } }); else chatTimers.set(id, setTimeout(() => finishChat(id), 650)); return ok(structuredClone(chat)); },
    'chat.answer': p => { const id = String(p.appSessionId), chat = chats.get(id)!; if (p.allow) finishChat(id); else { chat.permissions = []; chat.busy = false; } return ok(structuredClone(chat)); },
    'chat.interrupt': p => { const id = String(p.appSessionId), chat = chats.get(id)!; clearTimeout(chatTimers.get(id)); chat.busy = false; chat.permissions = []; return ok(structuredClone(chat)); },
    'chat.info': p => ok({ text: p.kind === 'usage' ? '5시간 한도: 12% 사용\n주간 한도: 4% 사용\n\n합성 예제입니다.' : p.kind === 'context' ? '문맥 사용량: 3,200 / 200,000 토큰 · 합성 예제' : p.kind === 'skills' ? '/compact — 문맥 압축\n/code-review — 검토' : p.kind === 'mcp' ? '연결된 MCP 서버가 없습니다. (합성)' : '엔진 추정 비용: $0.01 · 구독 청구액이 아님 · 합성' }),
    'chat.rewind': () => ok({ canRewind: true, filesChanged: ['notes.md'], insertions: 2, deletions: 1 }),
    'chat.detach': p => { chats.get(String(p.appSessionId))!.connected = false; return ok({}); },
    "terminal.stage": () => ok({ text: '합성 첨부 경로 예제' }),
    "session.list": () => ok({ sessions: [...sessions] }),
    // WBS-064: synthetic recording so the recording screen can be checked without a microphone or host.
    "recording.start": (p) => { if (!SYNTHETIC_MIC) return fail('INVALID_REQUEST', '합성 UI 예제에서는 마이크를 사용하지 않습니다.'); fakeRec = { id: crypto.randomUUID(), courseId: String(p.courseId), bytes: 0 }; const recording: Recording = { schemaVersion: 1, id: fakeRec.id, courseId: fakeRec.courseId, title: "합성 녹음", startedAt: now(), status: "recording", ...(p.weekId ? { weekId: String(p.weekId) } : {}), ...(p.lectureSourceId ? { lectureSourceId: String(p.lectureSourceId) } : {}) }; fakeRecordings.push(recording); return ok({ recording }); },
    "recording.chunk": (p) => { if (fakeRec) fakeRec.bytes += (p.pcm as Uint8Array).byteLength; return ok({ savedMs: Math.floor((fakeRec?.bytes ?? 0) / 32) }); },
    "recording.stop": () => { const r = fakeRec; fakeRec = undefined; const done = fakeRecordings.find((x) => x.id === r?.id); fakeRecordings = fakeRecordings.filter((x) => x.id !== r?.id); return ok({ recording: { ...(done ?? { schemaVersion: 1, id: r?.id ?? crypto.randomUUID(), courseId: r?.courseId ?? FIXTURE_MANIFEST.course.id, title: "합성 녹음", startedAt: now() }), status: "failed", errorCode: "RECORDING_INTERRUPTED" } }); },
    // WBS-077: a synthetic file choice (one good file, one unsupported).
    "media.chooseAudio": (p) => p.source === "drive_inbox" ? ok({ planId: "11111111-1111-4111-8111-0000000000ab", files: [
      { id: "11111111-1111-4111-8111-0000000000a3", name: "음성 메모 20260915 0905.m4a", bytes: 1000, durationMs: 4_500_000, startedAt: "2026-09-15T00:05:00Z", suggested: true },
    ] }) : ok({ planId: "11111111-1111-4111-8111-0000000000aa", files: [
      { id: "11111111-1111-4111-8111-0000000000a1", name: "음성 메모 20260908 0900.m4a", bytes: 1000, durationMs: 3_600_000, startedAt: "2026-09-08T00:00:00Z" },
      { id: "11111111-1111-4111-8111-0000000000a2", name: "notes.docx", bytes: 10, startedAt: "2026-09-08T00:00:00Z", problem: "지원하지 않는 형식입니다(mp3·m4a·wav·aac·flac·ogg·opus 등)" },
    ] }),
    "media.importAudio": async (p) => { await new Promise((r) => setTimeout(r, 400)); return ok({ imported: (p.files as unknown[]).length, failed: [] }); },
    // WBS-069: corrections and a readable note, in memory.
    "media.saveCorrection": (p) => { const base = [SAMPLE_TRANSCRIPT, ...fakeCorrections].find((t) => t.id === p.basedOnTranscriptId)!; const id = crypto.randomUUID(); fakeCorrections.push({ ...base, id, kind: "corrected", engine: { name: "manual", version: "user" }, basedOnTranscriptId: base.id, createdAt: now(), segments: base.segments.map((seg, i) => ({ ...seg, text: (p.texts as string[])[i] ?? seg.text })) }); return ok({ transcriptId: id }); },
    // WBS-070: synthetic candidates from the sample transcript; confirmed ones kept in memory.
    "media.findMentions": async (p) => { await new Promise((r) => setTimeout(r, 500)); const t = [SAMPLE_TRANSCRIPT, ...fakeCorrections].find((x) => x.id === p.transcriptId)!; const seg = t.segments[0]!; return ok({ candidates: [{ kind: "assignment", title: "진리표 과제", detail: "다수결 회로 진리표를 PDF로 제출", due: "다음 주 화요일", transcriptId: t.id, startMs: seg.startMs, quote: seg.text }] }); },
    "media.addMentions": (p) => { const added = (p.candidates as Record<string, unknown>[]).map((c) => ({ ...c, id: crypto.randomUUID(), courseId: String(p.courseId), assetId: String(p.assetId), confirmedAt: now() })); fakeMentions.push(...added); return ok({ mentions: added }); },
    "media.mentions": (p) => ok({ mentions: fakeMentions.filter((m) => m.courseId === String(p.courseId)) }),
    "media.removeMention": (p) => { const i = fakeMentions.findIndex((m) => m.id === p.mentionId); if (i >= 0) fakeMentions.splice(i, 1); return ok({}); },
    // WBS-071: preferences and translations in memory (the fixture prefers English so the toggle shows).
    "credentials.status": () => new URLSearchParams(location.search).has('statusFailure') ? fail('INTERNAL', '합성 연결 조회 실패') : ok({ ...fakeCredentials }),
    "credentials.clear": p => { fakeCredentials = { ...fakeCredentials, ...(p.which === 'school' ? { school: false } : { canvasToken: false }) }; return ok({ ...fakeCredentials }); },
    "drive.status": async () => driveStatus(),
    "drive.connect": async () => { if (!fakeDrive.configured) return fail('NOT_FOUND', '이 앱에는 아직 구글 연결 설정이 없습니다(개발자 설정 필요).'); fakeDrive = { ...fakeDrive, connected: true, needsReconnect: false, email: 'student@example.com', lastSyncAt: now(), files: 128, storage: { usage: 2.4 * 1024 ** 3, limit: 15 * 1024 ** 3 }, server: { checkedAt: now(), lastGoodRun: now(), outcome: 'ok', message: '과목 6개 확인, 변화 0건.', loginBlocked: false }, inbox: 1, notices: [{ at: now(), text: '구글 드라이브(student@example.com)를 연결했습니다. 내 드라이브의 \'YOLO UNIV\' 폴더에 올립니다. · 합성 예시' }, ...fakeDrive.notices] }; return driveStatus(); },
    "drive.cancelConnect": async () => driveStatus(),
    "drive.disconnect": async () => { const { email: _e, lastSyncAt: _l, storage: _s, ...rest } = fakeDrive as typeof fakeDrive & { email?: string; lastSyncAt?: string; storage?: unknown }; fakeDrive = { ...rest, connected: false, files: 0, removed: [], notices: [{ at: now(), text: '구글 드라이브 연결을 끊었습니다. 드라이브에 올린 파일과 앱의 자료는 그대로입니다.' }, ...fakeDrive.notices] } as typeof fakeDrive; return driveStatus(); },
    "drive.syncNow": async () => { fakeDrive = { ...fakeDrive, lastSyncAt: now() } as typeof fakeDrive; return driveStatus(); },
    "drive.configure": async (p) => { for (const k of ['paused', 'uploadRecordings', 'uploadVideos'] as const) if (typeof p[k] === 'boolean') fakeDrive[k] = p[k]; return driveStatus(); },
    "drive.restore": async (p) => { fakeDrive.removed = fakeDrive.removed.filter(r => r.key !== p.key); return driveStatus(); },
    "drive.openFolder": async () => ok({}),
    "app.preferences": () => ok({ language: fakeLanguage, automation: fakeAutomation, theme: fakeTheme }),
    "app.setPreferences": (p) => { if (p.language) fakeLanguage = String(p.language); if (p.automation) fakeAutomation = { ...fakeAutomation, ...p.automation as Partial<typeof fakeAutomation> }; if (p.theme) fakeTheme = String(p.theme); return ok({ language: fakeLanguage, automation: fakeAutomation, theme: fakeTheme }); },
    "media.translation": (p) => ok(fakeTranslations.has(`${String(p.transcriptId)}.${String(p.language)}`) ? { texts: fakeTranslations.get(`${String(p.transcriptId)}.${String(p.language)}`) } : {}),
    "media.translate": async (p) => { await new Promise((r) => setTimeout(r, 500)); const t = [SAMPLE_TRANSCRIPT, ...fakeCorrections].find((x) => x.id === p.transcriptId)!; const texts = t.segments.map((seg) => `[${String(p.language)}] ${seg.text}`); fakeTranslations.set(`${t.id}.${String(p.language)}`, texts); return ok({ texts, untranslated: 0 }); },
    // WBS-073: a synthetic queue — one transcription running, one waiting behind it, one download.
    "media.queue": () => ok({ transcriptionPaused: false, items: fresh ? [] : [
      { kind: "transcription", id: "11111111-1111-4111-8111-0000000000c1", courseId: FIXTURE_MANIFEST.course.id, courseTitle: "합성 다른 과목", title: "합성 동영상 강의", status: "running", progress: 0.49 },
      { kind: "transcription", id: "11111111-1111-4111-8111-0000000000c2", courseId: FIXTURE_MANIFEST.course.id, courseTitle: FIXTURE_MANIFEST.course.title, title: "합성 새 녹음", status: "queued", ahead: 1 },
      { kind: "download", id: "11111111-1111-4111-8111-0000000000c3", courseId: FIXTURE_MANIFEST.course.id, courseTitle: FIXTURE_MANIFEST.course.title, title: "합성 2차시 강의", status: "running", progress: 0.2 },
    ] }),
    "automation.lectures": (p) => ok({ queued: (p.assetIds as unknown[]).length, done: 0, untranscribed: 0 }),
    "media.makeReadable": async () => { await new Promise((r) => setTimeout(r, 700)); fakeReadable = true; return ok({ doc: "readable_app" }); },
    "media.importedDoc": (p) => ok({ text: `# 합성 ${String(p.doc)}\n\n## 불 대수\n\n합성 UI 예제 문서입니다. AND는 $Y = A \\cdot B$ 입니다.\n\n- **핵심**: 진리표로 확인` }),
    "recording.answered": () => ok({}),
    "recording.list": (p) => ok({ recordings: forCourse(p.courseId), assets: [] }),
    "recording.assign": (p) => { const i = fakeRecordings.findIndex((r) => r.id === p.recordingId); if (i < 0) return fail('NOT_FOUND', '녹음을 찾을 수 없습니다.'); const { lectureSourceId: _old, ...rest } = fakeRecordings[i]!; fakeRecordings[i] = { ...rest, weekId: String(p.weekId), ...(p.lectureSourceId ? { lectureSourceId: String(p.lectureSourceId) } : {}) }; return ok({ recording: fakeRecordings[i] }); },
    "app.build": () => ok({ dev: true, branch: "fixture", commit: "0000000", dirty: false, folder: "fixture" }),
    // WBS-058: a synthetic submission flow; nothing leaves the preview.
    "submit.rules": () => ok({ rules: [] }),
    "submit.choose": () => ok({ planId: "11111111-1111-4111-8111-0000000000d1", fileName: "합성_과제.pdf", bytes: 554066, assignment: { name: "합성 과제", dueAt: "2026-11-09T14:59:00Z", lockAt: null, extensions: ["pdf"], attempt: null, allowedAttempts: null, submittedAt: null, files: [] } }),
    "submit.prepareVaultFile": (p) => {
      const found = fakeVaultFiles.find((f) => f.id === String(p.fileId));
      return ok({ planId: "11111111-1111-4111-8111-0000000000d1", fileName: found?.name ?? "과제 초안.pdf", bytes: found?.bytes ?? 184200, assignment: { name: "합성 과제", dueAt: "2026-11-09T14:59:00Z", lockAt: null, extensions: ["pdf"], attempt: null, allowedAttempts: null, submittedAt: null, files: [] } });
    },
    "submit.confirm": async () => { await new Promise((r) => setTimeout(r, 500)); return ok({ attempt: 1, submittedAt: "2026-11-09T04:04:11Z", files: ["합성_과제.pdf"] }); },
    "submit.schedule": () => ok({ ruleId: "11111111-1111-4111-8111-0000000000d2", at: "2026-11-09T13:59:00Z" }),
    "submit.cancelRule": () => ok({}),
    // Synthetic LMS status for the fixture course: every other file done, assignments open.
    "learning.status": (p) => p.courseId !== FIXTURE_MANIFEST.course.id ? ok({}) : ok({ status: {
      schemaVersion: 1, courseId: FIXTURE_MANIFEST.course.id, fetchedAt: now(), errors: [],
      // A synthetic course total, as a course that shows it on the LMS grade page.
      grade: { currentScore: 88.5, currentGrade: null },
      items: [
        { kind: "video", title: "합성 오리엔테이션 강의", weekLabel: "1주차", moduleItemId: "2000", completed: true, attendance: "attendance", usesAttendance: true, period: "open", unlockAt: null, dueAt: "2026-11-02T14:59:00Z", lockAt: null },
        // WBS-057: a synthetic online lecture not attended yet, for the watch button.
        { kind: "video", title: "합성 1차시 강의", weekLabel: "1주차", moduleItemId: "2001", sourceRef: "commons:synthetic01", completed: false, attendance: "none", usesAttendance: true, period: "open", unlockAt: null, dueAt: "2026-11-09T14:59:00Z", lockAt: null },
        ...FIXTURE_MANIFEST.items.filter((i) => i.resource.kind !== "notice" && i.resource.source !== "manual").map((i, n) => ({
        kind: i.resource.kind === "assignment" ? "assignment" : "material", title: i.resource.title,
        sourceRef: i.resource.kind === "assignment" ? `assignment:${i.resource.sourceId}` : i.resource.sourceId,
        moduleItemId: String(1000 + n),
        completed: i.resource.kind === "assignment" ? null : n % 2 === 1 || fakeViewed.has(String(1000 + n)), attendance: null, usesAttendance: false, period: "open",
        weekLabel: FIXTURE_MANIFEST.weeks.find((w) => w.id === i.resource.weekId)?.label,
        // WBS-065: synthetic opening times (week n opens 2026-08-31 + n-1 weeks) so "this week" can be estimated.
        unlockAt: (() => { const w = FIXTURE_MANIFEST.weeks.find((x) => x.id === i.resource.weekId); return w ? new Date(Date.parse("2026-08-31T01:00:00Z") + w.order * 7 * 86_400_000).toISOString().replace(/\.\d{3}Z$/, "Z") : null; })(), dueAt: i.assignment?.dueAt ?? null, lockAt: null,
        ...(i.resource.kind === "assignment" ? { submission: { state: i.resource.title.startsWith("과제 2") ? "graded" : "unsubmitted", submittedAt: null, late: false, missing: false, attempt: null, types: ["online_upload"], allowedExtensions: ["pdf"], allowedAttempts: -1, score: i.resource.title.startsWith("과제 2") ? 9 : null, pointsPossible: 10 } } : {}),
      }))],
    } }),
    // WBS-057: no real window in the fixture; the close is announced a moment later.
    "learning.watch": (p) => { setTimeout(() => push({ kind: "learning.watchClosed", courseId: String(p.courseId), moduleItemId: String(p.moduleItemId) }), 800); return ok({}); },
    // WBS-056: the synthetic LMS "records" the view after a short wait.
    "learning.recordView": async (p) => {
      await new Promise((r) => setTimeout(r, 600));
      fakeViewed.add(String(p.moduleItemId));
      return handlers["learning.status"]!({ courseId: p.courseId });
    },
    // WBS-119: a synthetic one-touch catch-up; each step "finishes" a moment after the last.
    "catchup.plan": async (p) => {
      const skip = new Set((p.skip as string[] | undefined) ?? []);
      const status = (await handlers["learning.status"]!({ courseId: FIXTURE_MANIFEST.course.id }) as { data: { status: { items: { kind: string; title: string; moduleItemId?: string; completed: boolean | null }[] } } }).data.status;
      const base = { courseId: FIXTURE_MANIFEST.course.id, courseTitle: courseTitle, state: "waiting" };
      const views = status.items.filter((i) => i.kind === "material" && i.completed === false && i.moduleItemId && !skip.has(`${FIXTURE_MANIFEST.course.id}:${i.moduleItemId}`)).map((i) => ({ ...base, kind: "view", title: i.title, ref: i.moduleItemId! }));
      const lectures = fakeCatchUpDone ? [] : [{ sourceId: "synthetic01", title: "합성 1차시 강의" }, { sourceId: "synthetic02", title: "합성 2차시 강의" }].flatMap((v) => [{ ...base, kind: "download", title: v.title, ref: v.sourceId }, { ...base, kind: "transcribe", title: v.title, ref: v.sourceId }]);
      fakeCatchUp.plan = { planId: crypto.randomUUID(), steps: [...views, ...lectures] };
      return ok({ ...fakeCatchUp.plan, transcriptionPaused: false, problems: [] });
    },
    "catchup.start": (p) => {
      const plan = fakeCatchUp.plan;
      if (!plan || plan.planId !== p.planId) return fail("INVALID_REQUEST", "확인한 목록이 바뀌었습니다. 다시 확인하세요.");
      fakeCatchUp.plan = undefined;
      fakeCatchUp.state = { phase: "running", steps: plan.steps.map((x) => ({ ...x })), startedAt: now(), transcriptionPaused: false };
      const tick = () => {
        const state = fakeCatchUp.state;
        if (state.phase !== "running") return;
        const step = state.steps.find((x) => x.state === "running") ?? state.steps.find((x) => x.state === "waiting");
        if (!step) { state.phase = "done"; state.finishedAt = now(); fakeCatchUpDone = true; return; }
        if (step.state === "waiting") step.state = "running";
        else { step.state = "done"; if (step.kind === "view") fakeViewed.add(step.ref); }
        fakeCatchUp.timer = setTimeout(tick, 300);
      };
      tick();
      return ok(fakeCatchUp.state);
    },
    "catchup.status": () => ok(fakeCatchUp.state),
    "catchup.cancel": () => {
      clearTimeout(fakeCatchUp.timer);
      const state = fakeCatchUp.state;
      if (state.phase === "running") { state.phase = "cancelled"; state.finishedAt = now(); for (const x of state.steps) if (x.state === "waiting" || x.state === "running") { x.state = "skipped"; x.message = "취소했습니다."; } }
      return ok(state);
    },
    "watchlist.plan": () => {
      const base = { courseId: FIXTURE_MANIFEST.course.id, courseTitle, state: "waiting" };
      const steps = [{ ref: "9101", title: "합성 1차시 온라인 강의" }, { ref: "9102", title: "합성 2차시 온라인 강의" }].filter((l) => !fakeWatched.has(l.ref)).map((l) => ({ ...base, ...l }));
      fakeWatch.plan = { planId: crypto.randomUUID(), steps };
      return ok({ ...fakeWatch.plan, problems: [] });
    },
    "watchlist.start": (p) => {
      const plan = fakeWatch.plan;
      if (!plan || plan.planId !== p.planId) return fail("INVALID_REQUEST", "확인한 목록이 바뀌었습니다. 다시 확인하세요.");
      fakeWatch.plan = undefined;
      fakeWatch.state = { phase: "running", steps: plan.steps.map((x) => ({ ...x })), rate: Number(p.rate), background: Boolean(p.background), startedAt: now() };
      const tick = () => {
        const state = fakeWatch.state;
        if (state.phase !== "running") return;
        const step = state.steps.find((x) => x.state === "running") ?? state.steps.find((x) => x.state === "waiting");
        if (!step) { state.phase = "done"; state.finishedAt = now(); return; }
        if (step.state === "waiting") { step.state = "running"; step.message = `재생 중 · ${state.rate}배속 · 0:00/40:00`; }
        else { step.state = "done"; step.message = "LMS 학습 완료"; fakeWatched.add(step.ref); }
        fakeWatch.timer = setTimeout(tick, 1500);
      };
      tick();
      return ok(fakeWatch.state);
    },
    "watchlist.status": () => ok(fakeWatch.state),
    "watchlist.setBackground": (p) => {
      if (fakeWatch.state.phase === "running") fakeWatch.state.background = Boolean(p.background);
      return ok(fakeWatch.state);
    },
    "watchlist.stop": () => {
      clearTimeout(fakeWatch.timer);
      const state = fakeWatch.state;
      if (state.phase === "running") { state.phase = "cancelled"; state.finishedAt = now(); for (const x of state.steps) if (x.state === "waiting" || x.state === "running") { x.state = "skipped"; x.message = "중지했습니다."; } }
      return ok(state);
    },
    "session.transcript": () => ok({ turns: [] }),
    "session.create": (p) => {
      const id = crypto.randomUUID();
      const session = {
        appSessionId: id, mode: p.mode, ...(p.engine ? { engine: p.engine } : {}), ...(p.mode === "course" ? { courseId: p.courseId } : {}),
        workspaceKey: (p.engine === "native" || p.engine === "chat") ? `native-sessions/${id}` : p.mode === "course" ? `courses/${String(p.courseId)}/sessions/${id}` : `sessions/${id}`,
        title: p.title ?? '새 대화', ...(p.title === undefined && p.engine === 'chat' ? { awaitingTitle: true } : {}),
        createdAt: now(), lastUsedAt: now(), status: "idle",
      } as Session;
      sessions.push(session);
      return ok({ session });
    },
    "session.rename": (p) => {
      const index = sessions.findIndex(s => s.appSessionId === p.appSessionId);
      const { awaitingTitle: _, ...session } = sessions[index]!;
      sessions[index] = { ...session, title: String(p.title) };
      return ok({ session: sessions[index] });
    },
    "session.archive": (p) => {
      const { archivedAt: _a, ...rest } = sessions.find((s) => s.appSessionId === p.appSessionId)!;
      const next = (p.archived ? { ...rest, archivedAt: now() } : rest) as Session;
      sessions[sessions.findIndex(s => s.appSessionId === p.appSessionId)] = next;
      return ok({ session: next });
    },
    "captures.start": (p) => {
      const item = { id: crypto.randomUUID(), appSessionId: String(p.appSessionId), name: "화면 캡처.png", bytes: 68, mediaType: "image/png", contentHash: "0".repeat(64), provenance: "capture", confirmed: false };
      staged.set(item.id, item);
      const preview = Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII="), (c) => c.charCodeAt(0));
      return ok({ capture: { attachment: item, preview } });
    },
    "attachments.chooseLocal": (p) => {
      const item = { id: crypto.randomUUID(), appSessionId: String(p.appSessionId), name: "synthetic.txt", bytes: 42, mediaType: "text/plain", contentHash: "0".repeat(64), provenance: "local_file", confirmed: false };
      staged.set(item.id, item); return ok({ attachment: item });
    },
    "attachments.prepareAsset": (p) => {
      const item = { id: crypto.randomUUID(), appSessionId: String(p.appSessionId), name: "synthetic.pdf", bytes: 1200, mediaType: "application/pdf", contentHash: "0".repeat(64), provenance: "course_asset", confirmed: false };
      staged.set(item.id, item); return ok({ attachment: item });
    },
    "attachments.confirm": (p) => {
      const item = staged.get(String(p.attachmentId));
      if (!item || item.appSessionId !== p.appSessionId) return fail("SCOPE_VIOLATION", "다른 세션의 첨부입니다.");
      item.confirmed = true; return ok({ attachment: item });
    },
    "attachments.remove": (p) => ok({ removed: staged.delete(String(p.attachmentId)) }),
    "run.start": (p) => {
      const draft = p.draft as ComposerDraft;
      const session = sessions.find((s) => s.appSessionId === draft.targetSessionId);
      if (!session) return fail("NOT_FOUND", "세션을 찾을 수 없습니다.");
      if ([...runs.values()].some((r) => r.run.appSessionId === session.appSessionId && r.timer)) return fail("RUN_ALREADY_ACTIVE", "이 세션의 응답이 아직 끝나지 않았습니다.");
      const run = { runId: crypto.randomUUID(), appSessionId: session.appSessionId, requestId: String(p.requestId), startedAt: now(), status: "streaming" } as Run;
      const words = `(합성 응답 · 실제 번역 아님) ${INTENT_LABEL[draft.intent]} · ${session.mode === "independent" ? "독립 세션이라 과목 자료 없이" : `${courseTitle} 세션에서`} 답합니다: "${(draft.selection?.text ?? draft.text).slice(0, 80)}"`.split(" ");
      const entry: { run: Run; seq: number; timer?: ReturnType<typeof setInterval> } = { run, seq: 0 };
      event(run, entry.seq++, "run.started", { appSessionId: session.appSessionId, cliSessionId: crypto.randomUUID(), mode: session.mode, apiKeySource: "none", tools: [], mcpServers: [] });
      entry.timer = setInterval(() => {
        const word = words.shift();
        if (word !== undefined) return event(run, entry.seq++, "text.delta", { text: `${word} ` });
        clearInterval(entry.timer);
        delete entry.timer;
        if (draft.text.includes("실패")) event(run, entry.seq++, "run.failed", { exitCode: 1, error: { code: "USAGE_LIMIT", message: "Claude 구독 사용량 한도에 도달했습니다.", retryable: true } });
        else event(run, entry.seq++, "run.completed", { exitCode: 0 });
      }, 120);
      runs.set(run.runId, entry);
      update(session.appSessionId, { lastUsedAt: now() });
      return ok({ run });
    },
    // Canned history so the file panel can be tried; nothing touches real files.
    "files.sessionChanges": (p) => ok({
      records: sessions.find((s) => s.appSessionId === p.appSessionId)?.mode === "course"
        ? [{ runId: crypto.randomUUID(), appSessionId: p.appSessionId, recordedAt: now(), snapshotKept: true, externalFolders: [], changes: [
            { key: "notes/summary.md", change: "created", restorable: true },
            { key: "notes/week1.md", change: "modified", restorable: true },
          ] }]
        : [],
    }),
    "files.chooseFolder": (p) => ok({ session: update(String(p.appSessionId), { externalFolders: ["/tmp/synthetic-folder"] }) }),
    "files.removeFolder": (p) => ok({ session: update(String(p.appSessionId), { externalFolders: [] }) }),
    "files.restore": () => ok({ restored: ["notes/week1.md", "notes/summary.md"], skipped: [] }),
    "files.trash": () => ok({ trashed: true }),
    "run.cancel": (p) => {
      const entry = runs.get(String(p.runId));
      if (!entry) return fail("NOT_FOUND", "실행을 찾을 수 없습니다.");
      if (entry.timer) {
        clearInterval(entry.timer);
        delete entry.timer;
        event(entry.run, entry.seq++, "run.cancelled", { processExited: true, artifactsWritten: [] });
      }
      return ok({ run: entry.run });
    },
  };

  window.host = {
    invoke: (channel, payload) => handlers[channel as IpcChannel]?.(payload as Record<string, unknown>) ?? fail("INTERNAL", "합성 모드에서는 지원하지 않습니다."),
    onPush: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
