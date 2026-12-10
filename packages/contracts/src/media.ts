import { z } from "zod";
import { Id, SchemaVersion, Sha256, StorageKey, UtcTimestamp } from "./common.ts";
import { ErrorCode } from "./errors.ts";

/**
 * SPEC-004 / ADR-003 (WBS-022): lecture recordings, online lecture videos and
 * their automatic transcripts. Originals are never deleted or overwritten
 * without the user asking; every derived file names what it came from.
 */

/** A lecture recorded on this Mac. Chunks are kept so a forced quit leaves a recoverable part. */
export const RecordingStatus = z.enum(["recording", "finalized", "recovered_partial", "failed"]);
/** An LMS online lecture's own id (as in `media.videos`), kept opaque. */
export const LectureSourceId = z.string().regex(/^[\w-]{1,64}$/);
/**
 * WBS-102: user = the stop button; device_lost = the microphone went away;
 * app_closing = the app quit; sleep = the Mac went to sleep; disk_full;
 * access_lost = the course or account was no longer allowed; page_closed =
 * the app window was closed or reloaded; crashed = found unfinished at start.
 */
export const RecordingStopReason = z.enum(["user", "device_lost", "app_closing", "sleep", "disk_full", "access_lost", "page_closed", "crashed"]);
export type RecordingStopReason = z.infer<typeof RecordingStopReason>;

export const Recording = z
  .object({
    schemaVersion: SchemaVersion,
    id: Id,
    courseId: Id,
    /**
     * WBS-065: the manifest week the user filed it under. Absent only for
     * recordings made before weeks were chosen; the user confirms one later.
     */
    weekId: Id.optional(),
    /** WBS-065: the week's online lecture it belongs to, if the user picked one. */
    lectureSourceId: LectureSourceId.optional(),
    /** WBS-066: imported from the user's own folder; "과목/NN주차/녹음/이름", shown and used to skip a second import. */
    importedFrom: z.string().min(1).max(400).optional(),
    title: z.string().min(1).max(200),
    startedAt: UtcTimestamp,
    /** Known once stopped (or recovered); absent while recording. */
    durationMs: z.number().int().nonnegative().optional(),
    /** Device name as macOS reports it, for "which microphone was this". */
    sourceDevice: z.string().max(200).optional(),
    status: RecordingStatus,
    /** The confirmed original; set exactly when the recording is finalized or recovered. */
    originalAssetId: Id.optional(),
    errorCode: ErrorCode.optional(),
    /**
     * WBS-102: why recording ended, so an unexpected stop can be explained
     * later. Absent on recordings made before it was kept.
     */
    stopReason: RecordingStopReason.optional(),
  })
  .superRefine((r, ctx) => {
    if (r.lectureSourceId !== undefined && r.weekId === undefined) ctx.addIssue({ code: "custom", message: "a lecture is chosen within a week" });
    const done = r.status === "finalized" || r.status === "recovered_partial";
    if (done !== (r.originalAssetId !== undefined)) {
      ctx.addIssue({ code: "custom", message: "originalAssetId is required exactly for finalized or recovered recordings" });
    }
    if (done && r.durationMs === undefined) ctx.addIssue({ code: "custom", message: `${r.status} recording requires durationMs` });
    if ((r.status === "failed") !== (r.errorCode !== undefined)) {
      ctx.addIssue({ code: "custom", message: "errorCode is required exactly for failed recordings" });
    }
  });
export type Recording = z.infer<typeof Recording>;

/** Where a media file came from. Extracted audio always points at its original. */
export const MediaSource = z.discriminatedUnion("type", [
  z.object({ type: z.literal("recording"), recordingId: Id }),
  /** An online lecture the user's LMS account may view; `sourceId` is the LMS's own id, kept opaque. */
  z.object({ type: z.literal("lms_video"), resourceId: Id, sourceId: z.string().min(1) }),
  z.object({ type: z.literal("extracted_audio"), fromAssetId: Id }),
]);
export type MediaSource = z.infer<typeof MediaSource>;

