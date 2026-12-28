import { useEffect, useState } from 'react';
import type { IpcResponse, Week } from '@learningxxx/contracts';
import { CourseName } from './CourseName.tsx';
import { invoke } from './host-api.ts';
import { MarkdownAnswer } from './MarkdownAnswer.tsx';
import { formatSeoul } from './library.ts';
import { examRangeLabel } from './exam-range.ts';

type Saved = IpcResponse<'course.knowledge'> & IpcResponse<'study.list'>;
const LABEL = { review: '복습 노트', preview: '예습 노트' } as const;

/**
 * The 복습·시험 tab. Studying happens in the student's own Claude Code, which
 * saves its notes among the course's files; this says how to start, and keeps
 * the notes earlier versions of the app made readable.
 */
export function CourseKnowledge({ courseId, courseTitle, weeks = [], weekId }: { courseId: string; courseTitle: string; weeks?: readonly Week[]; weekId?: string | undefined }) {
  const [saved, setSaved] = useState<Saved>();
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    setSaved(undefined); setError('');
    void Promise.all([invoke('course.knowledge', { courseId }), invoke('study.list', { courseId })]).then(([knowledge, study]) => {
      if (!alive) return;
      if (!knowledge.ok) setError(knowledge.error.message);
      else if (!study.ok) setError(study.error.message);
      else setSaved({ ...knowledge.data, ...study.data });
    }).catch(() => { if (alive) setError('만들어 둔 노트를 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [courseId, reload]);
  const ordered = weeks.toSorted((a, b) => a.order - b.order);
  const place = (id: string) => ordered.findIndex((w) => w.id === id);
  const week = ordered.find((w) => w.id === weekId)?.label ?? ordered[0]?.label ?? '1주차';
  const notes = saved?.notes.toSorted((a, b) => place(a.weekId) - place(b.weekId) || a.kind.localeCompare(b.kind)) ?? [];
  const any = !!saved && (!!saved.markdown || !!notes.length || !!saved.exams.length);

  return <div className="course-knowledge">
    <div className="viewer-head"><h2><CourseName title={courseTitle} suffix=" 복습·시험"/></h2></div>
    <section className="notice-box" aria-label="Claude Code에서 공부하기">
      <p>복습과 시험 준비는 Claude Code에서 말로 시작합니다. 만든 노트를 저장하면 강의 자료에 들어가 앱에서도 볼 수 있습니다.</p>
      <ul>{[`${courseTitle} ${week} 수업 복습하자`, `${courseTitle} 중간고사 준비하자`].map((q) => <li key={q}>“{q}”</li>)}</ul>
    </section>
    {error ? <p className="chat-error" role="alert">{error} <button className="link-button" onClick={() => setReload((n) => n + 1)}>다시 불러오기</button></p> : null}
    {any ? <section className="study-notes"><h3>전에 앱에서 만든 노트</h3>
      {saved.markdown ? <details>
        <summary>과목 정리 <small className="meta">{saved.generatedAt ? formatSeoul(saved.generatedAt) : ''}</small></summary>
        <article className="knowledge-body"><MarkdownAnswer text={saved.markdown} /></article>
      </details> : null}
      {notes.map((n) => <details key={`${n.weekId}:${n.kind}`}>
        <summary>{ordered[place(n.weekId)]?.label ?? '주차'} · {LABEL[n.kind]} <small className="meta">{formatSeoul(n.generatedAt)}</small></summary>
        <article className="knowledge-body"><MarkdownAnswer text={n.markdown} /></article>
      </details>)}
      {saved.exams.map((p) => <details key={p.id}>
        <summary>시험 대비 · {examRangeLabel(ordered, p.weekIds)} <small className="meta">{formatSeoul(p.generatedAt)}</small></summary>
        <article className="knowledge-body"><MarkdownAnswer text={p.markdown} /></article>
      </details>)}
    </section> : null}
  </div>;
}
