import { useState } from 'react';
import type { ExamPack as Pack, Week } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';
import { MarkdownAnswer } from './MarkdownAnswer.tsx';
import { formatSeoul } from './library.ts';
import { examRangeLabel, halfOf } from './exam-range.ts';

/**
 * Exam prep for the weeks the student picks: the official Claude Code writes a
 * range summary, key ideas and practice questions with answers from those
 * weeks' notes, transcripts and PDFs. Nothing is sent until "만들기".
 */
export function ExamPackPanel({ courseId, weeks, packs, onMade }: { courseId: string; weeks: readonly Week[]; packs: readonly Pack[]; onMade: () => Promise<void> | void }) {
  const [picking, setPicking] = useState(false);
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [made, setMade] = useState<string>();
  const ordered = weeks.toSorted((a, b) => a.order - b.order);
  const toggle = (id: string) => setPicked((p) => { const n = new Set(p); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const make = async () => {
    setBusy(true); setError('');
    try {
      const r = await invoke('study.exam', { courseId, weekIds: ordered.filter((w) => picked.has(w.id)).map((w) => w.id) });
      if (!r.ok) { setError(r.error.message); return; }
      setPicking(false); setPicked(new Set()); setMade(r.data.id);
      await onMade();
    } catch { setError('시험 대비 노트를 만들지 못했습니다. 다시 시도하세요.'); }
    finally { setBusy(false); }
  };
  return <section className="exam-pack">
    <h3>시험 대비</h3>
    <p className="meta">시험 범위 주차를 고르면 Claude Code가 그 주차의 복습 노트·정리본·강의 전사·PDF로 범위 요약, 핵심 개념, 예상 문제와 풀이를 만듭니다.</p>
    {!picking ? <button className="primary-action" onClick={() => { setPicking(true); setError(''); }}>시험 범위 고르기</button> : <div className="exam-picker">
      <div className="exam-quick">
        <button disabled={busy} onClick={() => setPicked(new Set(ordered.map((w) => w.id)))}>전체</button>
        <button disabled={busy} onClick={() => setPicked(new Set(halfOf(ordered, 'first').map((w) => w.id)))}>앞 절반</button>
        <button disabled={busy} onClick={() => setPicked(new Set(halfOf(ordered, 'second').map((w) => w.id)))}>뒤 절반</button>
        <button disabled={busy} onClick={() => setPicked(new Set())}>모두 해제</button>
      </div>
      <div className="exam-weeks">{ordered.map((w) => <label key={w.id}><input type="checkbox" checked={picked.has(w.id)} disabled={busy} onChange={() => toggle(w.id)} />{w.label}</label>)}</div>
      {picked.size > 0 && <p className="meta">선택 범위 · {examRangeLabel(ordered, [...picked])}</p>}
      <div className="knowledge-actions">
        <button className="primary-action" disabled={busy || !picked.size} onClick={() => void make()}>{busy ? '만드는 중… 1~3분' : picked.size ? `시험 대비 노트 만들기 (${picked.size}개 주차)` : '주차를 고르세요'}</button>
        <button disabled={busy} onClick={() => { setPicking(false); setPicked(new Set()); }}>취소</button>
      </div>
    </div>}
    {error ? <p className="chat-error" role="alert">{error}</p> : null}
    {packs.map((p) => <details key={p.id} open={p.id === made || undefined}>
      <summary>시험 대비 · {examRangeLabel(ordered, p.weekIds)} <small className="meta">{formatSeoul(p.generatedAt)}</small></summary>
      <article className="knowledge-body"><MarkdownAnswer text={p.markdown} /></article>
    </details>)}
  </section>;
}
