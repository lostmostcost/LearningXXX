import { useEffect, useRef, useState } from 'react';
import type { DriveSyncStatus } from '@learningxxx/contracts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { Details } from './Details.tsx';
import { invoke, onHostPush } from './host-api.ts';
import { formatSeoul } from './library.ts';

const size = (bytes: number) => bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)}GB` : `${Math.max(1, Math.round(bytes / 1024 ** 2))}MB`;

/**
 * Google Drive sync: the student's own Google account, their own Drive.
 * Everything the app keeps per course (LMS files, notices, transcripts,
 * notes, memos, assignment drafts and generated files) goes to
 * "YOLO UNIV/<학기>/<과목>/<주차>" in Drive, where other devices and a cloud
 * AI can read it. Recordings and lecture videos only when turned on here.
 */
/** 을/를 after a file name (extension ignored), by the last syllable's 받침. */
function objectJosa(name: string): string {
  const last = name.replace(/\.[A-Za-z0-9]{1,5}$/, "").trim().at(-1) ?? "";
  const code = last.charCodeAt(0);
  if (code >= 0xac00 && code <= 0xd7a3) return (code - 0xac00) % 28 ? "을" : "를";
  return /[013678LMNRlmnr]$/.test(last) ? "을" : "를";
}

/** Above this, Google reports a school's or company's shared pool, not the student's own space: not shown. */
const POOLED = 50 * 1024 ** 4;

export function DriveSettings() {
  const [status, setStatus] = useState<DriveSyncStatus>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<'disconnect' | 'recordings' | 'videos' | 'resume-rules' | { removeRule: string }>();
  const lock = useRef(false);
  useEffect(() => {
    let alive = true;
    void invoke('drive.status', {}).then(r => { if (alive) { if (r.ok) setStatus(r.data); else setMessage(r.error.message); } }).catch(() => { if (alive) setMessage('구글 드라이브 상태를 불러오지 못했습니다.'); });
    const off = onHostPush(push => { if (push.kind === 'drive.status') setStatus(push.status); });
    return () => { alive = false; off(); };
  }, []);
  const act = async (work: () => ReturnType<typeof invoke<'drive.status'>>, done = '') => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setMessage('');
    try { const r = await work(); if (r.ok) { setStatus(r.data); setMessage(r.data.lastError ? '' : done); } else setMessage(r.error.message); }
    catch { setMessage('요청을 마치지 못했습니다. 다시 시도하세요.'); }
    finally { lock.current = false; setBusy(false); setConfirm(undefined); }
  };
  // Connecting waits for the browser, so it does not hold the other buttons (cancel must stay usable).
  const connect = () => { setMessage(''); void invoke('drive.connect', {}).then(r => { if (r.ok) setStatus(r.data); else setMessage(r.error.message); }).catch(() => setMessage('구글 연결을 마치지 못했습니다.')); };

  if (!status) return <section className="drive-setting"><p className="meta">{message || '구글 드라이브 상태 확인 중…'}</p></section>;
  const syncing = status.phase === 'syncing', connecting = status.phase === 'connecting';
  const summary = !status.connected ? '연결 안 됨'
    : status.needsReconnect ? '다시 연결 필요'
    : syncing ? `동기화 중${status.progress?.total ? ` · ${status.progress.done} / ${status.progress.total}개` : status.progress?.done ? ` · ${status.progress.done}개 처리` : ''}`
    : status.paused ? '일시 중지됨'
    : status.lastSyncAt ? `마지막 동기화 ${formatSeoul(status.lastSyncAt)}` : '첫 동기화 대기 중';

  return <section className="drive-setting">
    <h3>구글 드라이브 동기화</h3>
    <p className="meta">{status.connected ? `${status.email ?? '구글 계정'} · ` : ''}{summary}{status.connected ? ` · 파일 ${status.files}개` : ''}{status.storage?.limit && status.storage.limit < POOLED ? ` · 드라이브 ${size(status.storage.usage)} / ${size(status.storage.limit)} 사용` : ''}</p>
    {!status.configured ? <p role="alert">이 앱 빌드에는 구글 연결 설정이 아직 없습니다. 배포판에서 쓸 수 있습니다.</p> : null}
    {status.configured && !status.available ? <p role="alert">이 Mac에서 안전한 저장소(키체인)를 쓸 수 없어 구글 로그인을 저장할 수 없습니다.</p> : null}
    {status.needsReconnect ? <p role="alert">구글이 로그인을 끝냈습니다(연결 해제 또는 만료). 다시 연결하면 이어서 동기화합니다.</p> : null}
    {status.lastError ? <p role="alert">{status.lastError}</p> : null}
    {syncing && status.progress?.current ? <p className="meta">지금: {status.progress.current}</p> : null}

    {!status.connected || status.needsReconnect ? <>
      <p className="meta">내 구글 계정으로 로그인하면 과목마다 강의 자료·공지·과제 안내·전사·정리본·복습 노트·메모·과제 초안·만든 결과물을 내 드라이브의 <b>YOLO UNIV › 학기 › 과목 › 주차</b> 폴더에 올립니다. 다른 기기나 클라우드 AI가 그 폴더를 읽을 수 있습니다. 채팅 기록은 올리지 않습니다. 드라이브 용량은 내 계정의 용량을 씁니다.</p>
      <div className="drive-actions">
        <button className="primary-action" disabled={!status.configured || !status.available || connecting} onClick={connect}>{connecting ? '브라우저에서 로그인 중…' : status.needsReconnect ? '구글 계정 다시 연결' : '구글 계정으로 연결'}</button>
        {connecting ? <button onClick={() => void act(() => invoke('drive.cancelConnect', {}))}>취소</button> : null}
      </div>
      {connecting ? <p className="meta" role="status">브라우저에 열린 구글 화면에서 계정을 고르고 'Google Drive 파일 보기·수정'을 허용하세요.</p> : null}
    </> : <div className="drive-actions">
      <button className="primary-action" disabled={busy || syncing || status.paused} onClick={() => void act(() => invoke('drive.syncNow', {}))}>지금 동기화</button>
      <button disabled={busy || !status.lastSyncAt} onClick={() => { void invoke('drive.openFolder', {}).then(r => { if (!r.ok) setMessage(r.error.message); }); }}>드라이브에서 열기</button>
      <button disabled={busy} onClick={() => void act(() => invoke('drive.configure', { paused: !status.paused }), status.paused ? '동기화를 다시 시작했습니다.' : '동기화를 멈췄습니다.')}>{status.paused ? '다시 시작' : '일시 중지'}</button>
      <button disabled={busy} onClick={() => setConfirm('disconnect')}>연결 끊기</button>
    </div>}

    {status.connected && status.server ? <div className="drive-server" aria-label="LMS 감시 서버">
      <p className="meta"><b>LMS 감시 서버</b> · {status.server.checkedAt ? `마지막 확인 ${formatSeoul(status.server.checkedAt)}` : '확인 기록 없음'}{status.server.outcome === 'ok' || status.server.outcome === 'partial' ? ' · 정상' : status.server.message ? ` · ${status.server.message}` : ''}</p>
      {status.server.loginBlocked ? <p role="alert">학교가 서버에 저장된 학번·비밀번호를 거절해 서버가 확인을 멈췄습니다. 서버 비밀값을 고쳐 주세요.</p> : null}
      {status.server.rules ? <ServerRules rules={status.server.rules} busy={busy}
        onPause={() => void act(() => invoke('drive.serverRule', { action: 'pause' }), '자동 제출 멈추기를 서버에 보냈습니다. 서버의 다음 확인(30분 안)부터 멈춥니다.')}
        onResume={() => setConfirm('resume-rules')}
        onRemove={(id) => setConfirm({ removeRule: id })} /> : null}
      <p className="meta">서버가 드라이브 <b>YOLO UNIV › 서버</b>에 남긴 새 소식은 Mac 알림으로 알려 드립니다.{status.inbox ? ` 드라이브 '받은 녹음'으로 온 녹음 ${status.inbox}개가 과목의 녹음 → '다른 앱으로 녹음한 파일 가져오기'에서 기다립니다.` : ''}</p>
    </div> : null}

    <fieldset className="automation-group" disabled={busy}>
      <legend>녹음·영상 원본 (선택, 용량이 큼)</legend>
      <label className="automation-item"><input type="checkbox" checked={status.uploadRecordings} onChange={e => e.target.checked ? setConfirm('recordings') : void act(() => invoke('drive.configure', { uploadRecordings: false }), '녹음 원본 올리기를 껐습니다. 이미 올린 원본은 드라이브에 남습니다.')} /><span><strong>내 녹음 원본 올리기</strong><small className="meta">전사는 계속 이 Mac에서 합니다. 앱이 이 Mac에서 원본을 정리해도 드라이브의 원본은 남습니다.</small></span></label>
      <label className="automation-item"><input type="checkbox" checked={status.uploadVideos} onChange={e => e.target.checked ? setConfirm('videos') : void act(() => invoke('drive.configure', { uploadVideos: false }), '강의 영상 올리기를 껐습니다. 이미 올린 영상은 드라이브에 남습니다.')} /><span><strong>받은 온라인 강의 영상 올리기</strong><small className="meta">강의 영상은 저작물입니다. 내 공부용으로만 두고 공유하지 마세요.</small></span></label>
    </fieldset>

    <Details title="양쪽에서 바꾸면 어떻게 되나요">
      <ul className="meta drive-rules">
        <li>앱에서 바뀐 파일은 드라이브의 같은 파일을 고칩니다. 주차를 옮기거나 이름이 바뀌면 드라이브에서도 옮깁니다.</li>
        <li>드라이브에서 고친 <b>메모</b>와 <b>직접 추가한 자료</b>는 앱에 그대로 반영됩니다.</li>
        <li>드라이브에서 고친 LMS 자료·전사·정리본은 '(Drive에서 고침)' 사본으로 같은 주차의 직접 추가한 자료에 들어옵니다. 앱의 원래 자료는 남습니다.</li>
        <li>드라이브의 과목·주차 폴더에 새로 넣은 파일(PDF·문서·표·한글·이미지·텍스트, 구글 문서는 Markdown으로)은 그 주차의 직접 추가한 자료가 됩니다.</li>
        <li>양쪽에서 같은 파일을 고치면 나중에 고친 쪽을 남깁니다. 이전 판은 드라이브의 판 기록에서 찾을 수 있습니다.</li>
        <li>드라이브에서 지운 메모·직접 추가한 자료는 앱에서도 빠지고, 지운 LMS 자료 등은 다시 올리지 않습니다. 아래 목록에서 되살릴 수 있습니다. 앱에서 지운 것은 드라이브 휴지통으로 갑니다.</li>
        <li>드라이브에서 폴더를 옮기거나 이름을 바꾸면 다음 동기화 때 앱의 정리 방식으로 돌아갑니다. 앱이 켜져 있는 동안 5분마다, 자료를 새로 가져온 뒤에 동기화합니다.</li>
      </ul>
    </Details>
    {status.removed.length ? <Details title={`드라이브에서 지운 항목 ${status.removed.length}개`}>
      <ul className="drive-removed">{status.removed.map(r => <li key={r.key}><span>{r.course} · {r.title}<small>{r.reason === 'replaced' ? '드라이브에서 고친 사본으로 대체' : '드라이브에서 지움'} · {formatSeoul(r.at)}</small></span><button disabled={busy} onClick={() => void act(() => invoke('drive.restore', { key: r.key }), `'${r.title}'${objectJosa(r.title)} 되살렸습니다. 다음 동기화 때 다시 올립니다.`)}>되살리기</button></li>)}</ul>
    </Details> : null}
    {status.notices.length ? <Details title="최근 동기화 기록">
      <ul className="meta drive-notices">{status.notices.map((n, i) => <li key={`${n.at}-${i}`}>{formatSeoul(n.at)} · {n.text}</li>)}</ul>
      {status.ignored ? <p className="meta">앱이 받지 않는 파일 {status.ignored}개는 드라이브에만 있습니다.</p> : null}
    </Details> : null}
    {message ? <p className="meta" role="status">{message}</p> : null}

    <ConfirmDialog open={confirm === 'resume-rules'} title="자동 제출을 다시 켤까요?" approve="다시 켜기" busy={busy} onCancel={() => setConfirm(undefined)} onApprove={() => void act(() => invoke('drive.serverRule', { action: 'resume' }), '자동 제출 다시 켜기를 서버에 보냈습니다. 서버의 다음 확인부터 적용됩니다.')}>
      <p>서버가 규칙에 맞는 과제를 마감 전에 내 확인 없이 LMS에 제출합니다(하루 {status.server?.rules?.dailyLimit ?? 1}건까지). Claude가 쓴 초안이 읽지 않은 채 나갈 수 있습니다.</p>
    </ConfirmDialog>
    <ConfirmDialog open={typeof confirm === 'object'} title="이 자동 제출 규칙을 지울까요?" approve="규칙 지우기" busy={busy} onCancel={() => setConfirm(undefined)} onApprove={() => { const id = typeof confirm === 'object' ? confirm.removeRule : ''; void act(() => invoke('drive.serverRule', { action: 'remove', ruleId: id }), '규칙 지우기를 서버에 보냈습니다. 서버의 다음 확인 때 지워집니다.'); }}>
      <p>서버의 다음 확인(30분 안) 때 지워지고, 그 뒤로 이 규칙으로는 제출하지 않습니다. 맡긴 초안은 그대로 남습니다.</p>
    </ConfirmDialog>
    <ConfirmDialog open={confirm === 'disconnect'} title="구글 드라이브 연결을 끊을까요?" approve="연결 끊기" busy={busy} onCancel={() => setConfirm(undefined)} onApprove={() => void act(() => invoke('drive.disconnect', {}), '연결을 끊었습니다.')}>
      <p>이 Mac의 구글 로그인을 지우고 동기화를 멈춥니다. 드라이브에 올린 파일과 앱의 자료는 지우지 않습니다. 다시 연결하면 같은 폴더에 이어서 올립니다.</p>
    </ConfirmDialog>
    <ConfirmDialog open={confirm === 'recordings'} title="녹음 원본도 올릴까요?" approve="확인하고 켜기" busy={busy} onCancel={() => setConfirm(undefined)} onApprove={() => void act(() => invoke('drive.configure', { uploadRecordings: true }), '녹음 원본도 올립니다.')}>
      <p>수업 녹음에는 교수님과 다른 학생의 목소리가 들어 있습니다. 내 드라이브에 개인 공부용으로만 두고, 공유 링크를 만들거나 남에게 보내지 마세요. 녹음은 용량이 커서 드라이브 공간을 많이 씁니다.</p>
    </ConfirmDialog>
    <ConfirmDialog open={confirm === 'videos'} title="받은 강의 영상도 올릴까요?" approve="확인하고 켜기" busy={busy} onCancel={() => setConfirm(undefined)} onApprove={() => void act(() => invoke('drive.configure', { uploadVideos: true }), '강의 영상도 올립니다.')}>
      <p>온라인 강의 영상은 교수님·학교의 저작물입니다. 내 드라이브에 개인 공부용으로만 두고 공유하지 마세요. 영상은 한 편에 수백 MB라 무료 드라이브(15GB)를 빠르게 채울 수 있습니다.</p>
    </ConfirmDialog>
  </section>;
}

type Rules = NonNullable<NonNullable<DriveSyncStatus['server']>['rules']>;
const KIND: Record<Rules['items'][number]['kind'], string> = { any: '초안 형식 무관', text: '텍스트 초안만', file: '파일 초안만' };

/** The owner's LMS server rules: what it will hand in without asking, and the switches to stop it. */
function ServerRules({ rules, busy, onPause, onResume, onRemove }: { rules: Rules; busy: boolean; onPause: () => void; onResume: () => void; onRemove: (id: string) => void }) {
  return <div className="server-rules" aria-label="서버 자동 제출 규칙">
    <p className="meta"><b>자동 제출</b> · {rules.paused ? '멈춤' : rules.items.length ? '켜짐' : '규칙 없음'} · 규칙 {rules.items.length}개 · 오늘 {rules.usedToday}/{rules.dailyLimit}건</p>
    {rules.pending ? <p className="meta" role="status">서버에 보낸 요청 {rules.pending}건이 서버의 다음 확인(30분 안)을 기다립니다.</p> : null}
    {rules.items.length ? <ul className="server-rule-list">{rules.items.map((r) => <li key={r.id}>
      <span>{r.course} · {r.titleContains ? `제목에 '${r.titleContains}'` : '모든 과제'} · 마감 {r.hoursBefore}시간 전 · {KIND[r.kind]}</span>
      <button disabled={busy} onClick={() => onRemove(r.id)}>지우기</button>
    </li>)}</ul> : null}
    {rules.upcoming.length ? <ul className="meta server-rule-upcoming">{rules.upcoming.slice(0, 5).map((u, i) => <li key={`${u.assignment}-${i}`}>{u.course} · {u.assignment} — {formatSeoul(u.sendFrom)}부터 {u.hasDraft ? '맡긴 초안을 냄' : '맡긴 초안 없음(내지 않음)'}</li>)}</ul> : null}
    {rules.items.length || rules.paused ? <div className="drive-actions">{rules.paused
      ? <button disabled={busy} onClick={onResume}>자동 제출 다시 켜기</button>
      : <button disabled={busy} onClick={onPause}>자동 제출 멈추기</button>}</div> : null}
    <p className="meta">규칙 추가는 Claude에게 부탁하세요(rules_set). 이미 제출된 과제는 다시 내지 않습니다.</p>
  </div>;
}
