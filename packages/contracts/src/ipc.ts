import { z } from "zod";
import { ArtifactScope, ArtifactInput, ArtifactJob, ArtifactRuntime, ArtifactFile, checkArtifactScope } from './artifacts.ts';
import { RunChanges } from "./files.ts";
import { AccountKey, Id, SchemaVersion, UtcTimestamp } from "./common.ts";
import { OwnTask } from "./todos.ts";
import { AppError } from "./errors.ts";
import { RunEvent } from "./events.ts";
import { CatchUpPlan, CatchUpState, CourseLearningStatus, CourseMeeting, CourseSyllabus, Memo, WatchPlan, WatchRate, WatchState } from "./learning.ts";
import { AutomationSettings, ImportedDocKind, LectureMention, LectureSourceId, PdfTranslationSkip, PreferredLanguage, MentionCandidate, MAX_CORRECTION_SEGMENTS, MAX_SEGMENT_TEXT, MediaAsset, Recording, Transcript, TranscriptionJob } from "./media.ts";
import { CollectionManifest, Course, SyncRun } from "./lms.ts";
import { ChatTurn, ComposerDraft, PreparedAttachment, Run, Session } from "./sessions.ts";

/** WBS-100: screen theme. "system" follows the macOS appearance (the default and the earlier behaviour). */
export const ThemePreference = z.enum(["system", "light", "dark"]);
export type ThemePreference = z.infer<typeof ThemePreference>;

export const CredentialStatus = z.object({
  school: z.boolean(),
  /** The school refused the saved password; nothing is retried until it is saved again. */
  schoolRejected: z.boolean(),
  canvasToken: z.boolean(),
  /** WBS-092: a HeyGen API key is saved, and the voice chosen for explanation videos. */
  heygen: z.boolean(),
  heygenVoiceId: z.string().optional(),
  /** False when the Mac's Keychain-backed encryption is unavailable, so nothing can be saved. */
  available: z.boolean(),
});
export type CredentialStatus = z.infer<typeof CredentialStatus>;
/** WBS-092: a HeyGen voice for the explanation video (Starfish engine). */
export const HeygenVoice = z.object({ voiceId: z.string(), name: z.string(), language: z.string(), gender: z.string(), preview: z.string().url().optional() });

/**
 * Renderer → host request channels (ADR-002: preload exposes only these).
 * The host re-validates every request with the same schema; renderer-side
 * validation is a convenience, not a security boundary.
 */
const TerminalId = z.string().uuid();
/** WBS-085/107: class times per course and where they came from (entered, the syllabus, course.md). */
const TimetableCourses = z.object({ courses: z.array(z.object({ courseId: Id, title: z.string(), meetings: z.array(CourseMeeting), source: z.enum(["manual", "syllabus", "course_md", "none"]) })) });
/** WBS-081: a file a conversation made (in its folder, or written elsewhere by its file tools). */
export const ChatOutput = z.object({
  id: z.string().regex(/^[0-9a-f]{32}$/), name: z.string(), location: z.string(), where: z.enum(["folder", "elsewhere"]),
  bytes: z.number().int().nonnegative(), modifiedAt: z.string(), kind: z.enum(["text", "pdf", "image", "other"]), openable: z.boolean(),
});
export type ChatOutput = z.infer<typeof ChatOutput>;
/** WBS-097: host-owned assignment/session binding; no renderer-supplied paths. */
const AssignmentScope = z.object({ courseId: Id, assignmentId: Id });
export const AssignmentWorkspace = z.object({
  sessionId: Id, title: z.string(), phase: z.enum(['idle', 'generating', 'exporting', 'interrupted']), error: z.string(),
  sourceToken: z.string(), sources: z.array(z.object({ id: z.string(), title: z.string(), status: z.enum(['available', 'missing']), reason: z.string().optional(), characters: z.number().int().nonnegative(), required: z.boolean() })),
  revision: Id.optional(), previewUrl: z.string().max(500).optional(),
  versions: z.array(z.object({ id: Id, createdAt: z.string(), pdf: z.boolean() })),
});
export const AssignmentFileRole = z.enum(["reference", "draft", "submission"]);
export type AssignmentFileRole = z.infer<typeof AssignmentFileRole>;
export const AssignmentFileOrigin = z.enum(["student", "ai_draft", "ai_slides", "lms_submission", "app_submission", "drive_import", "drive_edit"]);
export type AssignmentFileOrigin = z.infer<typeof AssignmentFileOrigin>;
export const AssignmentFolderView = z.object({
  id: Id, courseId: Id, kind: z.enum(["lms", "custom"]), title: z.string().min(1).max(300),
  dueAt: z.string().nullable().optional(),
  fileCount: z.number().int().nonnegative(), referenceCount: z.number().int().nonnegative(), draftCount: z.number().int().nonnegative(), submissionCount: z.number().int().nonnegative(),
  createdAt: UtcTimestamp, updatedAt: UtcTimestamp,
});
export type AssignmentFolderView = z.infer<typeof AssignmentFolderView>;
export const AssignmentFileView = z.object({
  id: Id, courseId: Id, folderId: Id, role: AssignmentFileRole,
  name: z.string().min(1).max(300), title: z.string().min(1).max(300),
  mediaType: z.string().min(1), bytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/),
  origin: AssignmentFileOrigin,
  attempt: z.number().int().positive().optional(), submittedAt: z.string().optional(), archived: z.boolean().optional(),
  createdAt: UtcTimestamp, updatedAt: UtcTimestamp,
});
export type AssignmentFileView = z.infer<typeof AssignmentFileView>;
export const ConversationState = z.object({
  messages: z.array(z.object({ id: z.string(), role: z.enum(['user', 'assistant', 'system']), text: z.string(), tools: z.array(z.object({ id: z.string(), name: z.string(), input: z.string() })) })),
  busy: z.boolean(), connected: z.boolean(), error: z.string(), model: z.string(), effort: z.string(), mode: z.string(),
  models: z.array(z.object({ value: z.string(), resolvedModel: z.string().optional(), displayName: z.string(), supportedEffortLevels: z.array(z.string()).optional(), supportsAutoMode: z.boolean().optional() })),
  commands: z.array(z.object({ name: z.string(), description: z.string(), argumentHint: z.string() })),
  permissions: z.array(z.object({ id: z.string(), tool: z.string(), input: z.record(z.string(), z.unknown()) })), totalCost: z.number(), tokens: z.number(), sessionId: z.string(),
});
/** Getting started: the official Claude Code on this Mac, as the student needs it. */
export const ClaudeReadiness = z.object({
  state: z.enum(["ready", "not_installed", "not_logged_in", "blocked", "failed"]),
  message: z.string().max(400),
  version: z.string().max(40).optional(),
  checkedAt: z.string(),
});
export type ClaudeReadiness = z.infer<typeof ClaudeReadiness>;
export const SttStatus = z.object({ state: z.enum(['missing', 'installing', 'ready', 'failed', 'unsupported']), message: z.string() });
export type SttStatus = z.infer<typeof SttStatus>;
export const LoginItem = z.object({ available: z.boolean(), enabled: z.boolean(), needsApproval: z.boolean() });
export type LoginItem = z.infer<typeof LoginItem>;

