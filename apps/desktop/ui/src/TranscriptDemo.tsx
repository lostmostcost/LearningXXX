import { useCallback, useState } from "react";
import { TranscriptPanel } from "./TranscriptPanel.tsx";
import { MEDIA_COURSE_ID, SAMPLE_MEDIA, SAMPLE_RECOVERED_MEDIA, SAMPLE_VIDEO, SAMPLE_RECORDINGS, SAMPLE_JOBS, SAMPLE_TRANSCRIPT, SAMPLE_CORRECTED } from "./transcript-fixtures.ts";
import type { DownloadViewInput } from "./transcript-model.ts";

/** A generated ten-second tone, never a real lecture. No audio/video is stored in Git. */
export function syntheticAudio(): Blob {
  const buffer = new ArrayBuffer(160044), view = new DataView(buffer);
  const word = (at: number, text: string) => { for (const [i, c] of [...text].entries()) view.setUint8(at + i, c.charCodeAt(0)); };
  word(0, "RIFF"); view.setUint32(4, buffer.byteLength - 8, true); word(8, "WAVE"); word(12, "fmt "); view.setUint32(16, 16, true);
  view.setUint16(20, 1, true); view.setUint16(22, 1, true); view.setUint32(24, 8000, true); view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true); view.setUint16(34, 16, true); word(36, "data"); view.setUint32(40, 160000, true);
  for (let i = 0; i < 80000; i++) view.setInt16(44 + i * 2, Math.sin(i / 8000 * Math.PI * 660) * 500, true);
  return new Blob([buffer], { type: "audio/wav" });
}

export function TranscriptDemo() {
  const [jobIndex, setJobIndex] = useState(1);
  const loadOriginal = useCallback(async (asset: { id: string }) => asset.id === SAMPLE_MEDIA.id ? syntheticAudio() : undefined, []);
  return <main className="media-demo">
    <header><h1>강의 원본 · 타임스탬프 전사</h1><p>합성 UI 예시 · 실제 녹음/전사가 아닙니다.</p></header>
    <div className="media-demo-options">
      <label>예시 전사 상태 <select aria-label="예시 전사 상태" value={jobIndex} onChange={(e) => setJobIndex(Number(e.target.value))}>{SAMPLE_JOBS.map((j, i) => <option key={j.id} value={i}>{j.status}</option>)}</select></label>
    </div>
    <TranscriptPanel courseId={MEDIA_COURSE_ID} assets={[SAMPLE_MEDIA, SAMPLE_RECOVERED_MEDIA, SAMPLE_VIDEO]} recordings={SAMPLE_RECORDINGS}
      jobs={[SAMPLE_JOBS[jobIndex]!]} transcripts={[SAMPLE_TRANSCRIPT, SAMPLE_CORRECTED]} loadOriginal={loadOriginal} selectedAssetId={SAMPLE_MEDIA.id}
      downloads={[{ id: "sample-download", courseId: MEDIA_COURSE_ID, title: "다음 온라인 강의 예시", status: SAMPLE_JOBS[jobIndex]!.status as DownloadViewInput["status"] }]}
      onRetry={async () => setJobIndex(1)} />
  </main>;
}
