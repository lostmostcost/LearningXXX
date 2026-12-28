import { useEffect, useState, type ReactNode } from 'react';
import type { IpcResponse } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';
import { formatSeoul } from './library.ts';

export type AssignmentTab = 'instructions' | 'files' | 'drafts' | 'submit';
type Draft = IpcResponse<'assignment.drafts'>['drafts'][number];

/**
 * One assignment: what is asked, its files, and handing it in. Writing happens
 * in the student's own Claude Code, which saves drafts among the files; drafts
 * earlier versions of the app made have a tab of their own while there are any.
 */
export function AssignmentPanel({ courseId, assignmentId, ask, instructions, vault, vaultCount, submission, tabOverride, onTabChange }: {
  courseId: string; assignmentId: string;
  /** What to say in Claude Code to start on this assignment. */
  ask: string;
  instructions: ReactNode;
  vault: ReactNode;
  vaultCount: number;
  submission: ReactNode;
  tabOverride?: AssignmentTab | undefined;
  onTabChange: (tab: AssignmentTab) => void;
}) {
  const [drafts, setDrafts] = useState<Draft[]>([]);
  const [chosen, setChosen] = useState('');
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    void invoke('assignment.drafts', { courseId, assignmentId }).then((r) => {
      if (!alive) return;
      if (r.ok) setDrafts(r.data.drafts); else setError(r.error.message);
    }).catch(() => { if (alive) setError('전에 만든 초안을 확인하지 못했습니다.'); });
    return () => { alive = false; };
  }, [courseId, assignmentId]);
  const wanted = tabOverride ?? 'instructions';
  const tab = wanted === 'drafts' && !drafts.length || wanted === 'submit' && !submission ? 'instructions' : wanted;
  const draft = drafts.find((d) => d.id === chosen) ?? drafts[0];
  const showPdf = async (how: 'open' | 'reveal') => {
    if (!draft) return;
    setError('');
    const r = await invoke('assignment.showPdf', { courseId, assignmentId, revision: draft.id, how });
    if (!r.ok) setError(r.error.message);
  };
  const tabButton = (id: AssignmentTab, label: string) => <button role="tab" aria-selected={tab === id} onClick={() => onTabChange(id)}>{label}</button>;
  return <section className="assignment-workspace" aria-label="과제">
    <div className="assignment-tabs" role="tablist" aria-label="과제 화면">
      {tabButton('instructions', '과제 안내')}
      {tabButton('files', `과제 파일함${vaultCount ? ` (${vaultCount})` : ''}`)}
      {drafts.length ? tabButton('drafts', '전에 만든 초안') : null}
      {submission ? tabButton('submit', '제출·예약') : null}
    </div>
    {error ? <p role="alert" className="chat-error">{error}</p> : null}
    <div hidden={tab !== 'instructions'} className="assignment-instructions" role="tabpanel">
      {instructions}
      <section className="notice-box assignment-ask" aria-label="Claude Code에서 과제하기">
        <p>과제는 Claude Code에서 말로 시작합니다: “{ask}”</p>
        <p className="meta">저장한 초안은 과제 파일함에 들어옵니다. 제출은 여기서 파일을 확인하고 직접 합니다.</p>
        <button onClick={() => onTabChange('files')}>과제 파일함 열기</button>
      </section>
    </div>
    <div hidden={tab !== 'files'} role="tabpanel">{vault}</div>
    {draft ? <div hidden={tab !== 'drafts'} className="assignment-draft" role="tabpanel">
      <div className="assignment-actions">
        <label>판 <select aria-label="초안 판" value={draft.id} onChange={(e) => setChosen(e.target.value)}>
          {drafts.map((d, i) => <option key={d.id} value={d.id}>{i ? '' : '최신 · '}{formatSeoul(d.createdAt)}{d.pdf ? ' · PDF' : ''}</option>)}
        </select></label>
        {draft.pdf ? <><button onClick={() => void showPdf('open')}>PDF 열기</button><button onClick={() => void showPdf('reveal')}>파일 위치</button></> : null}
      </div>
      <p className="meta">예전 버전의 앱에서 만든 초안입니다. 최신 판은 과제 파일함에도 있습니다.</p>
      {tab === 'drafts' ? <iframe sandbox="" title="전에 만든 과제 초안" src={draft.previewUrl} /> : null}
    </div> : null}
    <div hidden={tab !== 'submit'} role="tabpanel">{submission}</div>
  </section>;
}
