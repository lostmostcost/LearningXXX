import type { CredentialService } from "./credential-service.ts";
import type { LearningStatusService } from "./learning-status.ts";
import type { LibraryService } from "./library-service.ts";
import type { RecordingService } from "./recording-service.ts";
import type { SttRuntimeService } from "./stt-runtime.ts";
import type { MediaService } from "./media-service.ts";
import type { AudioImporter } from "./audio-import.ts";
import type { Handlers } from "./router.ts";

export function createHandlers(library: LibraryService, credentials?: CredentialService, recordings?: RecordingService, media?: MediaService, stt?: SttRuntimeService, learning?: LearningStatusService, importer?: AudioImporter): Handlers {
  const signIn = () => { if (!credentials) throw new Error("Credential service unavailable"); return credentials; };
  const recorder = () => { if (!recordings) throw new Error("Recording service unavailable"); return recordings; };
  const libraryMedia = () => { if (!media) throw new Error("Media service unavailable"); return media; };
  const runtime = () => { if (!stt) throw new Error("STT runtime unavailable"); return stt; };
  const importing = () => { if (!importer) throw new Error("Importer unavailable"); return importer; };
  /** WBS-065: a recording is filed only under a week of its own course's collected manifest. */
  const checkWeek = async (courseId: string, weekId: string | undefined) => {
    if (weekId === undefined || (await library.manifest(courseId))?.weeks.some((w) => w.id === weekId)) return;
    throw Object.assign(new Error("unknown week"), { appError: { code: "INVALID_REQUEST", message: "이 과목에 없는 주차입니다. 자료를 다시 수집한 뒤 주차를 골라 주세요.", retryable: false } });
  };
  return {
    "stt.status": ({ refresh }) => runtime().status(refresh),
    "stt.prepare": () => runtime().prepare(),
    "stt.cancel": () => runtime().cancel(),
    "collection.run": (request) => library.run(request),
    "collection.status": () => library.status(),
    "credentials.status": async () => signIn().status(),
    "credentials.saveSchool": (request) => signIn().saveSchool(request),
    "credentials.saveCanvasToken": (request) => signIn().saveCanvasToken(request),
    "credentials.clear": async (request) => signIn().clear(request),
    "library.courses": async () => ({ courses: await library.courses() }),
    "learning.status": async ({ courseId, refresh }) => {
      const status = await learning?.status(courseId, refresh ?? false);
      return status ? { status } : {};
    },
    "learning.openQuiz": async ({ courseId, moduleItemId, quizId }) => {
      if (!learning) throw Object.assign(new Error("unavailable"), { appError: { code: "NOT_FOUND", message: "LMS 퀴즈 창을 열 수 없습니다.", retryable: false } });
      await learning.openQuiz(courseId, { moduleItemId, quizId });
      return {};
    },
    "learning.watch": async ({ courseId, moduleItemId }) => {
      if (!learning) throw Object.assign(new Error("unavailable"), { appError: { code: "NOT_FOUND", message: "LMS 시청 창을 열 수 없습니다.", retryable: false } });
      await learning.watch(courseId, moduleItemId);
      return {};
    },
    "learning.recordView": async ({ courseId, moduleItemId }) => {
      if (!learning) throw Object.assign(new Error("unavailable"), { appError: { code: "NOT_FOUND", message: "열람 기록을 쓸 수 없습니다.", retryable: false } });
      const status = await learning.recordView(courseId, moduleItemId);
      return status ? { status } : {};
    },
    "library.manifest": async ({ courseId }) => {
      const manifest = await library.manifest(courseId);
      return manifest ? { manifest } : {};
    },
    "library.asset": (request) => library.asset(request),
    "recording.start": async (request) => { await media?.authorize(request.courseId); await checkWeek(request.courseId, request.weekId); return { recording: await recorder().start(request) }; },
    "recording.assign": async (request) => {
      const courseId = recorder().courseOf(request.recordingId);
      await media?.authorize(courseId); await checkWeek(courseId, request.weekId);
      return { recording: recorder().assign(request) };
    },
    "recording.chunk": async (request) => {
      try { await media?.authorize(recorder().courseOf(request.recordingId)); }
      catch (error) { await recorder().stopActive("access_lost", "RECORDING_INTERRUPTED"); throw error; }
      return recorder().chunk(request);
    },
    "recording.stop": async (request) => { const result = await recorder().stop(request); await media?.authorize(result.recording.courseId); return result; },
    "recording.list": async (request) => { await media?.authorize(request.courseId); return recorder().list(request); },
    "media.asset": async (request) => {
      if (!media) return recorder().asset(request);
      const asset = recorder().originals().find((a) => a.id === request.assetId);
      if (!asset) throw new Error("원본을 찾지 못했습니다.");
      await media.recover(); return media.asset(asset.courseId, asset.id);
    },
    "media.list": async ({ courseId }) => { await libraryMedia().recover(); return libraryMedia().list(courseId); },
    "media.videos": ({ courseId }) => libraryMedia().videos(courseId),
    "media.download": ({ courseId, sourceId }) => libraryMedia().download(courseId, sourceId),
    "media.storage": () => libraryMedia().storage(),
    "media.removeOriginals": ({ courseId, assetIds }) => libraryMedia().removeOriginals(courseId, assetIds),
    "media.cancelDownload": ({ courseId, downloadId }) => libraryMedia().cancelDownload(courseId, downloadId),
    "media.original": ({ courseId, assetId }) => libraryMedia().asset(courseId, assetId),
    "media.open": ({ courseId, assetId }) => libraryMedia().open(courseId, assetId),
    // WBS-077: audio files the student picks, copied as recordings and transcribed.
    "media.chooseAudio": (request) => importing().choose(request),
    "media.importAudio": async (request) => { await libraryMedia().authorize(request.courseId); return importing().run(request); },
    "media.importedDoc": ({ courseId, assetId, doc }) => libraryMedia().importedDoc(courseId, assetId, doc),
    "media.saveCorrection": ({ courseId, assetId, basedOnTranscriptId, texts }) => libraryMedia().saveCorrection(courseId, assetId, basedOnTranscriptId, texts),
    "media.translation": ({ courseId, assetId, transcriptId, language }) => libraryMedia().translation(courseId, assetId, transcriptId, language),
    // WBS-073: the media queue plus a running import of earlier recordings.
    "media.queue": async () => {
      const queue = await libraryMedia().queue();
      const imp = importer?.status();
      return imp?.running ? { ...queue, items: [...queue.items, { kind: "import" as const, id: "import", title: `녹음 파일 가져오기 ${imp.done}/${imp.total}`, status: "running" as const, ...(imp.total ? { progress: imp.done / imp.total } : {}) }] } : queue;
    },
    "media.mentions": ({ courseId }) => libraryMedia().mentions(courseId),
    "media.removeMention": ({ courseId, mentionId }) => libraryMedia().removeMention(courseId, mentionId),
    "media.retry": ({ courseId, jobId }) => libraryMedia().retry(courseId, jobId),
    "media.pauseTranscription": () => libraryMedia().pauseTranscription(),
    "media.resumeTranscription": () => libraryMedia().resumeTranscription(),
    "media.cancelTranscription": ({ courseId, jobId }) => libraryMedia().cancelTranscription(courseId, jobId),
  };
}