/** A saved exam-prep note: the weeks it covers, in course order. */
export const ExamPack = z.object({ id: z.string().regex(/^[0-9a-f]{16}$/), weekIds: z.array(Id).min(1).max(40), markdown: z.string(), generatedAt: z.string() });
export type ExamPack = z.infer<typeof ExamPack>;

/** Google Drive sync, as the settings screen shows it. Tokens and paths never reach the renderer. */
export const DriveSyncStatus = z.object({
  /** The app has its Google sign-in set up (a release, or a developer build with the OAuth client). */
  configured: z.boolean(),
  /** The Mac's Keychain-backed encryption works, so the Google sign-in can be kept. */
  available: z.boolean(),
  connected: z.boolean(),
  /** file: the app only sees what it made itself, so files put into the Drive folders by hand do not come in. */
  access: z.enum(['full', 'file']),
  email: z.string().optional(),
  /** Google ended the sign-in (revoked, or expired): connect again. */
  needsReconnect: z.boolean(),
  phase: z.enum(["idle", "connecting", "syncing"]),
  progress: z.object({ done: z.number().int().nonnegative(), total: z.number().int().nonnegative().optional(), current: z.string().optional() }).optional(),
  paused: z.boolean(),
  uploadRecordings: z.boolean(),
  uploadVideos: z.boolean(),
  lastSyncAt: z.string().optional(),
  lastError: z.string().optional(),
  /** Files kept in Drive by sync. */
  files: z.number().int().nonnegative(),
  /** What the last syncs did that the student should know (newest first). */
  notices: z.array(z.object({ at: z.string(), text: z.string() })),
  /** Taken off in Drive: restorable. */
  removed: z.array(z.object({ key: z.string(), title: z.string(), course: z.string(), at: z.string(), reason: z.enum(["drive-deleted", "replaced"]) })),
  /** Files in the Drive folders the app does not take in. */
  ignored: z.number().int().nonnegative(),
  storage: z.object({ usage: z.number().nonnegative(), limit: z.number().nonnegative().optional() }).optional(),
  /** The owner's LMS server (services/lms-mcp) as its 서버/서버 상태.json in Drive says; absent without one. */
  server: z.object({ checkedAt: z.string().optional(), lastGoodRun: z.string().optional(), outcome: z.string().max(40).optional(), message: z.string().max(500).optional(), loginBlocked: z.boolean() }).optional(),
  /** Recordings that came through Drive's 받은 녹음 folder and wait to be imported. */
  inbox: z.number().int().nonnegative().optional(),
});
export type DriveSyncStatus = z.infer<typeof DriveSyncStatus>;

/** The local MCP connection (host/src/mcp): the student's own Claude Code reading this app. */
export const McpStatus = z.object({
  enabled: z.boolean(),
  /** The app is ready to answer. */
  listening: z.boolean(),
  /** Claude Code sessions using the app now. */
  sessions: z.number().int().nonnegative(),
  lastUsedAt: z.string().optional(),
  problem: z.string().optional(),
  /** The app's plugin is in Claude Code's folder. */
  installed: z.boolean(),
  /** Claude Code has asked this app something at least once. */
  used: z.boolean(),
  /** Where the plugin is. */
  folder: z.string(),
});
export type McpStatus = z.infer<typeof McpStatus>;

