import type { LectureMention } from "@learningxxx/contracts";
import { mediaTime } from "./transcript-model.ts";

export const MENTION_KIND = { assignment: "과제", exam: "시험", other: "기타" } as const;

/** WBS-070: confirmed announcements in the 과제 section, with where they were said. */
export function MentionList({ mentions, sourceTitle, onOpen, onRemove }: { mentions: readonly LectureMention[]; sourceTitle: (assetId: string) => string; onOpen: (mention: LectureMention) => void; onRemove: (mention: LectureMention) => void }) {
  if (!mentions.length) return null;
  return <section className="mention-list" aria-label="강의에서 언급됨">
    <h2>강의에서 언급됨</h2>
    {mentions.map((m) => <div className="mention-row" key={m.id}>
      <strong>[{MENTION_KIND[m.kind]}] {m.title}</strong>
      {m.due ? <small>말한 마감: {m.due}</small> : null}
      {m.detail ? <small>{m.detail}</small> : null}
      <small><button className="link-button" onClick={() => onOpen(m)}>{sourceTitle(m.assetId)} · {mediaTime(m.startMs)}</button> <q>{m.quote}</q></small>
      <button className="link-button" onClick={() => onRemove(m)}>빼기</button>
    </div>)}
  </section>;
}
