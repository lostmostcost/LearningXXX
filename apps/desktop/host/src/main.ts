import { conversationTitlePrompt } from "./conversation-title.ts";
import { randomUUID } from "node:crypto";
import { AUDIO_IMPORT_TYPES, AUDIO_MEDIA_TYPES, type HostPush, type MediaAsset } from "@learningxxx/contracts";
import type { CollectionManifest, Course, IpcResult, Recording } from '@learningxxx/contracts';
import { writeFileSync } from "node:fs";
import { ConversationService } from "./conversation-service.ts";
import { CourseWorkspaceService } from "./course-workspace.ts";
import { weekNotes } from "./week-notes.ts";
import { homedir, tmpdir } from "node:os";
import { basename, isAbsolute, join, resolve } from "node:path";
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { courseLabel, duplicateCourseNames, qualifiedCourseTitle } from "@learningxxx/contracts";
import { CanvasClient, CollectionError, createCommonsVideoResolver, createDirectoryStore, KHU_COMMONS_MEDIA_ORIGINS, listActiveCourses } from "@learningxxx/collector";
import { QwenEngine } from "@learningxxx/transcriber";
import { AUTO_CORRECTION_ENGINE, MediaService } from "./media-service.ts";
import { existsSync, statSync, statfsSync } from "node:fs";
import { app, BrowserWindow, Menu, Notification, nativeTheme, protocol, desktopCapturer, dialog, ipcMain, powerMonitor, powerSaveBlocker, safeStorage, session, shell, systemPreferences } from "electron";
import { AttachmentService } from "./attachment-service.ts";
import { runGuiCliProbe } from "./gui-cli-probe.ts";
import { createCliRunner } from "./cli-runner.ts";
import { createClaudeReadiness, openClaudeSetup, FIRST_QUESTION } from "./claude-readiness.ts";
import { Notifier, seoulTime, type Alert } from "./notifier.ts";
import { MenuBar } from "./menu-bar.ts";
import { classesStarting } from "./class-reminder.ts";
import { MailDrafter, mailtoUrl } from "./mail-draft.ts";
import { assignmentDeadlines, buildCalendar, deadlinesFrom, termEndOf } from "./calendar.ts";
import { FileService } from "./file-service.ts";
import { SttRuntimeService } from "./stt-runtime.ts";
import { createHandlers } from "./handlers.ts";
import { LibraryService } from "./library-service.ts";
import { runLmsProbe } from "./lms-probe.ts";
import { lmsSessionReport, runLmsStatusProbe, runLmsWatch } from "./lms-status-probe.ts";
import { CredentialService } from "./credential-service.ts";
import { CredentialStore } from "./credential-store.ts";
import { LAB_LOGIN, LAB_TOKEN } from "./lms-lab-server.ts";
import { activateLmsLab, labAllows, labFetch } from "./lms-lab.ts";
import { installLabClock, parseLabDate } from "../../ui/src/lab-clock.ts";
import { createCanvasHttp, LMS_PARTITION, createLearningXClient, createLmsClient, learningxToken, openLoginWindow, schoolLoginDeps, allowedRedirectFetch, createLearningSources, openLmsItemPage, openLmsWatchWindow, watchWindow, setWatchWindowBackground, closeWatchWindow, windowSignInPage } from "./lms-session.ts";
import { pageSchoolLogin, schoolLogin } from "./school-login.ts";
import { readBuildInfo } from "./build-info.ts";
import { captureRegion } from "./native-capture.ts";
import { createRouter } from "./router.ts";
import { RunHistory } from "./run-history.ts";
import { SessionService } from "./session-service.ts";
import { SessionStore } from "./session-store.ts";
import { TranscriptStore } from "./transcript-store.ts";
import { courseBrief } from "./course-context.ts";
import { LearningStatusService, lectureVideos, summarizeLearning } from "./learning-status.ts";
import { RecordingService } from "./recording-service.ts";
import { LiveTranscription } from "./live-transcription.ts";
import { AudioImporter } from "./audio-import.ts";
import { ChatOutputs } from "./chat-outputs.ts";
import { MemoService } from "./memos.ts";
import { EXTERNAL_TYPES, ExternalMaterials } from "./external-materials.ts";
import { CourseKnowledgeService, SYLLABUS_TITLE } from "./course-knowledge.ts";
import { SyllabusService } from "./syllabus.ts";
import { pdfPageTexts } from "./pdf-text.ts";
import { PdfTranslationService, pdfTranslatePrompt } from "./pdf-translate.ts";
import { applyCorrections, correctionPrompt, createClaudeTextRunner, createReadableRunner, mentionsPrompt, parseMentions, parseTranslation, translatePrompt } from "./readable-note.ts";
import { AutomationService, lecturePlan } from "./automation.ts";
import { CatchUpService } from "./catch-up.ts";
import { WatchQueueService } from "./watch-queue.ts";
import { createLmsPlayer } from "./lms-player.ts";
import { StudyNotes } from "./study-notes.ts";
import { buildBriefing } from "./briefing.ts";
import { ClaudeConnection, notInstalled, PluginFolder } from "./mcp/connection.ts";
import { LocalMcp } from "./mcp/local-server.ts";
import { PLUGIN_NAME, pluginFiles } from "./mcp/plugin.ts";
import { PdfTexts } from "./mcp/search.ts";
import { StudentFiles, type StudentFilesOptions } from "./student-files.ts";
import { RecordingRemote } from "./recording-remote.ts";
import { WorkingCopy } from "./working-copy.ts";
import { createToolRunner, toolError } from "./mcp/run-tools.ts";
import { BACKGROUND_ARG } from "./mcp/wire.ts";
import { summaryFiles } from "./drive/summary-files.ts";
import { OwnTasks } from "./own-tasks.ts";
import { Timetable } from "./timetable.ts";
import { Submissions } from "./submissions.ts";
import { Preferences } from "./preferences.ts";
import { runFilesSmoke, runUiSmoke } from "./ui-smoke.ts";
import { allowsRendererPermission, WEB_PREFERENCES, WINDOW_SIZE } from "./window-options.ts";
import { agentFixture, agentFlow, agentMode, attachAgent, startFixtureAgent } from './agent-runtime.ts';
import { assertAgentProfile } from './agent-profile.ts';
import { AssignmentDirectory, ASSIGNMENT_FILE_TYPES, isSupportedAssignmentFile } from "./assignment-directory.ts";
import { AssignmentWorkspaces } from "./assignment-workspaces.ts";
import { assignmentSources } from "./assignment-sources.ts";
import { ASSIGNMENT_CSP, printAssignment } from "./assignment-printer.ts";
import { ArtifactWorkflows, type ArtifactEngine } from './artifact-workflows.ts';
import { ArtifactRuntimes } from './artifact-runtime.ts';
import { artifactSources } from './artifact-sources.ts';
import { runArtifactVoiceSmoke } from './artifact-smoke.ts';
import { learningDoc, syllabusDoc } from "./drive/course-docs.ts";
import { DriveSync } from "./drive/drive-sync.ts";
import { prepareRecords } from "./drive/app-records.ts";
import { lostRecord } from "./drive/lost-records.ts";
import { loadOAuthClient } from "./drive/google-auth.ts";
import { projectCourse, termLabel, type Category, type CourseProjection } from "./drive/projection.ts";
import { mediaWeek } from "./week-notes.ts";

