import { useEffect, useState } from 'react';
import type { McpStatus } from '@learningxxx/contracts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { FIRST_QUESTION } from './getting-started.ts';
import { invoke } from './host-api.ts';
import { formatSeoul } from './library.ts';

/** The local MCP connection: the student's own Claude Code reads this app's data. Off until connected here or on the start card. */
export function ClaudeCodeSettings() {
  const [status, setStatus] = useState<McpStatus>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () => void invoke('mcp.status', {}).then(r => { if (alive) { if (r.ok) setStatus(r.data); else setMessage(r.error.message); } }).catch(() => { if (alive) setMessage('연결 상태를 불러오지 못했습니다.'); });
    read();
    const timer = window.setInterval(read, 5_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  const set = async (enabled: boolean) => {
    setBusy(true); setMessage('');
    try {
      const r = await invoke('mcp.setEnabled', { enabled });
      if (r.ok) { setStatus(r.data); if (!r.data.problem) setMessage(enabled ? '연결했습니다. Claude Code에서 새 대화를 열면 쓸 수 있습니다.' : '연결을 해제했습니다. 이제 Claude Code가 이 앱을 읽을 수 없습니다.'); } else setMessage(r.error.message);
    } catch { setMessage('연결 설정을 바꾸지 못했습니다.'); } finally { setBusy(false); setConfirm(false); }
  };
  const ask = async () => {
    setBusy(true); setMessage('');
    try { const r = await invoke('app.claudeAsk', {}); setMessage(r.ok ? '터미널에서 Claude Code를 열었습니다.' : r.error.message); }
    catch { setMessage('터미널을 열지 못했습니다.'); } finally { setBusy(false); }
  };
  if (!status) return <section className="drive-setting"><p className="meta">{message || 'Claude Code 연결 상태 확인 중…'}</p></section>;
  const connected = status.enabled && status.installed;
  return <section className="drive-setting" aria-label="Claude Code 연결">
    <h3>Claude Code 연결</h3>
    <p className="meta">{!status.enabled ? '연결 안 됨' : !connected ? '연결 파일이 없음' : status.sessions ? `연결됨 · 지금 ${status.sessions}곳에서 사용 중` : '연결됨'}{status.lastUsedAt ? ` · 마지막 사용 ${formatSeoul(status.lastUsedAt)}` : ''}</p>
    <p className="meta">연결하면 이 Mac의 Claude Code가 할 일·공지·강의 자료를 읽고, 노트와 과제 초안을 저장하고, 녹음을 시작할 수 있습니다. 읽은 내용은 내 Claude 계정의 대화로 들어갑니다. 비밀번호와 로그인 정보는 주지 않고, 과제는 이 앱에서 내가 눌러야 제출됩니다.</p>
    {status.enabled && !status.installed ? <p role="alert">Claude Code 폴더에 있던 연결 파일이 없어졌습니다. 다시 연결하면 새로 만듭니다.</p> : null}
    {status.problem ? <p role="alert">{status.problem}</p> : null}
    <div className="drive-actions">
      {connected ? null : <button className="primary-action" disabled={busy} onClick={() => void set(true)}>{status.enabled ? '다시 연결' : 'Claude Code에 연결'}</button>}
      {connected ? <button className="primary-action" disabled={busy} onClick={() => void ask()}>터미널에서 물어보기</button> : null}
      {status.enabled ? <button disabled={busy} onClick={() => setConfirm(true)}>연결 해제</button> : null}
    </div>
    {connected ? <>
      <p className="meta">Claude 데스크톱 앱의 Code 탭이나 터미널의 Claude Code에서 새 대화를 열고 이렇게 말해 보세요. 이미 열려 있던 대화에는 적용되지 않습니다.</p>
      <ul className="meta">{[FIRST_QUESTION, '3주차 수업 복습하자', '보고서 과제 시작하자', '중간고사 준비하자'].map(q => <li key={q}>“{q}”</li>)}</ul>
      <p className="meta">앱이 꺼져 있으면 Claude Code가 물을 때 창 없이 켜집니다. 앱을 지우기 전에는 연결을 먼저 해제하세요. 연결 파일은 {status.folder} 에 있습니다.</p>
    </> : null}
    <p role="status">{message}</p>
    <ConfirmDialog open={confirm} title="Claude Code 연결을 해제할까요?" approve="연결 해제" busy={busy} onCancel={() => setConfirm(false)} onApprove={() => void set(false)}>
      <p>지금 열린 대화에서도 바로 끊기고, Claude Code 폴더에 넣은 연결 파일을 지웁니다. 앱에 저장된 자료와 노트는 그대로 남습니다.</p>
    </ConfirmDialog>
  </section>;
}