export const IpcChannels = {
  'artifacts.inputs': { request: ArtifactScope.superRefine(checkArtifactScope), response: ArtifactInput },
  'artifacts.prepare': { request: ArtifactScope.extend({ sourceToken: z.string().regex(/^[0-9a-f]{64}$/), allowMissing: z.boolean(), includedSourceIds: z.array(z.string().max(300)).max(2000).optional() }).superRefine(checkArtifactScope), response: ArtifactJob },
  'artifacts.list': { request: z.object({ courseId: Id }), response: z.object({ jobs: z.array(ArtifactJob).max(100) }) },
  'artifacts.state': { request: z.object({ courseId: Id, id: Id }), response: ArtifactJob },
  'artifacts.export': { request: z.object({ courseId: Id, id: Id, reviewToken: z.string().regex(/^[0-9a-f]{64}$/) }), response: ArtifactJob },
  'artifacts.cancel': { request: z.object({ courseId: Id, id: Id }), response: z.object({}) },
  'artifacts.open': { request: z.object({ courseId: Id, id: Id, file: ArtifactFile, how: z.enum(['open', 'reveal']) }), response: z.object({}) },
  'artifacts.runtime': { request: z.object({}), response: ArtifactRuntime },
  'artifacts.setup': { request: z.object({ which: z.enum(['video', 'pptx']) }), response: ArtifactRuntime },
  'assignment.open': { request: AssignmentScope.extend({ reset: z.boolean().optional() }), response: AssignmentWorkspace },
  'assignment.state': { request: AssignmentScope, response: AssignmentWorkspace },
  'assignment.generate': { request: AssignmentScope.extend({ sourceToken: z.string().regex(/^[0-9a-f]{64}$/), allowMissing: z.boolean(), includedSourceIds: z.array(z.string().max(300)).max(2000).optional() }), response: AssignmentWorkspace },
  'assignment.cancel': { request: AssignmentScope, response: z.object({}) },
  'assignment.export': { request: AssignmentScope.extend({ revision: Id }), response: AssignmentWorkspace },
  'assignment.showPdf': { request: AssignmentScope.extend({ revision: Id, how: z.enum(['open', 'reveal']) }), response: z.object({}) },
  /** Per-course assignment directory: LMS + custom folders and files separated by role (reference / draft / submission). */
  'assignment.files': { request: z.object({ courseId: Id }), response: z.object({ folders: z.array(AssignmentFolderView), files: z.array(AssignmentFileView) }) },
  'assignment.createFolder': { request: z.object({ courseId: Id, title: z.string().trim().min(1).max(200) }), response: z.object({ folder: AssignmentFolderView }) },
  'assignment.renameFolder': { request: z.object({ courseId: Id, folderId: Id, title: z.string().trim().min(1).max(200) }), response: z.object({ folder: AssignmentFolderView }) },
  'assignment.deleteFolder': { request: z.object({ courseId: Id, folderId: Id }), response: z.object({}) },
  'assignment.chooseFiles': { request: z.object({ mode: z.enum(["files", "folder"]) }), response: z.object({ planId: Id.optional(), files: z.array(z.object({ id: Id, name: z.string(), relativePath: z.string(), bytes: z.number().int().nonnegative(), problem: z.string().optional() })) }) },
  'assignment.importFiles': { request: z.object({ planId: Id, courseId: Id, items: z.array(z.object({ id: Id, folderId: Id, role: AssignmentFileRole, title: z.string().max(300).optional() })).min(1).max(200) }), response: z.object({ added: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), failed: z.array(z.object({ id: Id, message: z.string() })) }) },
  'assignment.changeFile': { request: z.object({ courseId: Id, fileId: Id, folderId: Id.optional(), role: AssignmentFileRole.optional(), title: z.string().trim().min(1).max(300).optional(), /** The file's own name, as it is handed in; its extension stays. */ name: z.string().trim().min(1).max(200).optional(), remove: z.boolean().optional() }), response: z.object({}) },
  'assignment.openFile': { request: z.object({ courseId: Id, fileId: Id, how: z.enum(["open", "reveal"]) }), response: z.object({}) },
  'assignment.readFile': { request: z.object({ courseId: Id, fileId: Id }), response: z.object({ mediaType: z.string().min(1), bytes: z.instanceof(Uint8Array) }) },
  'assignment.syncSubmissions': { request: z.object({ courseId: Id.optional() }), response: z.object({ checked: z.number().int().nonnegative(), downloaded: z.number().int().nonnegative(), skipped: z.number().int().nonnegative(), errors: z.array(z.string()) }) },
  'stt.status': { request: z.object({ refresh: z.boolean().optional() }), response: SttStatus },
  'stt.prepare': { request: z.object({}), response: SttStatus },
  'stt.cancel': { request: z.object({}), response: SttStatus },
  /** WBS-081: files the conversation made; a text one can be read in the app, any listed one shown in Finder or opened. */
  'chat.outputs': { request: z.object({ appSessionId: TerminalId }), response: z.object({ files: z.array(ChatOutput), folder: z.string() }) },
  'chat.readOutput': { request: z.object({ appSessionId: TerminalId, id: ChatOutput.shape.id }), response: z.object({ text: z.string() }) },
  'chat.showOutput': { request: z.object({ appSessionId: TerminalId, id: ChatOutput.shape.id, how: z.enum(["open", "reveal"]) }), response: z.object({}) },
  'chat.open': { request: z.object({ appSessionId: TerminalId }), response: ConversationState },
  'chat.state': { request: z.object({ appSessionId: TerminalId }), response: ConversationState },
  /** `viewing` (WBS-082): what the user has open, so the course chat looks at that week's material first. */
  'chat.send': { request: z.object({ appSessionId: TerminalId, requestId: TerminalId, text: z.string().trim().min(1).max(100000), viewing: z.object({ week: z.string().max(200).optional(), title: z.string().max(300).optional(), page: z.number().int().positive().optional() }).optional() }), response: ConversationState },
  'chat.configure': { request: z.object({ appSessionId: TerminalId, model: z.string().max(200).optional(), effort: z.string().max(30).optional(), mode: z.string().max(30).optional() }), response: ConversationState },
  'chat.answer': { request: z.object({ appSessionId: TerminalId, permissionId: TerminalId, allow: z.boolean(), answers: z.record(z.string(), z.string()).optional() }), response: ConversationState },
  'chat.interrupt': { request: z.object({ appSessionId: TerminalId }), response: ConversationState },
  'chat.info': { request: z.object({ appSessionId: TerminalId, kind: z.enum(['context', 'cost', 'usage', 'mcp', 'skills']) }), response: z.object({ text: z.string() }) },
  'chat.rewind': { request: z.object({ appSessionId: TerminalId, messageId: TerminalId, preview: z.boolean() }), response: z.object({ canRewind: z.boolean(), error: z.string().optional(), filesChanged: z.array(z.string()).optional(), insertions: z.number().optional(), deletions: z.number().optional(), skippedLinks: z.number().optional() }) },
  'chat.detach': { request: z.object({ appSessionId: TerminalId }), response: z.object({}) },
  "terminal.stage": { request: z.object({ appSessionId: TerminalId, attachmentId: TerminalId }), response: z.object({ text: z.string() }) },
  "collection.run": {
    request: z.object({ scope: z.enum(["course", "all_courses"]), courseId: Id.optional() }),
    response: z.object({ syncRunId: Id }),
  },
  "collection.status": {
    request: z.object({}),
    response: z.object({ lastSucceeded: SyncRun.optional(), current: SyncRun.optional() }),
  },
  /**
   * CR-061 / WBS-061: the code a development run was built from (branch,
   * commit, WBS task, worktree folder). A packaged app answers `dev: false`.
   */
  /** WBS-071: this Mac's app preferences. */
  /** WBS-080: open the macOS Settings pane for a permission (screen recording, microphone). */
  "app.openSettings": { request: z.object({ pane: z.enum(["screen", "microphone"]) }), response: z.object({}) },
  "drive.status": { request: z.object({}), response: DriveSyncStatus },
  "drive.connect": { request: z.object({}), response: DriveSyncStatus },
  "drive.cancelConnect": { request: z.object({}), response: DriveSyncStatus },
  "drive.disconnect": { request: z.object({}), response: DriveSyncStatus },
  "drive.syncNow": { request: z.object({}), response: DriveSyncStatus },
  "drive.configure": { request: z.object({ paused: z.boolean().optional(), uploadRecordings: z.boolean().optional(), uploadVideos: z.boolean().optional() }), response: DriveSyncStatus },
  "drive.restore": { request: z.object({ key: z.string().min(1).max(200) }), response: DriveSyncStatus },
  "drive.openFolder": { request: z.object({}), response: z.object({}) },
  "app.preferences": { request: z.object({}), response: z.object({ language: PreferredLanguage, automation: AutomationSettings, theme: ThemePreference }) },
  /**
   * Getting started: whether the official Claude Code is installed and logged in
   * with a subscription on this Mac. Runs `claude --version` and `claude auth
   * status` only (no model request); the answer never carries e-mail or org.
   */
  "app.claudeStatus": { request: z.object({ refresh: z.boolean().optional() }), response: ClaudeReadiness },
  /** Opens Terminal with the official installer (when missing) and then `claude` to log in; the student finishes there. */
  "app.claudeSetup": { request: z.object({}), response: z.object({}) },
  /** Opens Terminal with the student's Claude Code and a first question about their school work. */
  "app.claudeAsk": { request: z.object({}), response: z.object({}) },
  /** Opening at Mac login (menu bar only, no window). Only the installed app can register; macOS may ask the student to allow it. */
  "app.loginItem": { request: z.object({}), response: LoginItem },
  "app.setLoginItem": { request: z.object({ enabled: z.boolean() }), response: LoginItem },
  /** Alerts: the dashboard's hidden to-do keys (`<courseId>:<item>`), which get no deadline alerts. */
  "alerts.skip": { request: z.object({ keys: z.array(z.string().max(600)).max(2000) }), response: z.object({}) },
  /** Any part may be given; the others stay as they are. */
  "app.setPreferences": { request: z.object({ language: PreferredLanguage.optional(), automation: AutomationSettings.partial().optional(), theme: ThemePreference.optional() }), response: z.object({ language: PreferredLanguage, automation: AutomationSettings, theme: ThemePreference }) },
  /** WBS-083: automatic steps waiting, running and recently finished. */
  "automation.status": { request: z.object({}), response: z.object({ running: z.string().optional(), waiting: z.number().int().nonnegative(), recent: z.array(z.object({ title: z.string(), at: z.string(), ok: z.boolean(), message: z.string().optional() })) }) },
  /** WBS-126: correction then 정리본 for the lectures the student picked (one week's originals); what each still needs. */
  "automation.lectures": { request: z.object({ courseId: Id, assetIds: z.array(Id).min(1).max(200) }), response: z.object({ queued: z.number().int().nonnegative(), done: z.number().int().nonnegative(), untranscribed: z.number().int().nonnegative() }) },
  /** WBS-083: review/preview notes per course week, made automatically or on request. */
  "study.list": { request: z.object({ courseId: Id }), response: z.object({ notes: z.array(z.object({ weekId: Id, kind: z.enum(["review", "preview"]), markdown: z.string(), generatedAt: z.string() })), exams: z.array(ExamPack).default([]) }) },
  /** An exam-prep note for the weeks the student picked, written by the official Claude Code. */
  "study.exam": { request: z.object({ courseId: Id, weekIds: z.array(Id).min(1).max(40) }), response: ExamPack },
  /** A polite email to the professor drafted from the student's words; the recipient comes from the syllabus. Nothing is sent. */
  "mail.draft": { request: z.object({ courseId: Id, kind: z.enum(["absence", "assignment", "grade", "question", "other"]), detail: z.string().trim().min(1).max(2000) }),
    response: z.object({ subject: z.string().max(200), body: z.string().max(5000), to: z.string().nullable(), professor: z.string().nullable() }) },
  /** Opens the draft in the student's own mail app (mailto:); the student sends it there. */
  "mail.open": { request: z.object({ to: z.string().max(200).optional(), subject: z.string().max(200), body: z.string().max(5000) }), response: z.object({}) },
  "study.make": { request: z.object({ courseId: Id, weekId: Id, kind: z.enum(["review", "preview"]) }), response: z.object({ weekId: Id, kind: z.enum(["review", "preview"]), markdown: z.string(), generatedAt: z.string() }) },
  "app.build": {
    request: z.object({}),
    response: z.object({
      dev: z.boolean(),
      branch: z.string().max(200).optional(),
      commit: z.string().regex(/^[0-9a-f]{4,40}$/).optional(),
      task: z.string().regex(/^WBS-\d{3}$/).optional(),
      dirty: z.boolean().optional(),
      folder: z.string().max(200).optional(),
    }),
  },
  /** Whether sign-in details are saved on this Mac; values are never sent back (WBS-040). */
  "credentials.status": {
    request: z.object({}),
    response: CredentialStatus,
  },
  /** Tries the school sign-in once with these details and saves them only if the school accepts. */
  "credentials.saveSchool": {
    request: z.object({ schoolId: z.string().trim().min(1).max(64), password: z.string().min(1).max(256) }),
    response: CredentialStatus,
  },
  /** Checks the Canvas access token against Canvas and saves it only if it works. */
  "credentials.saveCanvasToken": {
    request: z.object({ token: z.string().trim().min(10).max(512) }),
    response: CredentialStatus,
  },
  /** WBS-092: checks the HeyGen API key by listing voices and saves it only if HeyGen accepts it. */
  "credentials.saveHeygenKey": { request: z.object({ key: z.string().trim().min(8).max(512) }), response: z.object({ status: CredentialStatus, voices: z.array(HeygenVoice) }) },
  "credentials.heygenVoices": { request: z.object({}), response: z.object({ voices: z.array(HeygenVoice) }) },
  "credentials.heygenPreview": { request: z.object({ voiceId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/) }), response: z.object({ bytes: z.instanceof(Uint8Array), mediaType: z.string() }) },
  "credentials.setHeygenVoice": { request: z.object({ voiceId: z.string().regex(/^[A-Za-z0-9_-]{1,120}$/) }), response: CredentialStatus },
  "credentials.clear": {
    request: z.object({ which: z.enum(["school", "canvasToken", "heygen"]) }),
    response: CredentialStatus,
  },
  /**
   * CR-054 / WBS-055: completion, attendance, deadlines and submission state
   * as the LMS shows them, read only. Cached; `refresh` reads the LMS again.
   */
  "learning.status": {
    request: z.object({ courseId: Id, refresh: z.boolean().optional() }),
    response: z.object({ status: CourseLearningStatus.optional() }),
  },
  /**
   * WBS-119: what one touch would do across every course of the account, read
   * fresh from the LMS. `skip` holds the dashboard's hidden to-do keys
   * (`<courseId>:<moduleItemId>`), left out of the plan.
   */
  "catchup.plan": { request: z.object({ skip: z.array(z.string().max(600)).max(2000).optional() }), response: CatchUpPlan },
  /** Runs the plan the student confirmed, one step at a time, in the background. */
  "catchup.start": { request: z.object({ planId: Id }), response: CatchUpState },
  "catchup.status": { request: z.object({}), response: CatchUpState },
  /** Stops after the current step; transcriptions already queued keep their place in the queue. */
  "catchup.cancel": { request: z.object({}), response: CatchUpState },
  /**
   * WBS-121: the open online lectures not yet completed in the LMS, across every
   * course of the account, read fresh; `skip` as for catchup.plan. Changes nothing.
   */
  "watchlist.plan": { request: z.object({ skip: z.array(z.string().max(600)).max(2000).optional() }), response: WatchPlan },
  /** Plays the confirmed lectures one after another in the LMS player, visible or in a hidden background window. */
  "watchlist.start": { request: z.object({ planId: Id, rate: WatchRate, background: z.boolean().optional() }), response: WatchState },
  "watchlist.status": { request: z.object({}), response: WatchState },
  /** Switches the active watch window between visible and hidden background playback. */
  "watchlist.setBackground": { request: z.object({ background: z.boolean() }), response: WatchState },
  /** Stops moving on; closes the window in background mode or leaves it open when visible. */
  "watchlist.stop": { request: z.object({}), response: WatchState },
  /**
   * CR-054 / WBS-056: the user opened this LMS material (PDF) in the app; let
   * the LMS's own viewer record the view. Answers with the status read again.
   */
  /**
   * CR-054 / WBS-057: opens the lecture's LMS page in a visible app window for the
   * user to watch in the official player. Returns once it is open; a
   * `learning.watchClosed` push follows when the user closes it.
   */
  /** CR-054 / WBS-059: a quiz's LMS page in a visible app window; the user takes it there. Not for lockdown-browser quizzes. */
  "learning.openQuiz": {
    request: z.object({ courseId: Id, moduleItemId: z.string().regex(/^\d{1,20}$/).optional(), quizId: z.string().regex(/^\d{1,20}$/).optional() })
      .refine((r) => r.moduleItemId !== undefined || r.quizId !== undefined, "moduleItemId or quizId"),
    response: z.object({}),
  },
  "learning.watch": {
    request: z.object({ courseId: Id, moduleItemId: z.string().regex(/^\d{1,20}$/) }),
    response: z.object({}),
  },
  "learning.recordView": {
    request: z.object({ courseId: Id, moduleItemId: z.string().regex(/^\d{1,20}$/) }),
    response: z.object({ status: CourseLearningStatus.optional() }),
  },
  "library.manifest": {
    request: z.object({ courseId: Id }),
    response: z.object({ manifest: CollectionManifest.optional() }),
  },
  /** Courses that have a collected manifest on this Mac, for the signed-in account. */
  "library.courses": {
    request: z.object({}),
    response: z.object({ courses: z.array(Course) }),
  },
  /**
   * One stored original, looked up through the course manifest so the renderer
   * can never name a file path. The host re-hashes it before answering.
   */
  "library.asset": {
    request: z.object({ courseId: Id, assetId: Id }),
    response: z.object({ mediaType: z.string().min(1), bytes: z.instanceof(Uint8Array) }),
  },
  /** WBS-072: the translated copy of a collected PDF made before (pages translated, pages left as the original). */
  "library.pdfTranslation": {
    request: z.object({ courseId: Id, assetId: Id, language: PreferredLanguage }),
    response: z.object({ bytes: z.instanceof(Uint8Array).optional(), pages: z.array(z.number().int().positive()), skipped: z.array(PdfTranslationSkip) }),
  },
  /** WBS-072: on request, Claude Code translates pages from–to (at most 40) and they are added to the copy. */
  "library.translatePdf": {
    request: z.object({ courseId: Id, assetId: Id, language: PreferredLanguage, from: z.number().int().positive(), to: z.number().int().positive() }),
    response: z.object({ bytes: z.instanceof(Uint8Array), pages: z.array(z.number().int().positive()), skipped: z.array(PdfTranslationSkip), untranslated: z.number().int().nonnegative(), stopped: z.boolean() }),
  },
  "library.cancelPdfTranslation": { request: z.object({}), response: z.object({}) },
  /** WBS-082: the course's summary file (course.md) made by Claude Code on request; `stale` when material changed since. */
  "course.knowledge": {
    request: z.object({ courseId: Id }),
    response: z.object({ markdown: z.string().optional(), generatedAt: z.string().optional(), stale: z.boolean(), meetings: z.array(CourseMeeting), running: z.boolean() }),
  },
  "course.makeKnowledge": {
    request: z.object({ courseId: Id }),
    response: z.object({ markdown: z.string().optional(), generatedAt: z.string().optional(), stale: z.boolean(), meetings: z.array(CourseMeeting), running: z.boolean() }),
  },
  "course.cancelKnowledge": { request: z.object({ courseId: Id }), response: z.object({}) },
  /** WBS-107: the course syllabus as the app keeps it (nothing is fetched). */
  "course.syllabus": { request: z.object({ courseId: Id }), response: CourseSyllabus },
  /** WBS-107: read the syllabus again from the school (read only) and the collected files; a failed source keeps its last copy. */
  "course.refreshSyllabus": { request: z.object({ courseId: Id }), response: CourseSyllabus },
  /** WBS-086: memos per course week (weekId absent = "주차 없음"). */
  "memo.get": { request: z.object({ courseId: Id, weekId: Id.optional() }), response: Memo },
  "memo.save": { request: z.object({ courseId: Id, weekId: Id.optional(), text: z.string().max(200_000), base: z.string().nullable() }), response: Memo },
  "memo.cleanup": { request: z.object({ courseId: Id, weekId: Id.optional() }), response: Memo },
  "memo.apply": { request: z.object({ courseId: Id, weekId: Id.optional(), action: z.enum(["use_cleaned", "undo", "discard_cleaned"]) }), response: Memo },
  /** The text of one page of a collected PDF, to put the page being read into a memo. */
  "memo.pageText": { request: z.object({ courseId: Id, assetId: Id, page: z.number().int().positive() }), response: z.object({ text: z.string() }) },
  /** WBS-088: the student's own files for a course week or 기타 자료 (weekId absent). Picked in a file dialog, copied into the app. */
  "materials.choose": { request: z.object({}), response: z.object({ planId: Id.optional(), files: z.array(z.object({ id: Id, name: z.string(), bytes: z.number().int().nonnegative(), problem: z.string().optional() })) }) },
  "materials.add": { request: z.object({ planId: Id, courseId: Id, files: z.array(z.object({ id: Id, title: z.string().max(300), weekId: Id.optional() })).min(1).max(50) }), response: z.object({ added: z.number().int().nonnegative(), failed: z.array(z.object({ id: Id, message: z.string() })) }) },
  /** Move to another week (null = 기타 자료), rename, or remove from the course (the app's copy only). */
  "materials.change": { request: z.object({ courseId: Id, resourceId: Id, weekId: Id.nullable().optional(), title: z.string().max(300).optional(), remove: z.boolean().optional() }), response: z.object({}) },
  /** WBS-085: class times per course — the student's own, else those found in course.md. */
  /** 나의 할 일 of the current school account, and the LMS items taken off the to-do list (null: not handed over by the app yet). */
  "tasks.list": { request: z.object({}), response: z.object({ tasks: z.array(OwnTask), hidden: z.array(z.string()).nullable() }) },
  /** Without `id` a new one; with it, only the parts given change. */
  "tasks.save": { request: z.object({ id: Id.optional(), text: z.string().trim().min(1).max(300).optional(), done: z.boolean().optional(), dueAt: UtcTimestamp.nullable().optional() }), response: z.object({ tasks: z.array(OwnTask) }) },
  "tasks.remove": { request: z.object({ id: Id }), response: z.object({ tasks: z.array(OwnTask) }) },
  /** The list the window kept before it was the app's record. */
  "tasks.import": { request: z.object({ tasks: z.array(OwnTask.pick({ id: true, text: true, done: true })).max(500) }), response: z.object({ tasks: z.array(OwnTask) }) },
  "tasks.setHidden": { request: z.object({ accountKey: AccountKey, keys: z.array(z.string().max(600)).max(2000) }), response: z.object({}) },
  "mcp.status": { request: z.object({}), response: McpStatus },
  "mcp.setEnabled": { request: z.object({ enabled: z.boolean() }), response: McpStatus },
  "timetable.get": { request: z.object({}), response: TimetableCourses },
  /**
   * The semester as a calendar file: deadlines still to do (minus the dashboard's
   * hidden keys) and weekly class times until the end of term. The student picks
   * where to save it; the file then opens in their calendar app, which asks
   * before adding anything.
   */
  "calendar.export": { request: z.object({ skip: z.array(z.string().max(600)).max(2000) }), response: z.object({ saved: z.boolean(), deadlines: z.number().int().nonnegative(), classes: z.number().int().nonnegative(), fileName: z.string().max(300).optional() }) },
  /** `meetings: null` drops the student's times and uses course.md again. */
  "timetable.set": { request: z.object({ courseId: Id, meetings: z.array(CourseMeeting).max(20).nullable() }), response: TimetableCourses },
  /** WBS-058: picks a file for a collected LMS assignment and reads the assignment again; nothing is sent. */
  "submit.choose": { request: z.object({ courseId: Id, resourceId: Id }), response: z.object({ planId: Id.optional(), fileName: z.string().optional(), bytes: z.number().int().nonnegative().optional(), problem: z.string().optional(), warning: z.string().optional(),
    assignment: z.object({ name: z.string(), dueAt: z.string().nullable(), lockAt: z.string().nullable(), extensions: z.array(z.string()), attempt: z.number().int().nullable(), allowedAttempts: z.number().int().nullable(), submittedAt: z.string().nullable(), files: z.array(z.string()) }).optional() }) },
  /** Prepares a submission plan from a file already stored in the course's assignment directory; nothing is sent until confirmed. */
  "submit.prepareVaultFile": { request: z.object({ courseId: Id, resourceId: Id, fileId: Id }), response: z.object({ planId: Id.optional(), fileName: z.string().optional(), bytes: z.number().int().nonnegative().optional(), problem: z.string().optional(), warning: z.string().optional(),
    assignment: z.object({ name: z.string(), dueAt: z.string().nullable(), lockAt: z.string().nullable(), extensions: z.array(z.string()), attempt: z.number().int().nullable(), allowedAttempts: z.number().int().nullable(), submittedAt: z.string().nullable(), files: z.array(z.string()) }).optional() }) },
  /** The student confirmed: submit the chosen file now. */
  "submit.confirm": { request: z.object({ planId: Id }), response: z.object({ attempt: z.number().int().nullable(), submittedAt: z.string().nullable(), files: z.array(z.string()) }) },
  /** The student confirmed a rule: submit the chosen file this many minutes before the deadline if still not submitted. */
  "submit.schedule": { request: z.object({ planId: Id, minutesBefore: z.number().int().min(1).max(10080) }), response: z.object({ ruleId: Id, at: z.string() }) },
  "submit.rules": { request: z.object({}), response: z.object({ rules: z.array(z.object({ id: Id, courseId: Id, resourceId: Id, title: z.string(), fileName: z.string(), at: z.string(), state: z.enum(["waiting", "submitting", "done", "already", "failed", "cancelled"]), message: z.string().optional(), finishedAt: z.string().optional() })) }) },
  "submit.cancelRule": { request: z.object({ ruleId: Id }), response: z.object({}) },
  "session.create": {
    request: z.discriminatedUnion("mode", [
      z.object({ mode: z.literal("course"), courseId: Id, engine: z.enum(["structured", "native", "chat"]).optional(), title: z.string().min(1).max(200).optional() }),
      // No courseId field at all: the browsing course cannot be passed in.
      z.strictObject({ mode: z.literal("independent"), engine: z.enum(["structured", "native", "chat"]).optional(), title: z.string().min(1).max(200).optional() }),
    ]).refine(value => value.engine === "chat" || !!value.title, { message: "title is required outside Claude chat" }),
    response: z.object({ session: Session }),
  },
  "session.list": {
    request: z.object({ courseId: Id.optional(), includeArchived: z.boolean() }),
    response: z.object({ sessions: z.array(Session) }),
  },
  "session.rename": {
    request: z.object({ appSessionId: Id, title: z.string().min(1).max(200) }),
    response: z.object({ session: Session }),
  },
  /** What this session's chat showed before, oldest first, including runs cut off by a quit. */
  "session.transcript": {
    request: z.object({ appSessionId: Id }),
    response: z.object({ turns: z.array(ChatTurn) }),
  },
  "session.archive": {
    request: z.object({ appSessionId: Id, archived: z.boolean() }),
    response: z.object({ session: Session }),
  },
  "captures.start": {
    request: z.object({ appSessionId: Id }),
    response: z.object({ capture: z.object({ attachment: PreparedAttachment, preview: z.instanceof(Uint8Array) }).optional() }),
  },
  "attachments.chooseLocal": {
    request: z.object({ appSessionId: Id }),
    response: z.object({ attachment: PreparedAttachment.optional() }),
  },
  "attachments.prepareAsset": {
    request: z.object({ appSessionId: Id, courseId: Id, assetId: Id }),
    response: z.object({ attachment: PreparedAttachment }),
  },
  "attachments.confirm": {
    request: z.object({ appSessionId: Id, attachmentId: Id }),
    response: z.object({ attachment: PreparedAttachment }),
  },
  "attachments.remove": {
    request: z.object({ appSessionId: Id, attachmentId: Id }),
    response: z.object({ removed: z.boolean() }),
  },
  "run.start": {
    request: z.object({
      requestId: Id,
      draft: ComposerDraft,
      /**
       * PNG of the page in `draft.viewing`, drawn by the viewer, so the AI can
       * look at slides that are mostly pictures. Used for course sessions
       * only; not kept in the transcript.
       */
      viewingImage: z.instanceof(Uint8Array).refine((b) => b.byteLength <= 8_000_000, "page image too large").optional(),
    }),
    response: z.object({ run: Run }),
  },
  /** Opens the system folder picker in the host; the renderer never names a path. */
  "files.chooseFolder": {
    request: z.object({ appSessionId: Id }),
    response: z.object({ session: Session }),
  },
  "files.removeFolder": {
    request: z.object({ appSessionId: Id, folder: z.string().min(1) }),
    response: z.object({ session: Session }),
  },
  "files.changes": {
    request: z.object({ runId: Id }),
    response: z.object({ changes: RunChanges.optional() }),
  },
  /** Every recorded change in a session, newest first, including runs cut off by a quit. */
  "files.sessionChanges": {
    request: z.object({ appSessionId: Id }),
    response: z.object({ records: z.array(RunChanges) }),
  },
  "files.restore": {
    request: z.object({ runId: Id }),
    response: z.object({ restored: z.array(z.string()), skipped: z.array(z.string()) }),
  },
  /** Moves one file to the macOS Trash after the host asks the user, showing its path. */
  "files.trash": {
    request: z.object({ appSessionId: Id, runId: Id, key: z.string().min(1) }),
    response: z.object({ trashed: z.boolean() }),
  },
  "run.cancel": {
    request: z.object({ runId: Id }),
    response: z.object({ run: Run }),
  },
  /**
   * REQ-007 (WBS-023). The host checks microphone permission and free space,
   * then the renderer captures 16 kHz mono PCM and sends it in chunks.
   */
  "recording.start": {
    request: z.object({ courseId: Id, title: z.string().trim().min(1).max(200).optional(), weekId: Id.optional(), lectureSourceId: LectureSourceId.optional() })
      .refine((r) => r.lectureSourceId === undefined || r.weekId !== undefined, "a lecture is chosen within a week"),
    response: z.object({ recording: Recording }),
  },
  /** WBS-065: files a recording (also an older one without a week) under a week and, optionally, one of its lectures. */
  "recording.assign": {
    request: z.object({ recordingId: Id, weekId: Id, lectureSourceId: LectureSourceId.optional() }),
    response: z.object({ recording: Recording }),
  },
  /** One chunk of 16-bit little-endian PCM, appended and flushed before the answer. `seq` starts at 0. */
  "recording.chunk": {
    request: z.object({
      recordingId: Id,
      seq: z.number().int().nonnegative(),
      pcm: z.instanceof(Uint8Array).refine((b) => b.byteLength > 0 && b.byteLength <= 2_000_000 && b.byteLength % 2 === 0, "pcm chunk"),
    }),
    /** WBS-101: `transcribedMs` = how much of it, from the start, is already transcribed while recording. */
    response: z.object({ savedMs: z.number().int().nonnegative(), transcribedMs: z.number().int().nonnegative().optional() }),
  },
  /** Ends the recording and confirms the original; `reason` says why it stopped when the user did not. */
  "recording.stop": {
    request: z.object({ recordingId: Id, reason: z.enum(["user", "device_lost", "app_closing", "page_closed"]).optional() }),
    response: z.object({ recording: Recording, asset: MediaAsset.optional() }),
  },
  /** The window did (or could not do) what `recording.command` asked. */
  "recording.answered": { request: z.object({ id: Id, error: z.string().max(500).optional() }), response: z.object({}) },
  "recording.list": {
    request: z.object({ courseId: Id }),
    response: z.object({ recordings: z.array(Recording), assets: z.array(MediaAsset) }),
  },
  /** The stored original, re-hashed before it is handed out, for playback. */
  "media.asset": {
    request: z.object({ assetId: Id }),
    response: z.object({ mediaType: z.string().min(1), bytes: z.instanceof(Uint8Array) }),
  },
  "media.list": {
    request: z.object({ courseId: Id }),
    response: z.object({ assets: z.array(MediaAsset), recordings: z.array(Recording), jobs: z.array(TranscriptionJob), transcripts: z.array(Transcript), transcriptionPaused: z.boolean().optional(), importedDocs: z.record(Id, z.array(ImportedDocKind)).optional(),
      /** WBS-087: originals deleted to free space (their transcripts stay). */
      removed: z.array(Id).optional(),
      /** WBS-073: for each queued transcription, how many run before it and what is running now. */
      waiting: z.record(Id, z.object({ ahead: z.number().int().nonnegative(), runningTitle: z.string().max(300).optional(), runningProgress: z.number().min(0).max(1).optional() })).optional(), downloads: z.array(z.object({ id: Id, courseId: Id, sourceId: z.string().regex(/^[\w-]{1,64}$/).optional(), title: z.string(), status: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]), receivedBytes: z.number().optional(), totalBytes: z.number().optional(), errorCode: z.string().optional() })) }),
  },
  /** Online lectures the account may download; `week` is the LMS module (주차) title, shown as given. */
  /** WBS-087: recordings and downloaded videos kept on this Mac, per course of the signed-in account. */
  "media.storage": { request: z.object({}), response: z.object({ courses: z.array(z.object({ courseId: Id, title: z.string(), items: z.array(z.object({ assetId: Id, title: z.string(), kind: z.enum(["recording", "video"]), bytes: z.number().int().nonnegative(), createdAt: z.string(), transcribed: z.boolean(), removedAt: z.string().optional() })) })) }) },
  /** WBS-087: deletes chosen originals that have a finished transcript; transcripts and notes stay. */
  "media.removeOriginals": { request: z.object({ courseId: Id, assetIds: z.array(Id).min(1).max(500) }), response: z.object({ removed: z.number().int().nonnegative(), freedBytes: z.number().int().nonnegative(), skipped: z.array(z.object({ assetId: Id, reason: z.string() })) }) },
  "media.videos": { request: z.object({ courseId: Id }), response: z.object({ videos: z.array(z.object({ sourceId: z.string().regex(/^[\w-]{1,64}$/), title: z.string().min(1).max(200), week: z.string().min(1).max(200).optional() })) }) },
  "media.download": { request: z.object({ courseId: Id, sourceId: z.string().regex(/^[\w-]{1,64}$/) }), response: z.object({ downloadId: Id }) },
  "media.cancelDownload": { request: z.object({ courseId: Id, downloadId: Id }), response: z.object({}) },
  "media.original": { request: z.object({ courseId: Id, assetId: Id }), response: z.object({ bytes: z.instanceof(Uint8Array), mediaType: z.string() }) },
  "media.open": { request: z.object({ courseId: Id, assetId: Id }), response: z.object({}) },
  "media.retry": { request: z.object({ courseId: Id, jobId: Id }), response: z.object({}) },
  /**
   * WBS-077: the user picks audio files (any common format). The host checks
   * each (readable, size, duration) and keeps the paths; the screen gets names only.
   */
  "media.chooseAudio": {
    /** `drive_inbox`: the recordings that came through Drive's 받은 녹음 folder instead of a file picker; `courseId` marks those its time suggests for that course. */
    request: z.object({ source: z.enum(["files", "drive_inbox"]).optional(), courseId: Id.optional() }),
    response: z.object({
      planId: Id.optional(),
      files: z.array(z.object({ id: Id, name: z.string().max(200), bytes: z.number().int().nonnegative(), durationMs: z.number().int().positive().optional(), startedAt: UtcTimestamp, problem: z.string().max(200).optional(), suggested: z.boolean().optional() })),
    }),
  },
  /** Copies the chosen files as recordings of the course, each under the week (and lecture) the user set; then transcribed. */
  "media.importAudio": {
    request: z.object({ planId: Id, courseId: Id, files: z.array(z.object({ id: Id, title: z.string().trim().min(1).max(200), weekId: Id.optional(), lectureSourceId: LectureSourceId.optional() })).min(1).max(200) }),
    response: z.object({ imported: z.number().int().nonnegative(), failed: z.array(z.object({ id: Id, message: z.string() })) }),
  },
  /** A copied note (정리본·교정 기록·전사 md·srt) of an imported original, as text. */
  /**
   * WBS-069: saves the user's corrections of a transcript version as a new
   * "corrected" version (same times, new text). The version edited stays as it was.
   */
  "media.saveCorrection": {
    request: z.object({ courseId: Id, assetId: Id, basedOnTranscriptId: Id, texts: z.array(z.string().max(MAX_SEGMENT_TEXT)).min(1).max(MAX_CORRECTION_SEGMENTS) }),
    response: z.object({ transcriptId: Id }),
  },
  /**
   * WBS-069: on request, the official Claude Code (subscription login, read-only
   * isolated run) turns a transcript version into a readable note, kept as the
   * "readable_app" document of that original. One at a time.
   */
  "media.makeReadable": { request: z.object({ courseId: Id, assetId: Id, transcriptId: Id }), response: z.object({ doc: z.literal("readable_app") }) },
  /** WBS-070: on request, Claude Code proposes assignment/exam announcements from a transcript version; nothing is saved. */
  "media.findMentions": { request: z.object({ courseId: Id, assetId: Id, transcriptId: Id }), response: z.object({ candidates: z.array(MentionCandidate) }) },
  /** WBS-070: the candidates the user confirmed go to the 과제 tab as "강의에서 언급됨". */
  "media.addMentions": { request: z.object({ courseId: Id, assetId: Id, candidates: z.array(MentionCandidate).min(1).max(50) }), response: z.object({ mentions: z.array(LectureMention) }) },
  "media.mentions": { request: z.object({ courseId: Id }), response: z.object({ mentions: z.array(LectureMention) }) },
  "media.removeMention": { request: z.object({ courseId: Id, mentionId: Id }), response: z.object({}) },
  /** WBS-071: a saved translation of a transcript version, if one was made (texts in segment order). */
  "media.translation": { request: z.object({ courseId: Id, assetId: Id, transcriptId: Id, language: PreferredLanguage }), response: z.object({ texts: z.array(z.string()).optional() }) },
  /** WBS-071: on request, Claude Code translates a version sentence by sentence; saved for next time. */
  "media.translate": { request: z.object({ courseId: Id, assetId: Id, transcriptId: Id, language: PreferredLanguage }), response: z.object({ texts: z.array(z.string()), untranslated: z.number().int().nonnegative() }) },
  /** WBS-073: everything running or waiting on this Mac (transcriptions in run order, downloads, Claude Code, import). */
  "media.queue": {
    request: z.object({}),
    response: z.object({
      transcriptionPaused: z.boolean(),
      items: z.array(z.object({
        kind: z.enum(["transcription", "download", "claude", "import"]),
        id: z.string().min(1).max(100),
        courseId: Id.optional(),
        courseTitle: z.string().max(200).optional(),
        title: z.string().max(400),
        status: z.enum(["running", "queued"]),
        progress: z.number().min(0).max(1).optional(),
        /** Queued transcriptions: how many run before it. */
        ahead: z.number().int().nonnegative().optional(),
      })),
    }),
  },
  "media.importedDoc": { request: z.object({ courseId: Id, assetId: Id, doc: ImportedDocKind }), response: z.object({ text: z.string() }) },
  /** Pauses all transcription on this Mac (the running job goes back to waiting and starts over on resume). */
  "media.pauseTranscription": { request: z.object({}), response: z.object({ paused: z.boolean() }) },
  "media.resumeTranscription": { request: z.object({}), response: z.object({ paused: z.boolean() }) },
  /** Stops one job; its original stays and "retry" can start it again. */
  "media.cancelTranscription": { request: z.object({ courseId: Id, jobId: Id }), response: z.object({}) },
} as const;
export type IpcChannel = keyof typeof IpcChannels;
export type IpcRequest<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]["request"]>;
export type IpcResponse<C extends IpcChannel> = z.infer<(typeof IpcChannels)[C]["response"]>;