protocol.registerSchemesAsPrivileged([{ scheme: 'assignment-preview', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

const INVOKE_CHANNEL = "host:invoke";
const PUSH_CHANNEL = "host:push";
const PRIVACY_PANES = {
  screen: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
  microphone: "x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone",
} as const;
// Keep the legacy internal app name: Electron uses it for userData and macOS Safe Storage.
// dist/main.cjs → repository root. WBS-099: the packaged app mirrors the same layout under
// Contents/Resources/app, so files are found from the bundle, never from a source checkout.
const appRoot = resolve(__dirname, "../../../..");
const brandIcon = join(appRoot, "assets/branding/yolo-univ-icon.png");
const uiEntry = join(__dirname, "../../ui/dist/index.html");
const agent = agentMode();
const labDate = process.argv.find(arg => arg.startsWith('--agent-lms-date='))?.slice('--agent-lms-date='.length);
const labVisible = process.argv.includes('--agent-lms-visible');
const labSignedOut = process.argv.includes('--agent-lms-signed-out');
if (labDate !== undefined && process.argv.some(arg => arg.startsWith("--") && !arg.startsWith("--agent-"))) throw new Error("LMS lab cannot run with other diagnostic modes");
if ((labDate !== undefined && agent !== 'local') || ((labSignedOut || labVisible) && labDate === undefined)) throw new Error('LMS lab requires local agent mode and an explicit date');
const labTime = labDate === undefined ? undefined : parseLabDate(labDate);
const flow = agent ? agentFlow() : 'debug';
const uiUrl = pathToFileURL(uiEntry);
if (agent && flow === 'assist') uiUrl.searchParams.set('agentFlow', flow);
// The synthetic LMS records a synthetic tone; this Mac's microphone is never opened there.
if (labTime !== undefined) app.commandLine.appendSwitch('use-fake-device-for-media-stream');
const agentOutput = process.argv.find(a => a.startsWith('--agent-output='))?.slice('--agent-output='.length);
if (agent) {
  const profile = process.argv.find(a => a.startsWith('--agent-profile='))?.slice('--agent-profile='.length);
  if (!profile || !agentOutput || !isAbsolute(profile)) throw new Error('Agent requires a dedicated profile and output directory');
  const testProfile = assertAgentProfile(profile, labTime === undefined ? 'learningxxx-agent' : 'learningxxx-lms-lab');
  app.setPath('userData', testProfile);
  app.setPath('sessionData', testProfile);
}
const nativeRequired = () => { throw Object.assign(new Error('NATIVE_REQUIRED'), { appError: { code: 'SCOPE_VIOLATION', message: 'NATIVE_REQUIRED: 이 단계는 실제 앱의 파일 선택·시스템 권한·외부 창에서 직접 확인해야 합니다. CLI로 건너뛰지 않습니다.', retryable: false } }); };
const agentNativeChannels = new Set([
  'mail.open',
  'attachments.chooseLocal', 'attachments.capture', 'files.chooseFolder', 'files.trash',
  'materials.choose', 'media.chooseAudio', 'media.open', 'recording.start', 'learning.watch', 'learning.openQuiz',
  'app.openSettings', 'app.claudeSetup', 'app.claudeAsk', 'app.setLoginItem', 'calendar.export', 'submit.choose',
  'assignment.showPdf', 'artifacts.open', 'chat.showOutput',
]);
let closing = false;
/** Set once the app is ready: what to do when the last window closes, and how to bring the window back. */
let lastWindowClosed: (() => void) | undefined;
let reopenUi: (() => void) | undefined;
/** Closing the window while it records only hides it. */
let recordingNow: (() => boolean) | undefined;
/** The app's own window, while it exists; `hiddenByClose`: closed by the student during a recording. */
let uiWindow: BrowserWindow | undefined, hiddenByClose = false;

/** `quiet`: shown behind what the student is doing, e.g. when their Claude Code starts a recording. */
function createWindow(quiet = false): BrowserWindow {
  const window = new BrowserWindow({
    ...WINDOW_SIZE,
    useContentSize: !!agent,
    show: false,
    title: "YOLO UNIV",
    icon: brandIcon,
    webPreferences: { ...WEB_PREFERENCES, backgroundThrottling: !agent, preload: join(__dirname, "../src/preload.cjs") },
  });
  uiWindow = window; hiddenByClose = false;
  window.on("closed", () => { if (uiWindow === window) uiWindow = undefined; });
  window.on("show", () => { hiddenByClose = false; });
  // The window only ever shows the bundled UI.
  window.webContents.on("will-navigate", (event) => event.preventDefault());
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (!agent && url.startsWith("https://")) void shell.openExternal(url);
    return { action: "deny" };
  });
  if (!agent || labVisible) window.once("ready-to-show", () => quiet ? window.showInactive() : window.show());
  // The window holds the microphone: closed, it would end the lecture's recording without a word.
  window.on("close", (event) => {
    if (agent || closing || !recordingNow?.()) return;
    event.preventDefault(); hiddenByClose = true;
    // A full-screen window hidden at once would leave a black screen behind.
    if (window.isFullScreen()) { window.once("leave-full-screen", () => window.hide()); window.setFullScreen(false); } else window.hide();
    if (Notification.isSupported()) new Notification({ title: "녹음은 계속됩니다", body: "메뉴 막대의 YOLO UNIV에서 녹음을 끝낼 수 있습니다." }).show();
  });
  void window.loadURL(uiUrl.href);
  return window;
}

// One app per Mac account: two copies would share the same recordings and
// transcription queue. Diagnostic runs (smoke, probes) are exempt.
const diagnostic = process.argv.some((arg) => /^--(artifact-voice-smoke|ui-smoke|files-smoke|probe-out|lms-probe|lms-status-probe|lms-watch|learning-status-dump|school-login-check|assignment-submit)=/.test(arg));
if (!diagnostic && !app.requestSingleInstanceLock()) {
  app.exit(agent ? 1 : 0);
} else if (!diagnostic) {
  // Launching again brings the open window forward instead of starting a second copy.
  app.on("second-instance", (_event, argv) => {
    if (closing || argv.includes(BACKGROUND_ARG)) return;
    const window = BrowserWindow.getAllWindows()[0];
    if (!window) { if (!agent) reopenUi?.(); return; }
    if (window.isMinimized()) window.restore();
    if (agent) return;
    window.show();
    window.focus();
  });
}

app.whenReady().then(async () => {
  if (!diagnostic && !app.hasSingleInstanceLock()) return;
  if (agent && !labVisible) app.dock?.hide();
  if (agent === 'fixture') { await startFixtureAgent(uiEntry, agentOutput!, flow, agentFixture()); return; }
  if (labTime !== undefined) {
    installLabClock(labTime);
    await activateLmsLab(LMS_PARTITION, app.getPath('userData'), join(__dirname, '..'), labSignedOut);
    uiUrl.searchParams.set('labTime', String(Date.now()));
  }
  const probeOut = process.argv.find((arg) => arg.startsWith("--probe-out="))?.split("=")[1];
  if (probeOut !== undefined) {
    await runGuiCliProbe(probeOut, "/opt/homebrew/bin/claude", tmpdir());
    app.quit();
    return;
  }
  const lmsProbeOut = process.argv.find((arg) => arg.startsWith("--lms-probe="))?.split("=")[1];
  if (lmsProbeOut !== undefined) {
    await runLmsProbe(lmsProbeOut);
    app.quit();
    return;
  }
  const dataRoot = join(app.getPath("userData"), "data");
  // Records brought back from Drive for services that read theirs once, before any of them does.
  // Never in the way of opening the app: what could not be put in place stays set aside for the next start.
  if (!diagnostic) try { prepareRecords(dataRoot); } catch (error) { console.error("[drive] records not prepared:", error instanceof Error ? error.message : error); }
  let sessions: SessionService;
  let loginWindow: BrowserWindow | undefined;
  // Sign-in steps and HTTP statuses go to the terminal (never IDs, passwords or cookie values).
  const schoolDeps = () => schoolLoginDeps((step) => console.warn("[school-login]", step));
  const credentials = new CredentialService({
    store: new CredentialStore(join(app.getPath("userData"), labTime === undefined ? "credentials.bin" : "synthetic-credentials.json"), labTime !== undefined ? {
      available: () => true, encrypt: text => Buffer.from(text), decrypt: data => data.toString(),
    } : {
      available: () => safeStorage.isEncryptionAvailable(),
      encrypt: (plain) => safeStorage.encryptString(plain),
      decrypt: (data) => safeStorage.decryptString(data),
    }),
    login: (schoolId, password) => labTime !== undefined && schoolId !== LAB_LOGIN.id
      ? Promise.resolve("rejected") : schoolLogin(schoolDeps(), schoolId, password),
    signedIn: async () => (await learningxToken()) !== undefined,
    checkCanvasToken: async (token) => {
      if (labTime !== undefined && token !== LAB_TOKEN) return "rejected";
      try {
        await new CanvasClient({ getAuthHeaders: async () => ({ Authorization: `Bearer ${token}` }), ...(labFetch() ? { fetch: labFetch()! } : {}) }).getObject("/api/v1/users/self");
        return "ok";
      } catch (error) {
        return error instanceof CollectionError && error.appError.code === "AUTH_REQUIRED" ? "rejected" : "failed";
      }
    },
  });
  const artifactSmoke = process.argv.find(arg => arg.startsWith('--artifact-voice-smoke='))?.slice('--artifact-voice-smoke='.length);
  if (artifactSmoke !== undefined) {
    try {
      const catalogOnly = process.argv.includes('--catalog-only');
      await runArtifactVoiceSmoke(artifactSmoke, credentials, join(appRoot, 'packages/learning-artifacts'), join(__dirname, '..'), catalogOnly);
      console.log(catalogOnly ? 'PASS: read-only voice catalog checked; no TTS' : 'PASS: one real Korean HeyGen narration rendered to MP4; synthetic plan, no model call');
      app.exit(0);
    } catch {
      // Provider errors and credential-bearing exception objects never reach logs.
      console.error('FAIL: explicit voice smoke did not complete; no automatic retry');
      app.exit(1);
    }
    return;
  }
  // WBS-071/083: preferred language and automation settings.
  const preferences = new Preferences(join(dataRoot, "preferences.json"));
  // WBS-100: one theme for every window, the native frame and dialogs; "system" follows macOS.
  // Set before any window opens so the first paint already has it.
  nativeTheme.themeSource = preferences.get().theme;
  preferences.onChange((value) => { nativeTheme.themeSource = value.theme; });
  // WBS-083: the automatic steps; created once everything they use exists.
  let automation: AutomationService | undefined;
  // WBS-119: the dashboard's one-touch catch-up (LMS view records, lecture downloads, transcription).
  let catchUp: CatchUpService | undefined;
  let watchQueue: WatchQueueService | undefined;
  // WBS-088: the student's own files, added to the served course material (declared before the library uses it).
  let externals: ExternalMaterials | undefined;
  // Per-course assignment directory (reference / AI draft / LMS & app submissions).
  let assignmentDir: AssignmentDirectory | undefined;
  // Google Drive sync (declared before the library, which starts a sync after each collection).
  let driveSync: DriveSync | undefined;
  // Alerts: deadlines and new LMS items (declared before the library reports runs).
  let notifier: Notifier | undefined;
  let refreshMenuBar: (() => Promise<void>) | undefined;
  /** How the last whole collection went, for the menu bar. */
  let syncNote: string | undefined;
  /** `~/YOLO UNIV`, all courses; nothing while Claude Code is not connected. */
  let refreshWorkingCopy: (() => Promise<void>) | undefined;
  const library = new LibraryService({
    root: join(dataRoot, "library"),
    extend: (manifest) => externals ? externals.merge(manifest) : Promise.resolve(manifest),
    client: () => createLmsClient(() => credentials.canvasToken()),
    ensureSignedIn: () => credentials.ensureSignedIn(),
    discoverCourses: listActiveCourses,
    learningx: createLearningXClient,
    onProgress: (syncRun) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: "collection.progress", syncRun });
      if (syncRun.courseId && (syncRun.status === "succeeded" || syncRun.status === "partial")) automation?.changed(syncRun.courseId);
      if (syncRun.courseId && (syncRun.status === "succeeded" || syncRun.status === "partial")) void notifier?.checkNew([syncRun.courseId]).catch(() => undefined);
    },
    onFinished: ({ courses, failed, signIn }) => {
      const at = seoulTime(new Date().toISOString());
      if (!signIn) {
        void (assignmentDir ? assignmentDir.syncSubmissions().catch(() => undefined) : Promise.resolve())
          .finally(() => void driveSync?.trigger());
      }
      syncNote = signIn ? `${at} 수집 멈춤 · 학교 로그인이 필요합니다` : failed === 0 ? `${at} 수집 완료` : failed < courses ? `${at} 수집 일부 완료 (${courses - failed}/${courses}과목)` : `${at} 수집 실패`;
      void refreshMenuBar?.();
      void refreshWorkingCopy?.().catch(() => undefined);
    },
    // One login window at a time; the user signs in there and runs collection again.
    openLogin: () => {
      if (agent && !labVisible) nativeRequired();
      if (loginWindow && !loginWindow.isDestroyed()) return void loginWindow.focus();
      loginWindow = openLoginWindow();
    },
  });
  await library.init();
  externals = new ExternalMaterials({
    root: join(dataRoot, "external-materials"), accountKey: () => library.accountKey(), store: createDirectoryStore(join(dataRoot, "library")),
    collected: (courseId) => library.manifest(courseId),
    chooseFiles: async () => {
      const picked = await dialog.showOpenDialog({ title: "추가할 자료 선택", properties: ["openFile", "multiSelections"], filters: [{ name: "학습 자료", extensions: Object.keys(EXTERNAL_TYPES) }] });
      return picked.canceled ? undefined : picked.filePaths;
    },
  });
  assignmentDir = new AssignmentDirectory({
    root: join(dataRoot, "assignment-files"),
    libraryRoot: join(dataRoot, "library"),
    accountKey: () => library.accountKey(),
    store: createDirectoryStore(join(dataRoot, "library")),
    manifest: (courseId) => library.manifest(courseId),
    courses: () => library.courses(),
    canvasClient: () => createLmsClient(() => credentials.canvasToken()),
    choosePaths: async (mode) => {
      if (agent) nativeRequired();
      const picked = await dialog.showOpenDialog({
        title: mode === "folder" ? "가져올 과제 폴더 선택" : "과제 파일 선택",
        properties: mode === "folder" ? ["openDirectory", "multiSelections"] : ["openFile", "multiSelections"],
        ...(mode === "files" ? { filters: [{ name: "과제·학습 파일", extensions: Object.keys(ASSIGNMENT_FILE_TYPES) }] } : {}),
      });
      return picked.canceled ? undefined : picked.filePaths;
    },
    show: async (path, how) => {
      if (agent) nativeRequired();
      if (how === "reveal") shell.showItemInFolder(path);
      else { const error = await shell.openPath(path); if (error) throw new Error("과제 파일을 열지 못했습니다."); }
    },
    onChanged: () => { void driveSync?.trigger(); },
  });
  // WBS-056 check: the sign-in session before and after one sign-in with the saved details.
  // Writes cookie names and HTTP statuses only.
  const loginCheck = process.argv.find((arg) => arg.startsWith("--school-login-check="))?.split("=")[1];
  if (loginCheck !== undefined) {
    const before = await lmsSessionReport();
    const hidden = new BrowserWindow({ show: false, webPreferences: { partition: "persist:lms", sandbox: true, contextIsolation: true } });
    const ok = await credentials.signInAgain((id, pw) => pageSchoolLogin(schoolDeps(), windowSignInPage(hidden.webContents), id, pw));
    hidden.destroy();
    const after = await lmsSessionReport();
    writeFileSync(loginCheck, `${JSON.stringify({ before, signInAgain: ok, after }, null, 2)}\n`);
    app.quit();
    return;
  }
  // WBS-054 read-only measurement modes; see lms-status-probe.ts.
  const statusProbeOut = process.argv.find((arg) => arg.startsWith("--lms-status-probe="))?.split("=")[1];
  const watchOut = process.argv.find((arg) => arg.startsWith("--lms-watch="))?.split("=")[1];
  if (statusProbeOut !== undefined || watchOut !== undefined) {
    const ensureSignedIn = () => credentials.ensureSignedIn();
    if (statusProbeOut !== undefined) {
      await runLmsStatusProbe(statusProbeOut, { ensureSignedIn, learningxToken, canvas: () => createLmsClient(() => credentials.canvasToken()), courses: () => library.courses() });
    } else {
      await runLmsWatch(watchOut!, { ensureSignedIn });
    }
    app.quit();
    return;
  }
  // WBS-058 check: one assignment submission through the same code as the app's 제출 button,
  // with the file given here instead of the file dialog. Without --submit-confirm it only reads
  // the assignment (nothing is sent). Writes step statuses and the LMS result, never tokens.
  const submitOut = process.argv.find((arg) => arg.startsWith("--assignment-submit="))?.slice("--assignment-submit=".length);
  if (submitOut !== undefined) {
    const arg = (name: string) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3);
    const steps: { step: string; status: number }[] = [];
    const trace = (step: string, status: number) => { steps.push({ step, status }); };
    let report: Record<string, unknown>;
    try {
      await credentials.ensureSignedIn();
      const check = new Submissions({
        root: join(dataRoot, "submissions"), accountKey: () => library.accountKey(), manifest: (courseId) => library.manifest(courseId),
        http: () => createCanvasHttp(() => credentials.canvasToken()), chooseFile: async () => undefined,
      });
      const plan = await check.prepare(arg("submit-course") ?? "", arg("submit-resource") ?? "", arg("submit-file") ?? "", trace);
      report = { canvasToken: credentials.canvasToken() !== undefined, plan: { ...plan, planId: undefined } };
      if (process.argv.includes("--submit-confirm") && plan.planId && !plan.problem) report.result = await check.confirm(plan.planId, trace);
    } catch (error) {
      report = { error: (error as { appError?: unknown }).appError ?? String(error) };
    }
    writeFileSync(submitOut, `${JSON.stringify({ ...report, steps }, null, 2)}\n`);
    app.quit();
    return;
  }
  const attachments = new AttachmentService({
    capture: () => captureRegion({
      permission: () => systemPreferences.getMediaAccessStatus("screen"),
      // WBS-080: a screen source query is what makes macOS ask and list the app under Screen Recording.
      requestAccess: async () => { await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 1, height: 1 } }); },
    }),
    dataRoot, getSession: (id) => sessions.get(id), accountKey: () => library.accountKey(),
    readAsset: (courseId, assetId) => library.attachmentSource(courseId, assetId),
    chooseLocal: async () => {
      const selected = await dialog.showOpenDialog({ title: "첨부할 파일 선택", properties: ["openFile"], filters: [{ name: "학습 자료", extensions: ["pdf", "txt", "md", "csv", "json", "png", "jpg", "jpeg", "webp"] }] });
      return selected.canceled ? undefined : selected.filePaths[0];
    },
  });
  sessions = new SessionService({
    dataRoot,
    attachments,
    store: new SessionStore(join(dataRoot, "app-state.json")),
    transcripts: new TranscriptStore(join(dataRoot, "transcripts")),
    courseContext: async (courseId, materialsDir) => {
      const found = await library.materials(courseId, materialsDir);
      if (!found) return undefined;
      return {
        brief: courseBrief(found.manifest, { dir: materialsDir, entries: found.entries }),
        paths: new Map(found.entries.map((e) => [e.assetId, { path: e.path, textPath: e.textPath }])),
      };
    },
    startCli: createCliRunner(),
    history: (now) => new RunHistory(join(dataRoot, "history"), now),
    onEvent: (event) => {
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: "run.event", event });
    },
  });

  const files = new FileService({
    dataRoot,
    sessions,
    history: sessions.history!,
    chooseFolder: async () => {
      const picked = await dialog.showOpenDialog({ title: "작업 폴더 선택", properties: ["openDirectory", "createDirectory"] });
      return picked.canceled ? undefined : picked.filePaths[0];
    },
    confirmTrash: async (path) => {
      const { response } = await dialog.showMessageBox({
        type: "warning",
        message: "이 파일을 휴지통으로 옮길까요?",
        detail: path,
        buttons: ["취소", "휴지통으로 이동"],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
    trash: (path) => shell.trashItem(path),
  });
  const startCli = createCliRunner(process.env, undefined, join(dataRoot, 'cli-text-compatibility'));
  const claudeReadiness = createClaudeReadiness({ env: process.env, home: homedir() });
  const claudeText = createClaudeTextRunner(startCli, join(dataRoot, "readable-runs"));
  // WBS-072: the original is looked up through the manifest and re-hashed, like any viewer request.
  const pdfTranslations = new PdfTranslationService({
    root: join(dataRoot, "pdf-translations"), accountKey: () => library.accountKey(),
    original: async (courseId, assetId) => {
      const asset = (await library.manifest(courseId))?.items.flatMap((i) => i.assets).find((a) => a.id === assetId);
      const { bytes, mediaType } = await library.asset({ courseId, assetId });
      return { bytes, mediaType, sha256: asset?.sha256 ?? "" };
    },
    translate: async ({ language, lines, signal }) => parseTranslation(await claudeText({ prompt: pdfTranslatePrompt(language, lines), what: "PDF 번역", signal }), lines.length),
  });
  let media: MediaService;
  const sttRoot = join(app.getPath("userData"), "stt");
  // WBS-101: windows of a few minutes, one engine process at a time for the whole app; finished windows are kept.
  const engine = new QwenEngine({ python: join(sttRoot, ".venv/bin/python"), script: join(appRoot, "services/transcriber/python/transcribe.py"), modelHome: join(sttRoot, "hf"), partsRoot: join(sttRoot, "parts") });
  let stt: SttRuntimeService;
  let transcribeSetting = preferences.get().automation.transcribe;
  // WBS-101: transcription while recording, only when transcription is on, not paused, and the engine is ready.
  const live = new LiveTranscription({
    root: join(dataRoot, "media", "live"), window: engine.window,
    transcribe: (wav, signal, onProgress, context) => stt.run(() => engine.transcribeWav(wav, signal, onProgress, context)),
    contextFor: async (recordingId) => (await library.manifest(recordings.courseOf(recordingId)))?.items.map((i) => i.resource.title).join("\n").slice(0, 4000) ?? "",
    enabled: () => transcribeSetting && stt.isReady() && !media.transcriptionPaused(),
  });
  /** The menu bar and the Dock say that a recording runs, also with no window in sight. */
  let showRecording: ((recording: Recording | undefined) => void) | undefined;
  const recordings = new RecordingService({
    dataRoot,
    live,
    micPermission: async () => {
      if (labTime !== undefined) return "granted";
      const status = systemPreferences.getMediaAccessStatus("microphone");
      if (status === "granted") return "granted";
      if (status === "not-determined") return (await systemPreferences.askForMediaAccess("microphone")) ? "granted" : "denied";
      return "denied";
    },
    freeBytes: (path) => {
      const stats = statfsSync(path);
      return stats.bavail * stats.bsize;
    },
    onActive: (recording) => showRecording?.(recording),
    onOriginalConfirmed: (asset) => { void media.register(asset).catch(() => { /* Durable originals are reconciled on refresh/startup. */ }); },
    onStopped: (recording, asset) => {
      void media.authorize(recording.courseId).then(() => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: "recording.stopped", recording, ...(asset ? { asset } : {}) });
      }).catch(() => undefined);
    },
  });
  recordingNow = () => recordings.activeId !== undefined;
  stt = new SttRuntimeService({ root: sttRoot, source: join(appRoot, "services/transcriber"), model: String(engine.parameters.model), onReady: async () => { if (library.accountKey()) await media.retryUnavailable(); } });
  media = new MediaService({
    dataRoot, accountKey: () => library.accountKey(), courses: () => library.courses(),
    originals: () => recordings.originals(), recordings: (courseId) => recordings.list({ courseId }).recordings,
    // WBS-101: an original made from a live recording takes its finished windows instead of starting over.
    engine: { info: engine.info, parameters: engine.parameters, transcribe: input => stt.run(async () => {
      input.signal.throwIfAborted();
      return (input.sourceSha256 ? await live.take(input.sourceSha256, input.signal, input.onProgress) : undefined) ?? engine.transcribe(input);
    }), committed: (sha) => live.release(sha) },
    contextFor: async (asset) => (await library.manifest(asset.courseId))?.items.map((i) => i.resource.title).join("\n").slice(0, 4000) ?? "",
    // WBS-069: readable notes through the official CLI, in the most restricted (independent) mode.
    readable: createReadableRunner(startCli, join(dataRoot, "readable-runs")),
    // WBS-070: the same restricted runner; the answer is checked against the transcript.
    // WBS-071: one batch of sentences per request.
    translate: async ({ language, lines, signal }) => parseTranslation(await claudeText({ prompt: translatePrompt(language, lines), what: "번역", signal }), lines.length),
    mentions: async ({ title, text, transcript, signal }) => parseMentions(await claudeText({ prompt: mentionsPrompt(title, text), what: "과제·시험 안내 찾기", signal }), transcript),
    // WBS-083: automatic correction, and the hook that starts the automatic steps.
    // WBS-129: Claude returns only the fixed sentences; their small changes are applied to the original.
    correct: async ({ title, context, lines, signal }) => applyCorrections(await claudeText({ prompt: correctionPrompt(title, context, lines), what: "자동 교정", signal }), lines),
    onTranscribed: (input) => automation?.transcribed(input),
    openOriginal: async (path) => { const error = await shell.openPath(path); if (error) throw new Error("원본을 여는 시스템 플레이어를 확인하세요."); },
    videos: async (course) => {
      await credentials.ensureSignedIn();
      const modules = await createLearningXClient().modules(course.sourceCourseId);
      return lectureVideos(modules);
    },
    video: (_course, contentId) => {
      // WBS-116: the player's MP4 comes from the Commons CDN when no download link is offered.
      const allowedOrigins = ["https://commons.khu.ac.kr", ...KHU_COMMONS_MEDIA_ORIGINS];
      const fetch = allowedRedirectFetch(allowedOrigins);
      return { fetch, resolveSource: createCommonsVideoResolver({ contentId, fetch, playerMediaOrigins: KHU_COMMONS_MEDIA_ORIGINS }), allowedOrigins };
    },
  });
  // WBS-077: recordings the student made elsewhere, picked as audio files.
  const importer = new AudioImporter({
    chooseFiles: async () => {
      const picked = await dialog.showOpenDialog({ title: "가져올 녹음 파일 선택", properties: ["openFile", "multiSelections"], filters: [{ name: "녹음 파일", extensions: [...AUDIO_IMPORT_TYPES] }] });
      return picked.canceled ? undefined : picked.filePaths;
    },
    store: async ({ type, ...input }) => {
      const { asset } = recordings.importOriginal({ ...input, mediaType: AUDIO_MEDIA_TYPES[type], ext: type, recordingId: randomUUID(), assetId: randomUUID() });
      await media.register(asset);
      return asset;
    },
    // Recordings sent through Drive's 받은 녹음 folder (the owner's LMS server experiment).
    inbox: () => driveSync?.inbox() ?? [],
    onInboxImported: (driveId) => driveSync?.inboxImported(driveId),
  });
  // Recordings cut off by a quit or crash are confirmed from what reached the disk.
  await recordings.recover().catch(() => undefined);
  // WBS-101: then live work continues, or goes when its recording or original is gone.
  live.prune((id) => recordings.activeId === id, (sha) => recordings.originals().some((a) => a.sha256 === sha));
  // A corrupt media catalog must not prevent the UI from opening to show its error.
  if (library.accountKey()) await media.recover().catch(() => undefined);
  // Jobs that failed only because the engine was missing run again once it is
  // ready, also when it was prepared in an earlier run (onReady fires only
  // right after preparing in this one).
  void stt.status(true).then(async (s) => {
    if (s.state === "ready" && library.accountKey()) await media.retryUnavailable();
  }).catch(() => undefined);
  let conversations: ConversationService;
  // WBS-078: what the app keeps per week (transcripts, notes, assignment/notice text) goes into the course folder too.
  const seoul = (utc: string) => new Date(utc).toLocaleString('ko-KR', { timeZone: 'Asia/Seoul', month: 'long', day: 'numeric', weekday: 'short', hour: '2-digit', minute: '2-digit' });
  const notesFor = async (courseId: string) => {
    const manifest = await library.manifest(courseId);
    if (!manifest) return [];
    const listed = await media.list(courseId).catch(() => undefined);
    return weekNotes({
      manifest, media: listed, formatTime: seoul,
      doc: async (assetId, kind) => (await media.importedDoc(courseId, assetId, kind).catch(() => undefined))?.text,
      learning: await learning.status(courseId).catch(() => undefined),
      mentions: (await media.mentions(courseId).catch(() => undefined))?.mentions,
    });
  };
  // WBS-107: the syllabus read by the app (school page linked from the LMS, LMS text, posted files), read only.
  const syllabus = new SyllabusService({
    root: join(dataRoot, 'syllabus'), ...(labFetch() ? { fetch: labFetch()! } : {}), accountKey: () => library.accountKey(), manifest: (courseId) => library.manifest(courseId),
    asset: async (courseId, assetId) => (await library.asset({ courseId, assetId })).bytes, pdfPages: (bytes) => pdfPageTexts(bytes),
  });
  // WBS-082: course.md, made on request from the syllabus, the material list and the transcripts.
  const knowledge = new CourseKnowledgeService({
    root: join(dataRoot, 'course-knowledge'), accountKey: () => library.accountKey(),
    sources: async (courseId) => {
      const manifest = await library.manifest(courseId);
      if (!manifest) return undefined;
      const syllabusFiles: { title: string; text: string }[] = [];
      for (const item of manifest.items) {
        if (syllabusFiles.length >= 3) break;
        for (const asset of item.assets) {
          if (asset.mediaType !== 'application/pdf' || !(SYLLABUS_TITLE.test(item.resource.title) || SYLLABUS_TITLE.test(asset.originalName))) continue;
          const pages = await library.asset({ courseId, assetId: asset.id }).then((a) => pdfPageTexts(a.bytes)).catch(() => undefined);
          if (pages?.some((p) => p.trim())) syllabusFiles.push({ title: asset.originalName, text: pages.slice(0, 15).join('\n\n') });
        }
      }
      for (const read of await syllabus.text(courseId)) if (!syllabusFiles.some((f) => f.title === read.title)) syllabusFiles.push(read);
      return { manifest, notes: await notesFor(courseId), syllabusFiles };
    },
    write: ({ prompt, signal }) => claudeText({ prompt, what: '과목 정리 파일 만들기', signal }),
  });
  // WBS-086: the student's memos; also given to the course chat by week.
  const memos = new MemoService({
    root: join(dataRoot, 'memos'), accountKey: () => library.accountKey(), manifest: (courseId) => library.manifest(courseId),
    notes: (courseId) => notesFor(courseId), summary: (courseId) => knowledge.markdown(courseId),
    write: ({ prompt, signal }) => claudeText({ prompt, what: '메모 정리', signal }),
  });
  // WBS-083: review/preview notes per week, and the automation runner.
  const mailDrafter = new MailDrafter({
    course: async (courseId) => (await library.manifest(courseId))?.course.title,
    syllabus: (courseId) => syllabus.get(courseId),
    write: ({ prompt, signal }) => claudeText({ prompt, what: '교수님 메일 초안', signal }),
  });
  const study = new StudyNotes({
    root: join(dataRoot, 'study-notes'), accountKey: () => library.accountKey(), manifest: (courseId) => library.manifest(courseId),
    notes: async (courseId) => [...await notesFor(courseId), ...await memos.notes(courseId)], summary: (courseId) => knowledge.markdown(courseId),
    pdfText: async (courseId, weekId) => {
      const out: { title: string; text: string }[] = [];
      for (const item of (await library.manifest(courseId))?.items.filter((i) => i.resource.weekId === weekId) ?? []) {
        for (const asset of item.assets.filter((a) => a.mediaType === 'application/pdf')) {
          if (out.length >= 3) return out;
          const pages = await library.asset({ courseId, assetId: asset.id }).then((a) => pdfPageTexts(a.bytes)).catch(() => undefined);
          if (pages?.some((p) => p.trim())) out.push({ title: asset.originalName, text: pages.slice(0, 15).join('\n').slice(0, 10_000) });
        }
      }
      return out;
    },
    write: ({ prompt, signal }) => claudeText({ prompt, what: '복습·예습 노트', signal }),
  });
  const weekByLabel = async (courseId: string, label: string | undefined) => label ? (await library.manifest(courseId))?.weeks.find((w) => w.label === label)?.id : undefined;
  // WBS-058: assignment submission; rules the student confirmed are checked every minute.
  const submissions = new Submissions({
    root: join(dataRoot, 'submissions'), accountKey: () => library.accountKey(), manifest: (courseId) => library.manifest(courseId),
    http: () => createCanvasHttp(() => credentials.canvasToken()),
    chooseFile: async () => { const picked = await dialog.showOpenDialog({ title: '제출할 파일 선택', properties: ['openFile'] }); return picked.canceled ? undefined : picked.filePaths[0]; },
    onAuto: (r) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send(PUSH_CHANNEL, { kind: 'submit.auto', ...r }); },
    onSubmitted: async (info) => {
      await assignmentDir?.recordAppSubmission({
        courseId: info.courseId,
        assignmentResourceId: info.resourceId,
        fileName: info.fileName,
        mediaType: info.contentType,
        bytes: info.bytes,
        attempt: info.attempt,
        submittedAt: info.submittedAt,
      }).catch(() => undefined);
    },
  });
  const submitTimer = setInterval(() => { void submissions.tick().catch(() => undefined); }, 60_000);
  // WBS-085: class times (the student's own, else from course.md).
  const ownTasks = new OwnTasks({ root: join(dataRoot, 'own-tasks'), accountKey: () => library.accountKey(), onChange: () => {
    for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: 'tasks.changed' });
    void driveSync?.trigger();
  } });
  /** To-dos, deadlines and new notices of the current school account, as the home screen counts them. */
  const briefing = async (noticeDays?: number) => {
    const account = library.accountKey(), own = await ownTasks.list();
    const sources = await Promise.all((await library.courses()).filter((c) => c.accountKey === account).map(async (course) => ({
      course, status: await learning.status(course.id).catch(() => undefined), manifest: await library.manifest(course.id).catch(() => undefined),
    })));
    return buildBriefing({ sources, own: own.tasks, hidden: new Set(own.hidden ?? []), now: new Date(), ...(noticeDays ? { noticeDays } : {}) });
  };
  let runTool: ReturnType<typeof createToolRunner> | undefined;
  const localMcp = new LocalMcp({ userData: app.getPath("userData"), run: (tool, args) => runTool!(tool, args) });
  const claudeConnection = new ClaudeConnection({
    mcp: localMcp, blocked: () => notInstalled(process.execPath),
    // A test run never writes into this Mac user's own Claude Code.
    folder: new PluginFolder(join(agent ? join(app.getPath("userData"), "claude-config") : process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude"), "skills", PLUGIN_NAME)),
    files: () => pluginFiles({
      source: join(__dirname, "../claude-plugin"), version: app.getVersion(), command: process.execPath,
      args: [join(__dirname, "mcp-relay.cjs"), ...(agent ? [`--profile=${app.getPath("userData")}`] : [])], env: { ELECTRON_RUN_AS_NODE: "1" },
    }),
  });
  const timetable = new Timetable({ root: join(dataRoot, 'timetable'), accountKey: () => library.accountKey(), courses: () => library.courses(), found: async (courseId) => {
    // WBS-107: the syllabus's stated times first (read from the school the first time), else course.md's.
    const stated = await syllabus.meetings(courseId, true);
    return stated.length ? { meetings: stated, source: 'syllabus' as const } : { meetings: (await knowledge.get(courseId)).meetings, source: 'course_md' as const };
  } });
  automation = new AutomationService({
    settings: () => preferences.get().automation,
    correct: ({ courseId, assetId, transcriptId, signal }) => media.autoCorrect(courseId, assetId, transcriptId, signal),
    readable: ({ courseId, assetId, transcriptId }) => media.makeReadable(courseId, assetId, transcriptId),
    mentions: async ({ courseId, assetId, transcriptId }) => {
      const { candidates } = await media.findMentions(courseId, assetId, transcriptId);
      return candidates.length ? (await media.addMentions(courseId, assetId, candidates)).mentions.length : 0;
    },
    courseMd: (courseId) => knowledge.make(courseId),
    review: ({ courseId, weekId, signal }) => study.make(courseId, weekId, 'review', signal),
    weekOf: async (courseId, assetId) => {
      const listed = await media.list(courseId);
      const asset = listed.assets.find((a) => a.id === assetId);
      if (asset?.source.type === 'recording') { const id = asset.source.recordingId; return listed.recordings.find((r) => r.id === id)?.weekId; }
      if (asset?.source.type === 'lms_video') { const ref = `commons:${asset.source.sourceId}`; return weekByLabel(courseId, (await learning.status(courseId).catch(() => undefined))?.items.find((i) => i.sourceRef === ref)?.weekLabel); }
      return undefined;
    },
    preview: {
      courses: () => library.courses(),
      meetings: (courseId) => timetable.meetings(courseId),
      // The latest week whose LMS items are open now.
      currentWeek: async (courseId) => {
        const status = await learning.status(courseId).catch(() => undefined), manifest = await library.manifest(courseId);
        const open = new Set((status?.items ?? []).filter((i) => i.period !== 'not_open' && (!i.unlockAt || Date.parse(i.unlockAt) <= Date.now())).map((i) => i.weekLabel));
        return manifest?.weeks.filter((w) => open.has(w.label)).toSorted((a, b) => b.order - a.order)[0]?.id;
      },
      has: (courseId, weekId) => study.has(courseId, weekId, 'preview'),
      make: ({ courseId, weekId, signal }) => study.make(courseId, weekId, 'preview', signal),
    },
  });
  if (!preferences.get().automation.transcribe) await media.pauseTranscription().catch(() => undefined);
  // Only a change of this setting pauses or resumes; a pause the student made by hand otherwise stays.
  preferences.onChange((value) => {
    if (value.automation.transcribe === transcribeSetting) return;
    transcribeSetting = value.automation.transcribe;
    void (transcribeSetting ? media.resumeTranscription() : media.pauseTranscription()).catch(() => undefined);
  });
  const previewTimer = setInterval(() => { void automation?.tick().catch(() => undefined); }, 10 * 60_000);
  setTimeout(() => { void automation?.tick().catch(() => undefined); }, 60_000).unref();
  const courseWorkspaces = new CourseWorkspaceService({
    root: join(dataRoot, 'course-workspaces'), sessionsRoot: join(dataRoot, 'native-sessions'), source: library, getSession: id => sessions.get(id),
    notes: async (courseId) => [...await notesFor(courseId), ...await memos.notes(courseId), ...await study.weekNotes(courseId)],
    knowledge: (courseId) => knowledge.markdown(courseId),
    assignmentFiles: async (courseId) => (await assignmentDir!.workspaceEntries(courseId)).map((e) => ({
      relativePath: e.relativePath, folderTitle: e.folderTitle, role: e.role, archived: e.archived, title: e.title, mediaType: e.mediaType,
      path: join(dataRoot, 'library', e.storageKey), sha256: e.sha256,
    })),
    pdfText: pdfPageTexts,
  });
  let assignments: AssignmentWorkspaces;
  const prepareCourse = async (id: string, cwd: string) => {
    const binding = await courseWorkspaces.prepare(id, cwd), extra = await assignments?.context(id);
    return binding && extra ? { ...binding, brief: binding.brief + extra, startupBrief: (binding.startupBrief ?? binding.brief) + extra } : binding;
  };
  conversations = new ConversationService({ prepareCourse, beforeSend: id => assignments?.beforeSend(id), root: join(dataRoot, 'native-sessions'), getSession: id => sessions.get(id), rename: (id, title) => sessions.rename({ appSessionId: id, title }), nativeActive: () => false,
    generateTitle: (prompt, reply, signal) => claudeText({ prompt: conversationTitlePrompt(prompt, reply), what: '대화 제목 만들기', signal }),
    acceptTitle: (id, title) => {
      if (!sessions.acceptAutomaticTitle(id, title)) return;
      for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: 'chat.title', appSessionId: id, title });
    },
  });
  const isAssignmentQuiz = async (scope: { courseId: string; assignmentId?: string | undefined }, manifest: CollectionManifest) => {
    const sourceId = manifest.items.find(i => i.resource.id === scope.assignmentId)?.resource.sourceId;
    return /^quiz:/.test(sourceId ?? '') || ((await learning.status(scope.courseId))?.items.some(i => i.kind === 'quiz' && i.sourceRef === `assignment:${sourceId}`) ?? false);
  };
  const vaultSourcesFor = async (courseId: string) => {
    const raw = await assignmentDir!.raw(courseId).catch(() => undefined);
    if (!raw) return [];
    return raw.files.map((f) => ({
      id: f.id,
      folderId: f.folderId,
      folderTitle: raw.folders.get(f.folderId)?.title ?? '과제',
      role: f.role,
      archived: f.archived,
      name: f.name,
      title: f.title,
      mediaType: f.mediaType,
      bytes: async () => (await assignmentDir!.readFileBytes(courseId, f.id)).bytes,
    }));
  };
  assignments = new AssignmentWorkspaces({
    root: join(dataRoot, 'assignment-workspaces'), sessionsRoot: join(dataRoot, 'native-sessions'), accountKey: () => library.accountKey(),
    manifest: id => library.manifest(id), getSession: id => sessions.get(id), createSession: courseId => sessions.create({ mode: 'course', engine: 'chat', courseId }), busy: id => conversations.busy(id),
    isQuiz: isAssignmentQuiz,
    onDraftSaved: async ({ courseId, assignmentId, kind, path, createdAt }) => {
      await assignmentDir?.upsertGenerated({
        courseId, folderId: assignmentId, sourceKey: `draft:${assignmentId}:${kind}`,
        name: kind === 'pdf' ? '과제 초안.pdf' : '과제 초안.html',
        title: kind === 'pdf' ? '과제 초안 (PDF)' : '과제 초안 (HTML)',
        mediaType: kind === 'pdf' ? 'application/pdf' : 'text/html',
        origin: 'ai_draft', path, createdAt,
      }).catch(() => undefined);
    },
    sources: async (scope, manifest) => assignmentSources(manifest, {
      asset: async id => (await library.asset({ courseId: scope.courseId, assetId: id })).bytes, pdf: pdfPageTexts,
      notes: [...await notesFor(scope.courseId), ...await memos.notes(scope.courseId), ...await study.weekNotes(scope.courseId)], summary: await knowledge.markdown(scope.courseId),
      assignmentFiles: await vaultSourcesFor(scope.courseId),
      currentAssignmentId: scope.assignmentId,
    }),
    generate: async (input, signal, assertCurrent) => {
      // WBS-091 is a dependency-free engine; keep its source beside the local app, not in a global cache.
      const engine = join(appRoot, 'packages/learning-artifacts/src');
      const model = await import(pathToFileURL(join(engine, 'model.mjs')).href) as { snapshot(x: unknown): unknown; generationPrompt(x: unknown): string; validatePlan(x: unknown, s: unknown): unknown };
      const documents = await import(pathToFileURL(join(engine, 'documents.mjs')).href) as { documentHtml(p: unknown, s: unknown): string };
      assertCurrent();
      try {
        const snapshot = model.snapshot({ ...input, kind: 'document' });
        const answer = await claudeText({ prompt: model.generationPrompt(snapshot), what: '과제 초안 만들기', signal });
        assertCurrent();
        const text = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(answer.trim())?.[1] ?? answer;
        return documents.documentHtml(model.validatePlan(text, snapshot), snapshot);
      } catch (error) {
        if ((error as { appError?: unknown }).appError || signal.aborted) throw error;
        const code = (error as { code?: string }).code;
        const message = code === 'TOO_LARGE' ? '자료가 초기 생성 한도(전체 50만 자)를 넘습니다. 과제 채팅에서 원본을 나눠 검토해 주세요.' : code === 'MISSING_INSTRUCTIONS' ? '이 과제의 읽을 수 있는 안내가 필요합니다.' : '초안 형식·출처 검증에 실패했습니다. 이전 판은 보존했습니다. 다시 만들거나 과제 채팅에서 수정해 주세요.';
        throw Object.assign(new Error(message), { appError: { code: 'INVALID_REQUEST', message, retryable: false } });
      }
    },
    print: printAssignment,
    show: async (path, how) => { if (how === 'reveal') shell.showItemInFolder(path); else { const error = await shell.openPath(path); if (error) throw new Error('PDF를 열지 못했습니다.'); } },
  });
  const artifactEngineRoot = join(appRoot, 'packages/learning-artifacts');
  const artifactRuntime = new ArtifactRuntimes(artifactEngineRoot, join(__dirname, '..'));
  const artifactModule = await import(pathToFileURL(join(artifactEngineRoot, 'src/workflow.mjs')).href) as { ArtifactWorkflow: new (options: unknown) => ArtifactEngine };
  type NarrationInput = { text: string; signal: AbortSignal; assertCurrent?: (() => void) | undefined };
  const voiceModule = await import(pathToFileURL(join(artifactEngineRoot, 'src/heygen.mjs')).href) as { createHeygenNarrator(options: { apiKey: () => string; voiceId: string; language: string }): (input: NarrationInput) => Promise<{ bytes: Buffer }> };
  const artifacts = new ArtifactWorkflows({
    root: join(dataRoot, 'artifact-workflows'), accountKey: () => library.accountKey(), manifest: id => library.manifest(id), isQuiz: isAssignmentQuiz,
    sources: async (scope, manifest) => artifactSources(scope, manifest, {
      asset: async id => (await library.asset({ courseId: scope.courseId, assetId: id })).bytes, pdf: pdfPageTexts,
      notes: [...await notesFor(scope.courseId), ...await memos.notes(scope.courseId), ...await study.weekNotes(scope.courseId)], summary: await knowledge.markdown(scope.courseId),
      ...(scope.kind === 'slides' ? { assignmentFiles: await vaultSourcesFor(scope.courseId) } : {}),
    }),
    engine: () => {
      let fixedVoice: { key: string; voiceId: string } | undefined;
      const assertVoice = () => {
        if (!fixedVoice) return;
        const current = credentials.heygen();
        if (current?.key !== fixedVoice.key || current.voiceId !== fixedVoice.voiceId) throw Object.assign(new Error('voice changed'), { appError: { code: 'INVALID_REQUEST', message: 'HeyGen 키 또는 음성이 바뀌어 출력을 중단했습니다. 자동 재시도하지 않습니다.', retryable: false } });
      };
      return new artifactModule.ArtifactWorkflow({
        root: join(dataRoot, 'artifact-workflows/outputs'), accountId: () => library.accountKey(),
        generate: async ({ prompt, signal, assertCurrent }: { prompt: string; signal: AbortSignal; assertCurrent: () => void }) => {
          assertCurrent(); const answer = await claudeText({ prompt, signal, what: '학습 자료 초안 만들기' }); assertCurrent();
          return /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(answer.trim())?.[1] ?? answer;
        },
        narrate: async (input: NarrationInput) => {
          const configured = credentials.heygen();
          if (!configured?.voiceId) throw Object.assign(new Error('voice required'), { appError: { code: 'AUTH_REQUIRED', message: '설정에서 HeyGen 키와 설명 영상 음성을 선택하세요.', retryable: false } });
          fixedVoice ??= { key: configured.key, voiceId: configured.voiceId };
          const selected = fixedVoice;
          const guard = () => {
            input.signal.throwIfAborted(); input.assertCurrent?.();
            assertVoice();
          };
          guard();
          const result = await voiceModule.createHeygenNarrator({ apiKey: () => { guard(); return selected.key; }, voiceId: selected.voiceId, language: 'ko' })({ ...input, assertCurrent: guard });
          guard(); return result;
        },
        media: {
          duration: async (input: Parameters<ArtifactRuntimes['duration']>[0]) => { assertVoice(); const result = await artifactRuntime.duration(input); assertVoice(); return result; },
          render: async (input: Parameters<ArtifactRuntimes['render']>[0]) => { assertVoice(); const result = await artifactRuntime.render(input); assertVoice(); return result; },
        },
        pptxPdf: artifactRuntime.pptxPdf.bind(artifactRuntime),
      });
    },
    beforeExport: async (kind, signal) => {
      await artifactRuntime.preflight(kind, signal);
      if (kind === 'video') {
        const configured = credentials.heygen();
        if (!configured?.voiceId) throw Object.assign(new Error('voice required'), { appError: { code: 'AUTH_REQUIRED', message: '설정에서 HeyGen 키와 설명 영상 음성을 선택하세요.', retryable: false } });
        const listed = await credentials.heygenVoices(signal);
        if (!listed.voices.some(v => v.voiceId === configured.voiceId)) throw Object.assign(new Error('voice unavailable'), { appError: { code: 'INVALID_REQUEST', message: '설정에서 현재 키로 쓸 수 있는 음성을 다시 고르세요.', retryable: false } });
      }
      signal.throwIfAborted();
    },
    show: async (path, how) => { if (how === 'reveal') shell.showItemInFolder(path); else { const error = await shell.openPath(path); if (error) throw new Error('출력 파일을 열지 못했습니다.'); } },
    onExported: async ({ courseId, assignmentId, jobId, title, files }) => {
      for (const file of files) {
        await assignmentDir?.upsertGenerated({
          courseId, folderId: assignmentId, sourceKey: `artifact:${jobId}:${file.kind}`,
          name: `[발표 초안] ${title}.${file.kind}`,
          title: `[발표 초안] ${title} (${file.kind.toUpperCase()})`,
          mediaType: file.kind === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
          origin: 'ai_slides', path: file.path,
        }).catch(() => undefined);
      }
    },
  });
  protocol.handle('assignment-preview', async request => {
    try {
      const url = new URL(request.url), ids = url.pathname.split('/').filter(Boolean);
      if (request.method !== 'GET' || url.hostname !== 'view' || url.search || ids.length !== 3 || !ids.every(id => /^[0-9a-f-]{36}$/i.test(id))) return new Response('', { status: 404 });
      const html = await assignments.preview({ courseId: ids[0]!, assignmentId: ids[1]!, revision: ids[2]! });
      return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Content-Security-Policy': ASSIGNMENT_CSP, 'Cache-Control': 'no-store' } });
    } catch { return new Response('과제 초안을 불러오지 못했습니다. 과제 화면을 다시 열어 주세요.', { status: 404, headers: { 'Content-Type': 'text/plain; charset=utf-8' } }); }
  });
  const chatOutputs = new ChatOutputs({ workspace: (id) => conversations.workspace(id), openPath: (path) => shell.openPath(path), reveal: (path) => shell.showItemInFolder(path) });
  app.on("before-quit", (event) => {
    if (closing) return;
    event.preventDefault(); closing = true;
    clearInterval(previewTimer); clearInterval(submitTimer); automation?.stop(); void driveSync?.stop(); void catchUp?.stop(); void watchQueue?.stop(); void localMcp.stop(); assignments.stopAll();
    const artifactStop = artifacts.stopAll(), runtimeStop = artifactRuntime.stop();
    void (async () => { try { await conversations.stopAll(); await recordings.stopActive("app_closing", "RECORDING_INTERRUPTED"); } finally {
      await Promise.allSettled([artifactStop, runtimeStop]);
      // Transcription first, so the running job is handed back to the queue before the engine goes away.
      await live.stop(); await media.stop(); await stt.stop();
    } })().catch(() => undefined).finally(() => app.quit());
  });
  // Ctrl-C in a terminal or a plain `kill` quits the same way as Cmd-Q, so recordings and transcription are saved.
  for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => app.quit());
  // A sleeping Mac stops capturing; keep what was recorded as a finished original.
  powerMonitor.on("suspend", () => void recordings.stopActive("sleep", "RECORDING_INTERRUPTED").catch(() => undefined));
  // The renderer may use the microphone (audio only) for recording; no camera, no screen.
  session.defaultSession.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const types = (details as { mediaTypes?: string[] }).mediaTypes ?? [];
    callback(allowsRendererPermission(webContents.getURL(), uiUrl.href, permission, types, !!agent && labTime === undefined));
  });
  const learning = new LearningStatusService({
    root: join(dataRoot, "learning-status"),
    sources: createLearningSources(() => credentials.canvasToken()),
    ensureSignedIn: () => credentials.ensureSignedIn(),
    courses: () => library.courses(),
    accountKey: () => library.accountKey(),
    openItemPage: (page) => openLmsItemPage(page, (contents) => credentials.signInAgain((id, pw) => pageSchoolLogin(schoolDeps(), windowSignInPage(contents), id, pw))),
    openWatchWindow: (page, options) => openLmsWatchWindow(page, (contents) => credentials.signInAgain((id, pw) => pageSchoolLogin(schoolDeps(), windowSignInPage(contents), id, pw)), options),
    onWatchClosed: (courseId, moduleItemId) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: "learning.watchClosed", courseId, moduleItemId }); },
  });
  catchUp = new CatchUpService({
    accountKey: () => library.accountKey(), courses: () => library.courses(),
    status: (courseId, refresh) => learning.status(courseId, refresh),
    recordView: (courseId, moduleItemId) => learning.recordView(courseId, moduleItemId),
    videos: (courseId) => media.videos(courseId),
    media: async (courseId) => { await media.recover(); return media.list(courseId); },
    download: (courseId, sourceId) => media.download(courseId, sourceId),
    waitDownload: (downloadId) => media.waitDownload(downloadId),
    cancelDownload: (courseId, downloadId) => media.cancelDownload(courseId, downloadId),
    retryTranscription: (courseId, jobId) => media.retry(courseId, jobId),
    transcriptionPaused: () => media.transcriptionPaused(),
    resumeTranscription: () => media.resumeTranscription(),
  });
  // Alerts: macOS notifications for work due soon and new LMS items; a click opens the course. Not in CLI test sessions.
  // The app window, opened again when only the menu bar was left; `target` opens a course in it.
  const openUi = (target?: { courseId?: string | undefined; section?: Alert["section"] }, other?: HostPush) => {
    if (closing) return;
    let main = BrowserWindow.getAllWindows().find((w) => !w.isDestroyed() && w.webContents.getURL().startsWith(uiUrl.href));
    const fresh = !main;
    if (!main) main = createWindow();
    // Test runs stay in the background.
    if (!agent) {
      void app.dock?.show();
      if (main.isMinimized()) main.restore();
      main.show(); main.focus();
    }
    if (!target && !other) return;
    const push = other ?? { kind: "app.openCourse", ...(target?.courseId ? { courseId: target.courseId } : {}), ...(target?.section ? { section: target.section } : {}) };
    // A new window gets it once its page has loaded (and read its courses).
    if (fresh || main.webContents.isLoading()) main.webContents.once("did-finish-load", () => setTimeout(() => main.webContents.send(PUSH_CHANNEL, push), 800));
    else main.webContents.send(PUSH_CHANNEL, push);
  };
  reopenUi = () => openUi();
  // Recording from outside the window: the student's Claude Code and the menu bar.
  const recordingRemote = new RecordingRemote({
    send: (push) => {
      let main = uiWindow;
      if (!main) { main = createWindow(true); if (!agent) void app.dock?.show(); }
      else if (!agent && push.action === "start" && !main.isVisible() && !main.isMinimized()) { main.showInactive(); void app.dock?.show(); }
      if (!main.webContents.isLoadingMainFrame()) main.webContents.send(PUSH_CHANNEL, push);
    },
  });
  const showAlert = (alert: Alert) => {
    if (!Notification.isSupported()) return;
    const note = new Notification({ title: alert.title, body: alert.body });
    note.on("click", () => openUi({ courseId: alert.courseId, section: alert.section }));
    note.show();
  };
  notifier = new Notifier({
    file: join(dataRoot, "alerts.json"),
    enabled: () => !agent && preferences.get().automation.alerts,
    courses: async () => (await library.courses()).map((c) => ({ id: c.id, title: c.title, accountKey: c.accountKey })),
    status: (courseId) => learning.status(courseId),
    manifest: (courseId) => library.manifest(courseId),
    show: showAlert,
  });
  // While the app is open: deadlines every 30 minutes (and after waking), a fresh collection every 2 hours.
  // The background collection runs only with a saved, accepted school sign-in, so it never opens a login window.
  const alertTimers: ReturnType<typeof setInterval>[] = [];
  // The menu bar: with no window open the app stays there (no Dock icon) and keeps alerting and collecting.
  const canSync = () => { const saved = credentials.status(); return !!saved.school && !saved.schoolRejected; };
  const menuBar = !agent && !diagnostic && process.platform === "darwin" ? new MenuBar({
    icon: join(appRoot, "assets/branding/yolo-univ-menubarTemplate.png"),
    state: async () => ({ deadlines: await notifier?.upcoming(3).catch(() => []) ?? [], canSync: canSync(), syncing: library.busy, note: syncNote, recording: recordings.active ? (await library.courses()).find((c) => c.id === recordings.active?.recording.courseId)?.title ?? "강의" : undefined }),
    act: (action) => {
      if (action.kind === "open") openUi();
      else if (action.kind === "course") openUi({ courseId: action.courseId, section: "tasks" });
      else if (action.kind === "stopRecording") void recordingRemote.run({ action: "stop" }).then(() => recordings.stopActive("user"));
      else if (action.kind === "quit") app.quit();
      else if (action.kind === "sync" && !library.busy && canSync()) {
        // Started: the menu shows it running; the end comes through onFinished.
        void library.run({ scope: "all_courses" }, { quiet: true })
          .catch((error: unknown) => { syncNote = `수집하지 못했습니다: ${(error as { appError?: { message?: string } }).appError?.message ?? "다시 시도하세요"}`; })
          .finally(() => void menuBar?.refresh());
      }
    },
  }) : undefined;
  // Opening at Mac login: only the installed app registers itself, and only when the student turns it on.
  const loginItem = () => {
    const available = process.platform === "darwin" && app.isPackaged && !agent;
    const state = available ? app.getLoginItemSettings() : undefined;
    return { available, enabled: !!state?.openAtLogin, needsApproval: state?.status === "requires-approval" };
  };
  const applyMenuBar = () => {
    if (!menuBar) return;
    if (preferences.get().automation.menuBar) menuBar.show();
    else { menuBar.hide(); void app.dock?.show(); }
  };
  applyMenuBar();
  refreshMenuBar = () => menuBar?.refresh() ?? Promise.resolve();
  showRecording = (recording) => {
    if (agent) return;
    uiWindow?.webContents.setBackgroundThrottling(!recording);
    app.dock?.setBadge(recording ? "녹음" : "");
    if (recording) menuBar?.show(); else if (!preferences.get().automation.menuBar) menuBar?.hide();
    void menuBar?.refresh();
    // The window was closed while recording: it goes now that nothing holds the microphone.
    if (!recording && !closing) setTimeout(() => { if (!recordings.activeId && hiddenByClose) uiWindow?.close(); }, 5_000);
  };
  lastWindowClosed = () => { if (menuBar?.shown && !closing) app.dock?.hide(); };
  if (!agent) {
    // A class in the timetable is starting: suggest recording it (the student starts the recording in the app).
    const suggested = new Set<string>();
    let times: { at: number; courses: Awaited<ReturnType<typeof timetable.get>>["courses"] } | undefined;
    alertTimers.push(setInterval(() => void (async () => {
      if (!preferences.get().automation.classAlerts || recordings.activeId || !Notification.isSupported()) return;
      if (!times || Date.now() - times.at > 10 * 60_000) times = { at: Date.now(), courses: (await timetable.get()).courses };
      const duplicates = duplicateCourseNames(times.courses);
      for (const c of classesStarting(times.courses, new Date(), suggested)) {
        suggested.add(c.key);
        showAlert({ title: `수업 시작 · ${courseLabel(c.title, duplicates)}`, body: `${c.meeting.start}–${c.meeting.end}${c.meeting.place ? ` · ${c.meeting.place}` : ""} · 누르면 녹음 화면이 열립니다`, courseId: c.courseId, section: "media" });
      }
    })().catch(() => undefined), 60_000));
    const deadlines = () => void notifier?.checkDeadlines().catch(() => undefined).finally(() => void menuBar?.refresh());
    setTimeout(deadlines, 2 * 60_000);
    alertTimers.push(setInterval(deadlines, 30 * 60_000));
    powerMonitor.on("resume", () => setTimeout(deadlines, 60_000));
    alertTimers.push(setInterval(() => void (async () => {
      if (!preferences.get().automation.autoSync) return;
      const saved = credentials.status();
      if (!saved.school || saved.schoolRejected) return;
      await library.run({ scope: "all_courses" }, { quiet: true });
    })().catch(() => undefined), 2 * 60 * 60_000));
  }
  // WBS-121 (CR-054 policy updated 2026-12-09): lectures one after another in the LMS player, visible or in the background.
  watchQueue = new WatchQueueService({
    accountKey: () => library.accountKey(), courses: () => library.courses(),
    status: (courseId, refresh) => learning.status(courseId, refresh),
    open: (courseId, moduleItemId, options) => learning.watch(courseId, moduleItemId, options),
    ...createLmsPlayer(watchWindow),
    setWindowBackground: setWatchWindowBackground,
    keepAwake: () => {
      const id = powerSaveBlocker.start("prevent-app-suspension");
      let released = false;
      return () => {
        if (released) return;
        released = true;
        if (powerSaveBlocker.isStarted(id)) powerSaveBlocker.stop(id);
      };
    },
    closeWindow: closeWatchWindow,
  });
  // WBS-055 check: reads every course's learning status once and writes counts (no titles) to a file.
  const learningDump = process.argv.find((arg) => arg.startsWith("--learning-status-dump="))?.split("=")[1];
  if (learningDump !== undefined) {
    const summary: Record<string, unknown>[] = [];
    for (const course of await library.courses()) {
      const status = await learning.status(course.id, true).catch(() => undefined);
      summary.push({ course: course.sourceCourseId, ...(status ? summarizeLearning(status) : { status: "unreadable" }) });
    }
    writeFileSync(learningDump, `${JSON.stringify(summary, null, 2)}\n`);
    app.quit();
    return;
  }
  // WBS-061: read once; a development run shows which code it is in the top bar.
  const build = await readBuildInfo(app.getAppPath(), app.isPackaged);
  /** One course as readable folders and files: for Drive, and for `~/YOLO UNIV` on this Mac. */
  const projectionOf = async (course: Course, terms: Record<string, string>, { recordings: withRecordings, videos }: { recordings: boolean; videos: boolean }) => {
    let sure = true;
    const read = async <T,>(work: () => Promise<T> | T, fallback: T): Promise<T> => { try { return await work(); } catch { sure = false; return fallback; } };
    const manifest = await library.manifest(course.id).catch(() => undefined);
    if (!manifest) return undefined;
    const label = terms[course.termId] ??= termLabel(manifest);
    const notes = [...await read(() => notesFor(course.id), []), ...await read(() => memos.notes(course.id), []), ...await read(() => study.weekNotes(course.id), [])];
    let originals: { asset: MediaAsset; path: string; weekId?: string | undefined; modifiedAt?: string | undefined }[] = [];
    if (withRecordings || videos) {
      const listed = await read(() => media.list(course.id), undefined);
      const status = await learning.status(course.id).catch(() => undefined);
      originals = (await read(() => media.originals(course.id), [])).filter((o) => o.asset.source.type === "recording" ? withRecordings : o.asset.source.type === "lms_video" && videos)
        .map((o) => ({ ...o, weekId: mediaWeek(o.asset, { manifest, media: listed, learning: status }), modifiedAt: o.asset.createdAt }));
    }
    const drafts = await read(() => assignments.driveFiles(course.id).map((d) => {
      const pdf = d.pdf ? (() => { try { const st = statSync(d.pdf!.path); return { path: d.pdf!.path, fingerprint: `${st.size}:${st.mtimeMs}` }; } catch { return undefined; } })() : undefined;
      return { ...d, pdf };
    }), []);
    const outputs = await read(() => artifacts.driveFiles(course.id).map((j) => ({ id: j.id, kind: j.scope.kind, weekId: j.scope.weekId, assignmentId: j.scope.assignmentId, title: j.title, files: j.files })), []);
    const rawVault = await read(() => assignmentDir!.raw(course.id), { folders: new Map<string, { id: string; kind: "lms" | "custom"; title: string }>(), files: [] });
    const assignmentFiles = rawVault.files.map((file) => ({ file, folderTitle: rawVault.folders.get(file.folderId)?.title ?? "과제" }));
    const learningText = learningDoc(qualifiedCourseTitle(manifest.course.title), await read(() => learning.status(course.id), undefined));
    const projection = projectCourse({
      manifest, externals: await read(() => externals?.entries(course.id) ?? [], []), notes, knowledge: await read(() => knowledge.markdown(course.id), undefined),
      syllabus: syllabusDoc(qualifiedCourseTitle(manifest.course.title), await read(() => syllabus.get(course.id), undefined), await read(() => timetable.meetings(course.id), [])),
      learning: learningText,
      originals, drafts, artifacts: outputs, assignmentFiles, termLabel: label, storagePath: (key) => join(dataRoot, "library", key),
    });
    return { projection, sure, learning: learningText?.text };
  };
  // The readable copy on this Mac, kept while the student's Claude Code is connected.
  const workingCopy = new WorkingCopy({ root: join(agent ? app.getPath("userData") : homedir(), "YOLO UNIV"), stateFile: join(dataRoot, "working-copy.json") });
  const courseFolder = async (courseId: string) => {
    const course = (await library.courses()).find((c) => c.id === courseId), one = course && await projectionOf(course, {}, { recordings: false, videos: false });
    if (!one) throw toolError("이 과목은 아직 자료를 모으지 않았습니다. collect_now로 가져오거나 앱에서 자료 수집을 눌러 주세요.", "NOT_FOUND");
    await workingCopy.sync([one.projection], new Set(one.sure ? [courseId] : []));
    const weeks = new Map((await library.manifest(courseId))?.weeks.map((w) => [w.id, w.label]));
    return {
      learning: one.learning,
      files: one.projection.entries.map((e) => ({ path: join(workingCopy.root, ...e.folder, e.name), folder: join(workingCopy.root, ...e.folder), name: e.name, category: e.category, id: "resourceId" in e.edit ? e.edit.resourceId : "fileId" in e.edit ? e.edit.fileId : undefined, week: e.weekId ? weeks.get(e.weekId) : undefined })).filter((f) => existsSync(f.path)),
    };
  };
  refreshWorkingCopy = async () => {
    if (!localMcp.status().enabled) return;
    const account = library.accountKey(), projections: CourseProjection[] = [], sure = new Set([""]);
    for (const course of (await library.courses()).filter((c) => c.accountKey === account)) {
      const one = await projectionOf(course, {}, { recordings: false, videos: false });
      if (one) { projections.push(one.projection); if (one.sure) sure.add(course.id); }
    }
    await workingCopy.sync(projections, sure, summaryFiles(await briefing(), projections, "file"));
  };
  /** Every course read again from the LMS, its progress included. One at a time; it goes on when the answer could not wait for it. */
  let collecting: Promise<void> | undefined;
  const collect = async () => {
    collecting ??= (async () => {
      if (!library.busy) await library.run({ scope: "all_courses" }, { quiet: true }).catch((error: unknown) => {
        // Quiet: no login window opens behind the student's Claude Code.
        if ((error as { appError?: { code?: string } }).appError?.code !== "AUTH_REQUIRED") throw error;
        throw toolError("학교 로그인이 풀려 있어 가져올 수 없습니다. YOLO UNIV 앱의 설정 → 계정 연결에서 학교 로그인을 저장하거나, 앱에서 자료 수집을 눌러 로그인해 주세요.", "AUTH_REQUIRED");
      });
      while (library.busy) await new Promise((r) => setTimeout(r, 500));
      const account = library.accountKey();
      for (const course of (await library.courses()).filter((c) => c.accountKey === account)) await learning.status(course.id, true).catch(() => undefined);
    })().finally(() => { collecting = undefined; });
    return Promise.race([collecting.then(() => "done" as const), new Promise<"running">((r) => setTimeout(() => r("running"), 55_000))]);
  };
  // What was edited or put in from outside the app: in Drive, or by the student's Claude Code.
  const inbound: StudentFilesOptions["inbound"] = {
    saveMemo: async (courseId, weekId, text) => { const current = await memos.get(courseId, weekId); await memos.save(courseId, weekId, text, current.updatedAt); },
    clearMemo: async (courseId, weekId) => { const current = await memos.get(courseId, weekId); await memos.save(courseId, weekId, "", current.updatedAt); return current.text; },
    replaceExternal: (courseId, resourceId, path) => externals!.replaceFile(courseId, resourceId, path),
    importExternal: (input) => externals!.importFile(input),
    removeExternal: async (courseId, resourceId) => {
      const entry = (await externals!.entries(courseId)).find((e) => e.resourceId === resourceId);
      if (entry) await externals!.change({ courseId, resourceId, remove: true });
      return entry;
    },
    reinstateExternal: (courseId, entry) => externals!.reinstate(courseId, entry),
    supported: (name) => (name.split(".").pop()?.toLowerCase() ?? "") in EXTERNAL_TYPES,
    supportedAssignment: (name) => isSupportedAssignmentFile(name),
    importAssignmentFile: (input) => assignmentDir!.importFromDrive(input),
    replaceAssignmentFile: async (courseId, fileId, path, meta) => {
      const updated = await assignmentDir!.replaceFromDrive(courseId, fileId, path);
      if (meta?.htmlDraft && meta.assignmentId) {
        const html = await readFile(path, "utf8").catch(() => "");
        if (html) await assignments.importExternalDraft(courseId, meta.assignmentId, html).catch(() => undefined);
      }
      return updated;
    },
    copyProtectedAssignmentEdit: (courseId, fileId, path, title) => assignmentDir!.copyProtectedEditFromDrive(courseId, fileId, path, title),
    removeAssignmentFile: (courseId, fileId) => assignmentDir!.removeFromDrive(courseId, fileId),
    moveAssignmentFile: (courseId, fileId, folderTitle, role, toCourseId) => assignmentDir!.moveFromDrive(courseId, fileId, folderTitle, role, toCourseId),
    reinstateAssignmentFile: (courseId, entry) => assignmentDir!.reinstateFromDrive(courseId, entry),
  };
  const studentFiles = new StudentFiles({
    copy: workingCopy, temp: join(dataRoot, "mcp-incoming"), inbound,
    project: async (courseId) => { const course = (await library.courses()).find((c) => c.id === courseId); return course && (await projectionOf(course, {}, { recordings: false, videos: false }))?.projection; },
    externals: async (courseId) => await externals?.entries(courseId) ?? [], assignments: (courseId) => assignmentDir!.list(courseId),
  });
  /** Shown in the app at once, and on its way to the student's Drive. */
  const courseChanged = (courseId: string) => {
    uiWindow?.webContents.send(PUSH_CHANNEL, { kind: "course.changed", courseId });
    void driveSync?.trigger().catch(() => undefined);
  };
  // Google Drive sync: the student's own Google account, files in their own Drive (folders by term/course/week).
  driveSync = new DriveSync({
    root: join(dataRoot, "drive-sync"), dataRoot,
    cipher: labTime !== undefined ? { available: () => true, encrypt: text => Buffer.from(text), decrypt: data => data.toString() } : { available: () => safeStorage.isEncryptionAvailable(), encrypt: (plain) => safeStorage.encryptString(plain), decrypt: (data) => safeStorage.decryptString(data) },
    client: () => agent || labTime !== undefined ? undefined : loadOAuthClient(appRoot),
    accountKey: () => library.accountKey(),
    openExternal: (url) => shell.openExternal(url),
    onStatus: (status) => { for (const window of BrowserWindow.getAllWindows()) window.webContents.send(PUSH_CHANNEL, { kind: "drive.status", status }); },
    server: {
      courses: async () => (await timetable.get()).courses.map((c) => ({ courseId: c.courseId, title: c.title, meetings: c.meetings })),
      notify: (alert) => { if (!agent && preferences.get().automation.alerts) showAlert(alert); },
    },
    inbound,
    project: async ({ terms, recordings: withRecordings, videos }) => {
      const courses: CourseProjection[] = [], certain = new Set<string>(), next = { ...terms };
      for (const course of await library.courses()) {
        const one = await projectionOf(course, next, { recordings: withRecordings, videos });
        if (!one) continue;
        courses.push(one.projection);
        if (one.sure) certain.add(course.id);
      }
      // Originals stay in Drive after the app tidies them from this Mac, or after uploading them is turned off.
      const account = library.accountKey();
      const summary = await briefing().then((b) => summaryFiles(b, courses, driveSync?.status().access)).catch(() => undefined);
      return { courses, certain, ...(summary ? { summary } : {}), keepRemote: new Set<Category>(["media"]), terms: next, ...(account ? { lost: (key: string, courseId: string) => lostRecord(dataRoot, account, key, courseId) } : {}) };
    },
  });
  if (!agent) driveSync.start();
  const router = createRouter({ ...createHandlers(sessions, library, files, attachments, credentials, recordings, media, conversations, stt, learning, importer, id => assignments.ownsSession(id)), "app.build": async () => build,
    "drive.status": async () => driveSync!.status(),
    "drive.connect": () => driveSync!.connect(),
    "drive.cancelConnect": async () => driveSync!.cancelConnect(),
    "drive.disconnect": () => driveSync!.disconnect(),
    "drive.syncNow": async () => { void driveSync!.trigger(); return driveSync!.status(); },
    "drive.configure": async (change) => driveSync!.configure(change),
    "drive.restore": ({ key }) => driveSync!.restore(key),
    "drive.openFolder": async () => {
      const url = driveSync!.folderUrl();
      if (!url) throw Object.assign(new Error("no folder"), { appError: { code: "NOT_FOUND", message: "아직 드라이브에 올린 폴더가 없습니다. 동기화가 한 번 끝난 뒤 열 수 있습니다.", retryable: false } });
      await shell.openExternal(url); return {};
    },
    'artifacts.inputs': async request => artifacts.inputs(request),
    'artifacts.prepare': async request => artifacts.prepare(request),
    'artifacts.list': async request => artifacts.list(request.courseId),
    'artifacts.state': async request => artifacts.state(request.courseId, request.id),
    'artifacts.export': async request => artifacts.export(request.courseId, request.id, request.reviewToken),
    'artifacts.cancel': async request => artifacts.cancel(request.courseId, request.id),
    'artifacts.open': async request => artifacts.show(request.courseId, request.id, request.file, request.how),
    'artifacts.runtime': async () => artifactRuntime.status(),
    'artifacts.setup': async request => artifactRuntime.setup(request.which),
    'assignment.open': request => assignments.open(request), 'assignment.state': request => assignments.state(request),
    'assignment.generate': request => assignments.generate(request), 'assignment.cancel': request => assignments.cancel(request),
    'assignment.export': request => assignments.export(request), 'assignment.showPdf': request => assignments.showPdf(request),
    'assignment.files': async ({ courseId }) => {
      // Idempotently backfill existing drafts and slide outputs into AI 초안/ so older work appears right away.
      for (const d of assignments.driveFiles(courseId)) {
        await assignmentDir!.upsertGenerated({ courseId, folderId: d.assignmentId, sourceKey: `draft:${d.assignmentId}:html`, name: '과제 초안.html', title: '과제 초안 (HTML)', mediaType: 'text/html', origin: 'ai_draft', path: d.html.path, createdAt: d.createdAt }).catch(() => undefined);
        if (d.pdf) await assignmentDir!.upsertGenerated({ courseId, folderId: d.assignmentId, sourceKey: `draft:${d.assignmentId}:pdf`, name: '과제 초안.pdf', title: '과제 초안 (PDF)', mediaType: 'application/pdf', origin: 'ai_draft', path: d.pdf.path, createdAt: d.createdAt }).catch(() => undefined);
      }
      for (const j of artifacts.driveFiles(courseId)) {
        if (j.scope.kind !== 'slides' || !j.scope.assignmentId) continue;
        for (const f of j.files) {
          await assignmentDir!.upsertGenerated({
            courseId, folderId: j.scope.assignmentId, sourceKey: `artifact:${j.id}:${f.kind}`,
            name: `[발표 초안] ${j.title}.${f.kind}`, title: `[발표 초안] ${j.title} (${f.kind.toUpperCase()})`,
            mediaType: f.kind === 'pdf' ? 'application/pdf' : 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
            origin: 'ai_slides', path: f.path,
          }).catch(() => undefined);
        }
      }
      return assignmentDir!.list(courseId);
    },
    'assignment.createFolder': ({ courseId, title }) => assignmentDir!.createFolder(courseId, title),
    'assignment.renameFolder': ({ courseId, folderId, title }) => assignmentDir!.renameFolder(courseId, folderId, title),
    'assignment.deleteFolder': ({ courseId, folderId }) => assignmentDir!.deleteFolder(courseId, folderId),
    'assignment.chooseFiles': ({ mode }) => assignmentDir!.choose(mode),
    'assignment.importFiles': (request) => assignmentDir!.importChosen(request),
    'assignment.changeFile': (request) => assignmentDir!.changeFile(request),
    'assignment.openFile': ({ courseId, fileId, how }) => assignmentDir!.openFile(courseId, fileId, how),
    'assignment.readFile': ({ courseId, fileId }) => assignmentDir!.readFileBytes(courseId, fileId),
    'assignment.syncSubmissions': ({ courseId }) => assignmentDir!.syncSubmissions(courseId),
    // WBS-080: opens the macOS Settings pane for a permission the app needs; fixed addresses only.
    "app.openSettings": async ({ pane }) => { await shell.openExternal(PRIVACY_PANES[pane]); return {}; },
    // Getting started: Claude Code installed and logged in (no model request), and a Terminal to set it up.
    "app.claudeStatus": ({ refresh }) => labTime === undefined ? claudeReadiness.status(refresh ?? false) : Promise.resolve({ state: "blocked" as const, message: "합성 LMS 모드에서는 Claude Code를 사용하지 않습니다.", checkedAt: new Date().toISOString() }),
    "mcp.status": () => claudeConnection.status(),
    "recording.answered": async ({ id, error }) => { recordingRemote.answered(id, error); return {}; },
    "mcp.setEnabled": async ({ enabled }) => { await (enabled ? claudeConnection.connect() : claudeConnection.disconnect()); if (enabled) void refreshWorkingCopy?.().catch(() => undefined); return claudeConnection.status(); },
    "tasks.list": () => ownTasks.list(),
    "tasks.save": (request) => ownTasks.save(request),
    "tasks.remove": ({ id }) => ownTasks.remove(id),
    "tasks.import": ({ tasks }) => ownTasks.import(tasks),
    "tasks.setHidden": async ({ accountKey, keys }) => { await ownTasks.setHidden(accountKey, keys); return {}; },
    "alerts.skip": async ({ keys }) => { await notifier?.setSkip(keys); return {}; },
    "app.claudeAsk": async () => { claudeReadiness.forget(); await openClaudeSetup({ env: process.env, home: homedir(), tmp: tmpdir(), ask: { question: FIRST_QUESTION, folder: workingCopy.root } }); return {}; },
    "app.claudeSetup": async () => { claudeReadiness.forget(); await openClaudeSetup({ env: process.env, home: homedir(), tmp: tmpdir() }); return {}; },
    // WBS-081: files a conversation made, listed and opened by id only.
    "chat.outputs": ({ appSessionId }) => chatOutputs.list(appSessionId),
    "chat.readOutput": ({ appSessionId, id }) => chatOutputs.read(appSessionId, id),
    "chat.showOutput": ({ appSessionId, id, how }) => chatOutputs.show(appSessionId, id, how),
    // WBS-088: the student's own files in a week or 기타 자료.
    "materials.choose": () => externals!.choose(),
    "materials.add": (request) => externals!.add(request),
    "materials.change": (request) => externals!.change(request),
    // WBS-058: assignment submission after the student's confirmation (now, or by a confirmed rule).
    "submit.choose": ({ courseId, resourceId }) => submissions.choose(courseId, resourceId),
    "submit.prepareVaultFile": async ({ courseId, resourceId, fileId }) => {
      const { entry, path } = await assignmentDir!.resolveStoredFile(courseId, fileId);
      return submissions.prepareVaultFile(courseId, resourceId, { path, fileName: entry.name, contentType: entry.mediaType });
    },
    "submit.confirm": ({ planId }) => submissions.confirm(planId),
    "submit.schedule": ({ planId, minutesBefore }) => submissions.schedule(planId, minutesBefore),
    "submit.rules": () => submissions.rules(),
    "submit.cancelRule": ({ ruleId }) => submissions.cancel(ruleId),
    // WBS-085: class times.
    "timetable.get": () => timetable.get(),
    // The semester as an .ics file the student adds to their own calendar app.
    "calendar.export": async ({ skip }) => {
      const now = new Date(), hidden = new Set(skip);
      const courses = await library.courses();
      const statuses = (await Promise.all(courses.map((c) => learning.status(c.id).catch(() => undefined)))).filter((s): s is NonNullable<typeof s> => !!s);
      const refs = new Set(statuses.flatMap((s) => s.items.flatMap((i) => (i.sourceRef ? [i.sourceRef] : []))));
      const manifests = (await Promise.all(courses.map((c) => library.manifest(c.id).catch(() => undefined)))).filter((m): m is NonNullable<typeof m> => !!m);
      const deadlines = [...deadlinesFrom(statuses, now, hidden), ...manifests.flatMap((m) => assignmentDeadlines(m, refs, now, hidden))];
      const meetings = (await timetable.get().catch(() => ({ courses: [] }))).courses.map((c) => ({ courseId: c.courseId, meetings: c.meetings }));
      const classes = meetings.reduce((n, c) => n + c.meetings.length, 0);
      if (!deadlines.length && !classes) throw Object.assign(new Error("nothing"), { appError: { code: "NOT_FOUND", message: "내보낼 일정이 없습니다. 남은 마감이나 시간표의 수업 시간이 있어야 합니다.", retryable: false } });
      const picked = await dialog.showSaveDialog({ title: "학기 일정 저장", defaultPath: join(app.getPath("downloads"), "YOLO UNIV 학기 일정.ics"), filters: [{ name: "캘린더", extensions: ["ics"] }] });
      if (picked.canceled || !picked.filePath) return { saved: false, deadlines: deadlines.length, classes };
      const file = picked.filePath.toLowerCase().endsWith(".ics") ? picked.filePath : `${picked.filePath}.ics`;
      await writeFile(file, buildCalendar({ now, courses: courses.map((c) => ({ id: c.id, title: c.title })), deadlines, meetings, termEnd: termEndOf(now) }), { mode: 0o600 });
      // Opening it hands it to the calendar app, which shows what it will add and asks first.
      void shell.openPath(file);
      return { saved: true, deadlines: deadlines.length, classes, fileName: basename(file) };
    },
    "timetable.set": ({ courseId, meetings }) => timetable.set(courseId, meetings),
    // WBS-083: automatic steps and study notes.
    "automation.status": async () => automation!.status(),
    // WBS-126: the student's own request for one week's lectures.
    "automation.lectures": async ({ courseId, assetIds }) => {
      const listed = await media.list(courseId);
      let queued = 0, done = 0, untranscribed = 0;
      for (const assetId of new Set(assetIds)) {
        const asset = listed.assets.find((a) => a.id === assetId && a.courseId === courseId);
        if (!asset) continue;
        const versions = listed.transcripts.filter((t) => t.sourceAssetId === assetId);
        if (!versions.length) { untranscribed++; continue; }
        const plan = lecturePlan(versions, listed.importedDocs?.[assetId]?.includes("readable_app") ?? false, AUTO_CORRECTION_ENGINE);
        if (!plan) { done++; continue; }
        if (automation!.request({ courseId, assetId, title: asset.title, ...plan })) queued++;
      }
      return { queued, done, untranscribed };
    },
    // WBS-119: one touch on the dashboard.
    "catchup.plan": ({ skip }) => catchUp!.plan(skip),
    "catchup.start": async ({ planId }) => catchUp!.start(planId),
    "catchup.status": async () => catchUp!.status(),
    "catchup.cancel": () => catchUp!.cancel(),
    "watchlist.plan": ({ skip }) => watchQueue!.plan(skip),
    "watchlist.start": async ({ planId, rate, background }) => watchQueue!.start(planId, rate, background ?? false),
    "watchlist.status": async () => watchQueue!.status(),
    "watchlist.setBackground": async ({ background }) => watchQueue!.setBackground(background),
    "watchlist.stop": () => watchQueue!.stop(),
    "study.list": async ({ courseId }) => ({ notes: await study.list(courseId), exams: await study.exams(courseId) }),
    "study.exam": ({ courseId, weekIds }) => study.makeExam(courseId, weekIds),
    "mail.draft": ({ courseId, kind, detail }) => mailDrafter.draft(courseId, kind, detail),
    "mail.open": async ({ to, subject, body }) => { await shell.openExternal(mailtoUrl({ to, subject, body })); return {}; },
    "study.make": ({ courseId, weekId, kind }) => study.make(courseId, weekId, kind),
    // WBS-086: memos per course week.
    "memo.get": ({ courseId, weekId }) => memos.get(courseId, weekId),
    "memo.save": ({ courseId, weekId, text, base }) => memos.save(courseId, weekId, text, base),
    "memo.cleanup": ({ courseId, weekId }) => memos.cleanup(courseId, weekId),
    "memo.apply": ({ courseId, weekId, action }) => memos.apply(courseId, weekId, action),
    "memo.pageText": async ({ courseId, assetId, page }) => {
      const pages = await pdfPageTexts((await library.asset({ courseId, assetId })).bytes);
      return { text: (pages[page - 1] ?? "").slice(0, 3000) };
    },
    // WBS-082: the course summary file.
    "course.knowledge": ({ courseId }) => knowledge.get(courseId),
    "course.makeKnowledge": ({ courseId }) => knowledge.make(courseId),
    "course.cancelKnowledge": async ({ courseId }) => { knowledge.cancel(courseId); return {}; },
    "course.syllabus": ({ courseId }) => syllabus.get(courseId),
    "course.refreshSyllabus": ({ courseId }) => syllabus.refresh(courseId),
    // WBS-072: translated copies of collected PDFs.
    "library.pdfTranslation": ({ courseId, assetId, language }) => pdfTranslations.get(courseId, assetId, language),
    "library.translatePdf": ({ courseId, assetId, language, from, to }) => pdfTranslations.make(courseId, assetId, language, from, to),
    "library.cancelPdfTranslation": async () => { pdfTranslations.cancel(); return {}; },
    // WBS-071: the preferred language, kept on this Mac.
    "app.preferences": async () => preferences.get(), "app.setPreferences": async (request) => { const next = preferences.set(labTime === undefined ? request : { language: request.language, theme: request.theme }); applyMenuBar(); return next; },
    "app.loginItem": async () => loginItem(),
    "app.setLoginItem": async ({ enabled }) => {
      if (!loginItem().available) throw Object.assign(new Error("dev"), { appError: { code: "INVALID_REQUEST", message: "설치한 앱에서만 로그인 항목을 켤 수 있습니다(지금은 개발 실행 중).", retryable: false } });
      app.setLoginItemSettings({ openAtLogin: enabled });
      return loginItem();
    } });
  /** Every request, from the window or from the student's Claude Code. */
  const dispatch = async (envelope: unknown): Promise<IpcResult<unknown>> => {
    // A native boundary remains a boundary. Never inject chosen file paths or silently open OS UI.
    const channel = (envelope as { channel?: unknown } | null)?.channel;
    const manualLabAction = labVisible && typeof channel === 'string' && ['submit.choose', 'learning.watch', 'learning.openQuiz'].includes(channel);
    const labRecording = labTime !== undefined && channel === 'recording.start';
    if (agent && !manualLabAction && !labRecording && typeof channel === 'string' && agentNativeChannels.has(channel)) return { ok: false, error: { code: 'SCOPE_VIOLATION', message: 'NATIVE_REQUIRED: 이 사용자 단계는 실제 앱에서 확인해야 합니다. CLI로 우회하지 않습니다.', retryable: false } };
    if (labTime !== undefined && typeof channel === 'string' && !labAllows(channel)) {
      return { ok: false, error: { code: 'SCOPE_VIOLATION', message: 'LMS 테스트에서는 이 외부 서비스나 시스템 동작을 실행하지 않습니다.', retryable: false } };
    }
    return router(envelope);
  };
  ipcMain.handle(INVOKE_CHANNEL, (event, envelope: unknown) => {
    if (event.senderFrame?.url !== uiUrl.href) {
      return { ok: false, error: { code: "SCOPE_VIOLATION", message: "허용되지 않은 요청입니다.", retryable: false } };
    }
    return dispatch(envelope);
  });
  const pdfTexts = new PdfTexts({ dir: join(app.getPath("userData"), "pdf-text"), extract: pdfPageTexts });
  runTool = createToolRunner({ handle: dispatch, briefing, folder: courseFolder, locate: (path) => workingCopy.locate(path), pdfPages: (path) => pdfTexts.pages(path), collect,
    files: { save: (request) => studentFiles.save(request), find: (path) => studentFiles.find(path), changed: courseChanged },
    openSubmission: (target) => openUi(undefined, { kind: "submit.open", ...target }),
    recorder: {
    active: () => recordings.active,
    run: async (command) => {
      const answer = await recordingRemote.run(command);
      // A window that lost the microphone cannot stop it; what reached the disk is still saved.
      if (command.action === "stop" && recordings.activeId) await recordings.stopActive("user");
      return answer;
    },
  } });
  if (!diagnostic) { await claudeConnection.resume(); void refreshWorkingCopy().catch(() => undefined); }
  const filesSmokeDir = process.argv.find((arg) => arg.startsWith("--files-smoke="))?.split("=")[1];
  if (filesSmokeDir !== undefined) {
    await runFilesSmoke(uiEntry, filesSmokeDir);
    app.quit();
    return;
  }
  app.setAboutPanelOptions({ applicationName: "YOLO UNIV", iconPath: brandIcon });
  if (process.platform === "darwin") {
    app.dock?.setIcon(brandIcon);
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { label: "YOLO UNIV", submenu: [
        { role: "about", label: "YOLO UNIV에 관하여" }, { type: "separator" },
        { role: "hide", label: "YOLO UNIV 가리기" }, { role: "hideOthers" }, { role: "unhide" },
        { type: "separator" }, { role: "quit", label: "YOLO UNIV 종료" },
      ] },
      { role: "editMenu" }, { role: "viewMenu" }, { role: "windowMenu" },
    ]));
  }
  // Opened at Mac login, or by the student's Claude Code, with the menu bar on: no window until the student asks for it.
  const startHidden = !agent && !process.argv.some((arg) => arg.startsWith("--ui-smoke=")) && !!menuBar?.shown && (process.argv.includes(BACKGROUND_ARG) || (loginItem().available && app.getLoginItemSettings().wasOpenedAtLogin));
  if (startHidden) app.dock?.hide();
  const window = startHidden ? undefined : createWindow();
  if (!window) {
    app.on("activate", () => { if (!closing && !BrowserWindow.getAllWindows().some((w) => w !== watchWindow() && !w.isDestroyed() && w.isVisible())) openUi(); });
    return;
  }
  if (agent) { await new Promise<void>((resolve, reject) => { window.webContents.once('did-finish-load', () => resolve()); window.webContents.once('did-fail-load', () => reject(new Error('UI_LOAD_FAILED'))); }); await attachAgent(window, agentOutput!, agent, flow, labDate); return; }
  const smokeDir = process.argv.find((arg) => arg.startsWith("--ui-smoke="))?.split("=")[1];
  if (smokeDir !== undefined) {
    await runUiSmoke(window, smokeDir);
    app.quit();
    return;
  }
  app.on("activate", () => {
    if (closing) return;
    const watch = watchWindow();
    if (!BrowserWindow.getAllWindows().some((w) => w !== watch && !w.isDestroyed() && w.isVisible())) openUi();
  });
}).catch(error => {
  if (!agent) throw error;
  console.error('[agent] startup failed; no commands were replayed');
  app.exit(1);
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit();
  else lastWindowClosed?.();
});