export const MediaAsset = z
  .object({
    schemaVersion: SchemaVersion,
    id: Id,
    courseId: Id,
    /** `original` is what the user recorded or downloaded; `derived` may be cleaned up and remade. */
    role: z.enum(["original", "derived"]),
    source: MediaSource,
    title: z.string().min(1).max(200),
    mediaType: z.string().regex(/^(audio|video)\/[0-9a-z.+-]+$/),
    bytes: z.number().int().positive(),
    sha256: Sha256,
    storageKey: StorageKey,
    durationMs: z.number().int().positive().optional(),
    createdAt: UtcTimestamp,
  })
  .superRefine((a, ctx) => {
    if ((a.source.type === "extracted_audio") !== (a.role === "derived")) {
      ctx.addIssue({ code: "custom", message: "only extracted audio is derived; recordings and downloads are originals" });
    }
  });
export type MediaAsset = z.infer<typeof MediaAsset>;

/** Which engine run produced a transcript; part of the idempotency key. */
export const TranscriptEngine = z.object({
  /** e.g. "qwen3-asr" (ADR-003). */
  name: z.string().min(1),
  /** Model and runtime version, e.g. "Qwen3-ASR-1.7B/mlx-qwen3-asr-0.4.4". */
  version: z.string().min(1),
});
export type TranscriptEngine = z.infer<typeof TranscriptEngine>;

export const TranscriptSegment = z
  .object({
    startMs: z.number().int().nonnegative(),
    endMs: z.number().int().nonnegative(),
    text: z.string(),
    confidence: z.number().min(0).max(1).optional(),
  })
  .refine((s) => s.startMs <= s.endMs, { message: "segment start must not exceed end" });
export type TranscriptSegment = z.infer<typeof TranscriptSegment>;

/**
 * One version of a transcript. `engine` output is kept as produced (after the
 * rule clean-up that is part of the engine step); `corrected` is the
 * on-request Claude version and always names the version it corrected.
 */
export const Transcript = z
  .object({
    schemaVersion: SchemaVersion,
    id: Id,
    sourceAssetId: Id,
    kind: z.enum(["engine", "corrected"]),
    engine: TranscriptEngine,
    parametersHash: Sha256,
    basedOnTranscriptId: Id.optional(),
    language: z.string().min(2).max(16),
    createdAt: UtcTimestamp,
    segments: z.array(TranscriptSegment),
  })
  .superRefine((t, ctx) => {
    if ((t.kind === "corrected") !== (t.basedOnTranscriptId !== undefined)) {
      ctx.addIssue({ code: "custom", message: "basedOnTranscriptId is required exactly for corrected transcripts" });
    }
    for (let i = 1; i < t.segments.length; i += 1) {
      if (t.segments[i]!.startMs < t.segments[i - 1]!.startMs) {
        ctx.addIssue({ code: "custom", message: "segments must be in time order" });
        break;
      }
    }
  });
export type Transcript = z.infer<typeof Transcript>;

export const TranscriptionJobStatus = z.enum(["queued", "running", "succeeded", "failed", "cancelled"]);
export const TERMINAL_JOB_STATUSES = ["succeeded", "failed", "cancelled"] as const;

/**
 * SPEC-004 전사 파이프라인. One job per idempotency key: the same source,
 * engine and parameters never produce two transcripts. A running job holds a
 * lease; a worker that dies lets it expire and the job is picked up again.
 */