/** Host → renderer push messages. */
export const HostPush = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("run.event"), event: RunEvent }),
  z.object({ kind: z.literal("chat.title"), appSessionId: Id, title: z.string().min(1).max(200) }),
  z.object({ kind: z.literal("collection.progress"), syncRun: SyncRun }),
  /** The host stopped a recording on its own (sleep, low disk): the renderer stops capturing. */
  z.object({ kind: z.literal("recording.stopped"), recording: Recording, asset: MediaAsset.optional() }),
  /** The student's Claude Code or the menu bar starts or stops the recording; the window holds the microphone. Repeated with the same id until answered. */
  z.object({ kind: z.literal("recording.command"), id: Id, action: z.enum(["start", "stop"]), courseId: Id.optional(), weekId: Id.optional() }),
  /** WBS-057: the LMS watch window closed; the status was read again. */
  z.object({ kind: z.literal("learning.watchClosed"), courseId: Id, moduleItemId: z.string() }),
  /** WBS-058: a confirmed automatic submission ran (or found the work already submitted, or failed). */
  z.object({ kind: z.literal("submit.auto"), courseId: Id, title: z.string(), ok: z.boolean(), message: z.string().optional() }),
  /** The student clicked a macOS alert about this course (or about the dashboard when no course). */
  /** Google Drive sync status changed (connecting, progress, finished, failed). */
  z.object({ kind: z.literal("tasks.changed") }),
  z.object({ kind: z.literal("drive.status"), status: DriveSyncStatus }),
  /** Files, notes or memos of this course changed outside the window. */
  z.object({ kind: z.literal("course.changed"), courseId: Id }),
  /** The student's Claude Code prepared a file: the assignment's submit screen opens with it, and the student decides there. */
  z.object({ kind: z.literal("submit.open"), courseId: Id, resourceId: Id, fileId: Id }),
  z.object({ kind: z.literal("app.openCourse"), courseId: Id.optional(), section: z.enum(["tasks", "notice", "book", "media"]).optional() }),
]);
export type HostPush = z.infer<typeof HostPush>;

export const IpcEnvelope = z.object({
  schemaVersion: SchemaVersion,
  channel: z.enum(Object.keys(IpcChannels) as [IpcChannel, ...IpcChannel[]]),
  payload: z.unknown(),
});

export type IpcResult<T> = { ok: true; data: T } | { ok: false; error: AppError };
export const ipcResult = <T extends z.ZodType>(data: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), data }),
    z.object({ ok: z.literal(false), error: AppError }),
  ]);
