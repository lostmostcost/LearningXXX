import type { IpcResponse, MediaAsset } from "@learningxxx/contracts";

type Videos = IpcResponse<"media.videos">["videos"];
type Media = IpcResponse<"media.list">;

export interface VideoRow {
  sourceId: string;
  title: string;
  week: string;
  state: "available" | "downloading" | "downloaded" | "failed";
  /** One line for people: download and transcription state, no made-up percentage. */
  status: string;
  asset?: MediaAsset;
  downloadId?: string;
}

const TRANSCRIPT = { queued: "전사 대기", running: "전사 중", succeeded: "전사 완료", failed: "전사 실패", cancelled: "전사 취소" } as const;

/** "전사 중 42%" for an original; shared by lectures and recordings (WBS-065). */
export function transcriptLabel(jobs: Media["jobs"], assetId: string): string {
  const job = jobs.find((j) => j.sourceAssetId === assetId);
  return job ? TRANSCRIPT[job.status] + (job.status === "running" && job.progress !== undefined ? ` ${Math.round(job.progress * 100)}%` : "") : "전사 대기";
}

/** Each LMS lecture with what this Mac has of it: the original, a running download, or a failure. */
export function videoRows(videos: Videos, media: Media | undefined): VideoRow[] {
  return videos.map((video) => {
    const base = { sourceId: video.sourceId, title: video.title, week: video.week ?? "주차 없음" };
    // WBS-095: an original deleted in 저장공간 does not count as downloaded; the lecture can be fetched again.
    const removed = new Set(media?.removed ?? []);
    const mine = media?.assets.filter((a) => a.source.type === "lms_video" && a.source.sourceId === video.sourceId) ?? [];
    const asset = mine.find((a) => !removed.has(a.id));
    if (asset) {
      return { ...base, state: "downloaded", status: `받음 · ${transcriptLabel(media!.jobs, asset.id)}`, asset };
    }
    const downloads = media?.downloads.filter((d) => d.sourceId === video.sourceId) ?? [];
    const active = downloads.find((d) => d.status === "queued" || d.status === "running");
    if (active) {
      const received = active.receivedBytes, total = active.totalBytes;
      const amount = received !== undefined && total ? ` ${Math.floor((received / total) * 100)}%` : "";
      return { ...base, state: "downloading", status: `받는 중${amount}`, downloadId: active.id };
    }
    if (mine.length) return { ...base, state: "available", status: "원본 지움 · 전사 보존 · 다시 받기" };
    const last = downloads.at(-1);
    if (last?.status === "failed") return { ...base, state: "failed", status: `받기 실패 · ${failureReason(last.errorCode)}` };
    return { ...base, state: "available", status: "아직 받지 않음" };
  });
}

/** WBS-116: why the last download failed, in words; unknown codes keep the old line. */
export function failureReason(code: string | undefined): string {
  switch (code) {
    case "UNSUPPORTED_FORMAT": return "학교가 받을 수 있는 MP4를 제공하지 않음";
    case "AUTH_REQUIRED": return "학교 로그인 확인 후 다시 받기";
    case "DISK_FULL": return "디스크 공간 부족";
    case "SOURCE_CHANGED": return "학교 영상 서버 응답이 바뀜";
    default: return "다시 받을 수 있음";
  }
}

/** The lectures that belong under one week of the materials menu; `undefined` collects those matching no week. */
export function rowsForWeek(rows: readonly VideoRow[], week: string | undefined, weekLabels: readonly string[]): VideoRow[] {
  return week === undefined ? rows.filter((r) => !weekLabels.includes(r.week)) : rows.filter((r) => r.week === week);
}
