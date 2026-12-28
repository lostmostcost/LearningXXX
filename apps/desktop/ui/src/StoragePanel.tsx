import { qualifiedCourseTitle } from '@learningxxx/contracts';
import { useCallback, useEffect, useState } from 'react';
import type { IpcResponse } from '@learningxxx/contracts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { invoke } from './host-api.ts';
import { formatSeoul } from './library.ts';
import { storageSummary, sizeText } from './storage.ts';

type Storage = IpcResponse<'media.storage'>;

/**
 * WBS-087: what recordings and downloaded lecture videos take on this Mac,
 * per course. Originals whose transcription is finished can be deleted to
 * free space; transcripts, corrections, notes and translations always stay.
 */
export function StoragePanel() {
  const [data, setData] = useState<Storage>();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [copies, setCopies] = useState(0);
  const [confirmingCopies, setConfirmingCopies] = useState(false);
  const load = useCallback(async () => {
    try {
      const result = await invoke('media.storage', {});
      if (result.ok) setData(result.data); else setNotice(result.error.message);
    } catch { setNotice('저장공간 정보를 읽지 못했습니다.'); }
  }, []);
  useEffect(() => { void load(); void invoke('chats.copies', {}).then((r) => { if (r.ok) setCopies(r.data.bytes); }).catch(() => undefined); }, [load]);
  if (!data) return <p className="subtle" role="status">{notice || '확인하는 중…'} {notice && <button onClick={() => void load()}>저장공간 다시 읽기</button>}</p>;
  const total = storageSummary(data.courses);
  const toggle = (id: string) => setChosen((c) => { const n = new Set(c); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const chosenBytes = data.courses.flatMap((c) => c.items).filter((i) => chosen.has(i.assetId)).reduce((a, i) => a + i.bytes, 0);

  const remove = async () => {
    if (!chosen.size || busy) return;
    setBusy(true);
    let removed = 0, freed = 0; const skipped: string[] = [];
    for (const course of data.courses) {
      const ids = course.items.filter((i) => chosen.has(i.assetId)).map((i) => i.assetId);
      if (!ids.length) continue;
      const r = await invoke('media.removeOriginals', { courseId: course.courseId, assetIds: ids }).catch(() => undefined);
      if (!r) { skipped.push('작업 결과를 확인하지 못했습니다. 원본 목록을 다시 확인하세요.'); break; }
      if (r.ok) { removed += r.data.removed; freed += r.data.freedBytes; skipped.push(...r.data.skipped.map((s) => s.reason)); } else skipped.push(r.error.message);
    }
    setBusy(false); setConfirming(false); setChosen(new Set());
    setNotice(`${removed}개를 지워 ${sizeText(freed)}를 비웠습니다.${skipped.length ? ` 못 지운 것: ${[...new Set(skipped)].join(', ')}` : ''}`);
    await load();
  };

  const removeCopies = async () => {
    setBusy(true);
    const r = await invoke('chats.removeCopies', {}).catch(() => undefined);
    setBusy(false); setConfirmingCopies(false);
    if (r?.ok) { setCopies(0); setNotice(`앱 안 채팅이 쓰던 강의 자료 사본을 지워 ${sizeText(r.data.freedBytes)}를 비웠습니다.`); }
    else setNotice(r?.error.message ?? '사본을 지우지 못했습니다. 다시 눌러 주세요.');
  };

  return <div className="storage-panel">
    <p className="subtle">녹음·영상 원본 {sizeText(total.keptBytes)} 사용 · 전사가 끝나 지울 수 있는 것 {sizeText(total.removableBytes)}{total.removedCount ? ` · 이미 지운 원본 ${total.removedCount}개` : ''}</p>
    {data.courses.map((course) => {
      const removable = course.items.filter((i) => i.transcribed && !i.removedAt);
      return <details key={course.courseId}>
        <summary>{qualifiedCourseTitle(course.title)} · {sizeText(course.items.filter((i) => !i.removedAt).reduce((a, i) => a + i.bytes, 0))}</summary>
        {removable.length ? <button disabled={busy} className="link-button" onClick={() => setChosen((c) => new Set([...c, ...removable.map((i) => i.assetId)]))}>전사 끝난 원본 모두 고르기</button> : null}
        <ul>{course.items.map((i) => <li key={i.assetId}>
          <label className={i.removedAt ? 'is-removed' : ''}>
            <input type="checkbox" disabled={!i.transcribed || !!i.removedAt || busy} checked={chosen.has(i.assetId)} onChange={() => toggle(i.assetId)} />
            {i.kind === 'recording' ? '녹음' : '영상'} · {i.title} <small className="subtle">{sizeText(i.bytes)} · {formatSeoul(i.createdAt)} · {i.removedAt ? '원본 지움 · 전사 보존' : i.transcribed ? '전사 완료' : '전사 전 · 지울 수 없음'}</small>
          </label>
        </li>)}</ul>
      </details>;
    })}
    {!data.courses.length ? <p className="subtle">아직 녹음이나 받은 영상이 없습니다.</p> : null}
    <button disabled={busy || !chosen.size} onClick={() => setConfirming(true)}>{busy ? '지우는 중…' : `선택한 원본 지우기${chosen.size ? ` (${chosen.size}개 · ${sizeText(chosenBytes)})` : ''}`}</button>
    <ConfirmDialog open={confirming} title="선택한 원본을 지울까요?" approve="이 Mac에서 원본 지우기" busy={busy} onCancel={() => setConfirming(false)} onApprove={() => void remove()}>
      <p>원본 {chosen.size}개 · {sizeText(chosenBytes)}. 전사·정리본·번역·메모는 보존됩니다.</p>
      <p>지운 녹음은 되살릴 수 없습니다. 온라인 강의는 학교에서 제공하는 동안 다시 받을 수 있습니다.</p>
    </ConfirmDialog>
    {chosen.size > 0 && <button disabled={busy} onClick={() => setChosen(new Set())}>선택 해제</button>}
    {copies ? <>
      <p className="subtle">앱 안 채팅이 쓰던 강의 자료 사본 {sizeText(copies)} · 이제 쓰지 않습니다. 강의 자료와 예전 대화, 대화가 만든 파일은 따로 있어 그대로 남습니다.</p>
      <button disabled={busy} onClick={() => setConfirmingCopies(true)}>자료 사본 지우기</button>
    </> : null}
    <ConfirmDialog open={confirmingCopies} title="앱 안 채팅이 쓰던 자료 사본을 지울까요?" approve="자료 사본 지우기" busy={busy} onCancel={() => setConfirmingCopies(false)} onApprove={() => void removeCopies()}>
      <p>{sizeText(copies)}. 예전 버전이 대화마다 만들어 둔 읽기 전용 사본입니다. 강의 자료, 예전 대화, 대화가 만든 파일은 지우지 않습니다.</p>
    </ConfirmDialog>
    {notice ? <p className="subtle" role="status">{notice}</p> : null}
  </div>;
}