export const TranscriptionJob = z
  .object({
    schemaVersion: SchemaVersion,
    id: Id,
    sourceAssetId: Id,
    engine: TranscriptEngine,
    parametersHash: Sha256,
    idempotencyKey: Sha256,
    status: TranscriptionJobStatus,
    /** 0..1 only when the worker really knows; absent means "in progress, amount unknown". */
    progress: z.number().min(0).max(1).optional(),
    attempt: z.number().int().nonnegative(),
    leaseExpiresAt: UtcTimestamp.optional(),
    errorCode: ErrorCode.optional(),
    /** WBS-101: what the engine said when it last failed, shortened and without file paths. */
    errorDetail: z.string().max(300).optional(),
    outputTranscriptId: Id.optional(),
    createdAt: UtcTimestamp,
    updatedAt: UtcTimestamp,
  })
  .superRefine((j, ctx) => {
    if ((j.status === "succeeded") !== (j.outputTranscriptId !== undefined)) {
      ctx.addIssue({ code: "custom", message: "outputTranscriptId is required exactly for succeeded jobs" });
    }
    if ((j.status === "failed") !== (j.errorCode !== undefined)) {
      ctx.addIssue({ code: "custom", message: "errorCode is required exactly for failed jobs" });
    }
    if ((j.status === "running") !== (j.leaseExpiresAt !== undefined)) {
      ctx.addIssue({ code: "custom", message: "leaseExpiresAt is required exactly for running jobs" });
    }
    if (j.status === "running" && j.attempt < 1) ctx.addIssue({ code: "custom", message: "a running job has started at least once" });
  });
export type TranscriptionJob = z.infer<typeof TranscriptionJob>;

/**
 * Canonical text of engine parameters, keys sorted so their order never
 * changes the hash. Hash it with sha256 to get `parametersHash` (the host
 * hashes; this package stays free of Node APIs for the renderer).
 */
export function canonicalParameters(parameters: Record<string, string | number | boolean | readonly string[]>): string {
  return JSON.stringify(Object.fromEntries(Object.entries(parameters).toSorted(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))));
}

/** SPEC-004 idempotency: source content + engine + parameters. sha256 of this is `idempotencyKey`. */
export function transcriptionKeyInput(sourceSha256: string, engine: TranscriptEngine, parametersHash: string): string {
  return [Sha256.parse(sourceSha256), engine.name, engine.version, Sha256.parse(parametersHash)].join("\n");
}

/** WBS-066: documents copied with an imported recording, shown read-only. */
export const ImportedDocKind = z.enum(["readable", "corrections", "transcript_md", "live", "srt", "readable_app"]);
export type ImportedDocKind = z.infer<typeof ImportedDocKind>;

/** Engine name of transcripts that came with an import; such originals are not transcribed again. */
export const IMPORTED_ENGINE = "imported";
/** WBS-069: engine name of a version the user corrected by hand (kind "corrected", based on the version they edited). */
export const MANUAL_ENGINE = "manual";
/** WBS-069: most segments / characters per segment a hand-corrected version may have. */
export const MAX_CORRECTION_SEGMENTS = 20_000;
export const MAX_SEGMENT_TEXT = 5_000;

/**
 * WBS-077: audio files a student can import (what macOS decodes for
 * transcription), and the media type each is stored with.
 */
export const AUDIO_IMPORT_TYPES = ["mp3", "m4a", "aac", "wav", "aif", "aiff", "flac", "caf", "mp4", "3gp", "amr", "ogg", "oga", "opus"] as const;
export type AudioImportType = (typeof AUDIO_IMPORT_TYPES)[number];
export const AUDIO_MEDIA_TYPES: Record<AudioImportType, string> = {
  mp3: "audio/mpeg", m4a: "audio/mp4", aac: "audio/aac", wav: "audio/wav", aif: "audio/aiff", aiff: "audio/aiff", flac: "audio/flac", caf: "audio/x-caf",
  mp4: "audio/mp4", "3gp": "audio/3gpp", amr: "audio/amr", ogg: "audio/ogg", oga: "audio/ogg", opus: "audio/ogg",
};

/**
 * WBS-070: an assignment/exam announcement heard in a lecture, which the user
 * confirmed from the candidates Claude Code proposed. `startMs` and `quote`
 * are the evidence: the transcript at that time, taken from the transcript
 * itself (not from the model's answer).
 */
