import { useState } from 'react';
import { invoke } from './host-api.ts';
import { Details } from './Details.tsx';

const KINDS = [
  ['absence', '결석·지각 사유'],
  ['assignment', '과제 질문·제출 문제'],
  ['grade', '성적·점수 문의'],
  ['question', '수업 내용 질문'],
  ['other', '기타'],
] as const;
type Kind = typeof KINDS[number][0];
interface Draft { to: string; subject: string; body: string; professor: string | null }

/**
 * An email to the professor: the student writes what happened, their own
 * Claude Code drafts a polite email, the student edits it and sends it from
 * their mail app. The app never sends mail.
 */
export function MailDraftPanel({ courseId }: { courseId: string }) {
  const [kind, setKind] = useState<Kind>('absence');
  const [detail, setDetail] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [note, setNote] = useState('');
  const [draft, setDraft] = useState<Draft>();
  const make = async () => {
    setBusy(true); setError(''); setNote('');
    try {
      const r = await invoke('mail.draft', { courseId, kind, detail });
      if (!r.ok) { setError(r.error.message); return; }
      setDraft({ to: r.data.to ?? '', subject: r.data.subject, body: r.data.body, professor: r.data.professor });
    } catch { setError('메일 초안을 만들지 못했습니다. 다시 시도하세요.'); }
    finally { setBusy(false); }
  };
  const open = async () => {
    if (!draft) return;
    setError(''); setNote('');
    const r = await invoke('mail.open', { ...(draft.to.trim() ? { to: draft.to.trim() } : {}), subject: draft.subject, body: draft.body }).catch(() => undefined);
    if (r?.ok) setNote('메일 앱에서 열었습니다. [이름]·[학번] 같은 자리표시를 채운 뒤 직접 보내세요.');
    else setError(r && !r.ok ? r.error.message : '메일 앱을 열지 못했습니다. 복사해서 붙여 넣으세요.');
  };
  const copy = async () => {
    if (!draft) return;
    try { await navigator.clipboard.writeText(`${draft.subject}\n\n${draft.body}`); setNote('제목과 본문을 복사했습니다.'); }
    catch { setError('복사하지 못했습니다. 본문을 직접 선택해 복사하세요.'); }
  };
  // Placeholders like [이름]·[학번] still to fill; the subject's leading [과목명] is not one.
  const prefix = draft?.subject.match(/^\[[^\]]+\]/)?.[0];
  const left = draft ? [...new Set(`${draft.subject}\n${draft.body}`.match(/\[[^\]\n]{1,10}\]/g) ?? [])].filter((p) => p !== prefix) : [];

  return <Details title="교수님께 메일 쓰기" className="mail-draft">
    <p className="meta">무슨 일인지 적으면 내 Claude Code가 정중한 메일 초안을 씁니다. 받는 사람은 강의계획서에서 찾습니다. 앱은 메일을 보내지 않습니다 — 고친 뒤 메일 앱에서 직접 보내세요.</p>
    <div className="mail-kinds" role="radiogroup" aria-label="용건">
      {KINDS.map(([id, label]) => <button key={id} disabled={busy} role="radio" aria-checked={kind === id} onClick={() => setKind(id)}>{label}</button>)}
    </div>
    <textarea disabled={busy} aria-label="무슨 일인지" rows={3} maxLength={2000} placeholder="예: 12월 3일 화요일 수업에 병원 진료로 결석했습니다. 진료확인서가 있습니다." value={detail} onChange={(e) => setDetail(e.target.value)} />
    <div className="mail-actions">
      <button className="primary-action" disabled={busy || !detail.trim()} onClick={() => void make()}>{busy ? '초안을 쓰는 중…' : draft ? '다시 쓰기' : '초안 만들기'}</button>
    </div>
    {draft ? <div className="mail-result">
      <label>받는 사람<input aria-label="받는 사람" type="email" placeholder="강의계획서에 이메일이 없습니다. 직접 입력하세요" value={draft.to} onChange={(e) => setDraft({ ...draft, to: e.target.value })} /></label>
      {draft.professor ? <small className="meta">강의계획서의 담당 교수: {draft.professor}</small> : null}
      <label>제목<input aria-label="제목" maxLength={200} value={draft.subject} onChange={(e) => setDraft({ ...draft, subject: e.target.value })} /></label>
      <label>본문<textarea aria-label="본문" rows={12} maxLength={5000} value={draft.body} onChange={(e) => setDraft({ ...draft, body: e.target.value })} /></label>
      {left.length ? <p className="notice-box">채워야 할 곳: {left.join(', ')}</p> : null}
      <div className="mail-actions">
        <button className="primary-action" onClick={() => void open()}>메일 앱에서 열기</button>
        <button onClick={() => void copy()}>복사</button>
      </div>
    </div> : null}
    {note ? <p className="meta" role="status">{note}</p> : null}
    {error ? <p className="chat-error" role="alert">{error}</p> : null}
  </Details>;
}