export const MentionKind = z.enum(["assignment", "exam", "other"]);
export const MentionCandidate = z.object({
  kind: MentionKind,
  title: z.string().trim().min(1).max(200),
  detail: z.string().max(2000),
  /** The due date as said in the lecture, kept as text (it is often relative: "다음 주 화요일"). */
  due: z.string().max(200).optional(),
  transcriptId: Id,
  startMs: z.number().int().nonnegative(),
  quote: z.string().max(1000),
});
export type MentionCandidate = z.infer<typeof MentionCandidate>;
export const LectureMention = MentionCandidate.extend({
  id: Id,
  courseId: Id,
  assetId: Id,
  confirmedAt: UtcTimestamp,
});
export type LectureMention = z.infer<typeof LectureMention>;

/** WBS-071: languages the user can prefer; transcripts and PDFs are translated into it on request. */
export const PreferredLanguage = z.enum(["ko", "en", "ja", "zh", "es", "fr", "de", "vi"]);
export type PreferredLanguage = z.infer<typeof PreferredLanguage>;
export const LANGUAGE_NAMES: Record<PreferredLanguage, string> = { ko: "한국어", en: "English", ja: "日本語", zh: "中文", es: "Español", fr: "Français", de: "Deutsch", vi: "Tiếng Việt" };

/**
 * WBS-083: what the app does by itself. Transcription is on (as before); the
 * steps that use the student's Claude subscription are off until turned on.
 */
export const AutomationSettings = z.object({
  /** New recordings and downloaded lectures are transcribed right away (off: the queue waits). */
  transcribe: z.boolean().default(true),
  /** After transcription, Claude Code fixes misheard words into a new corrected version. */
  correct: z.boolean().default(false),
  /** After that, a readable 정리본 of the lecture. */
  readable: z.boolean().default(false),
  /** Assignments and exams mentioned in the lecture are added to 과제 automatically. */
  mentions: z.boolean().default(false),
  /** course.md is made again when a lecture is transcribed or material changes (at most every 30 minutes per course). */
  courseMd: z.boolean().default(false),
  /** A short review note for the week after a lecture is transcribed. */
  review: z.boolean().default(false),
  /** A short "follow this class" note for the week a few hours before class (needs class times). */
  preview: z.boolean().default(false),
  /** macOS alerts: work due in 24 h / 3 h, and new notices, assignments and materials after a collection. */
  alerts: z.boolean().default(true),
  /** While the app is open, collect again every 2 hours (only with a saved school sign-in, never opening a login window). */
  autoSync: z.boolean().default(true),
  /** With no window open, stay in the menu bar (no Dock icon) so alerts and collection go on. */
  menuBar: z.boolean().default(true),
  /** A Mac alert when a class in the timetable starts, suggesting a recording. */
  classAlerts: z.boolean().default(true),
});
export type AutomationSettings = z.infer<typeof AutomationSettings>;
export const DEFAULT_AUTOMATION: AutomationSettings = AutomationSettings.parse({});

/** WBS-072: a page left as the original in a translated PDF, and why (scanned: no text layer; unsupported: text inside forms or inline images; changed: the page no longer matches). */
export const PdfTranslationSkip = z.object({ page: z.number().int().positive(), reason: z.enum(["scanned", "unsupported", "changed"]) });
export type PdfTranslationSkip = z.infer<typeof PdfTranslationSkip>;

/** Engines write the language as a code ("ko") or a name ("Korean"); undefined when not one of ours. */
export function languageOf(value: string): PreferredLanguage | undefined {
  const v = value.trim().toLowerCase();
  const names: Record<string, PreferredLanguage> = { korean: "ko", english: "en", japanese: "ja", chinese: "zh", spanish: "es", french: "fr", german: "de", vietnamese: "vi" };
  const code = v.split(/[-_]/)[0]!;
  return PreferredLanguage.safeParse(code).success ? (code as PreferredLanguage) : names[v];
}
