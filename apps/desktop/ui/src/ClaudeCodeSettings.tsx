import { useEffect, useState } from 'react';
import type { McpStatus } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';
import { formatSeoul } from './library.ts';

/** The local MCP connection: the student's own Claude Code reads this app's data. Off until switched on here. */
export function ClaudeCodeSettings() {
  const [status, setStatus] = useState<McpStatus>();
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    const read = () => void invoke('mcp.status', {}).then(r => { if (alive) { if (r.ok) setStatus(r.data); else setMessage(r.error.message); } }).catch(() => { if (alive) setMessage('연결 상태를 불러오지 못했습니다.'); });
    read();
    const timer = window.setInterval(read, 5_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  const set = async (enabled: boolean) => {
    setBusy(true);
    try {
      const r = await invoke('mcp.setEnabled', { enabled });
      if (r.ok) { setStatus(r.data); setMessage(enabled ? '연결을 켰습니다. 아래 명령을 터미널에서 한 번 실행하세요.' : '연결을 껐습니다. 이제 Claude Code가 이 앱을 읽을 수 없습니다.'); } else setMessage(r.error.message);
    } catch { setMessage('연결 설정을 바꾸지 못했습니다.'); } finally { setBusy(false); }
  };
  if (!status) return <section className="drive-setting"><p className="meta">{message || 'Claude Code 연결 상태 확인 중…'}</p></section>;
  return <section className="drive-setting" aria-label="Claude Code 연결">
    <h3>Claude Code 연결</h3>
    <p className="meta">{!status.enabled ? '꺼짐' : status.sessions ? `켜짐 · 지금 ${status.sessions}곳에서 사용 중` : '켜짐'}{status.lastUsedAt ? ` · 마지막 사용 ${formatSeoul(status.lastUsedAt)}` : ''}</p>
    <p className="meta">켜면 이 Mac의 Claude Code가 과목·할 일·공지·자료를 읽을 수 있습니다. 읽은 내용은 내 Claude 계정의 대화로 들어갑니다. 비밀번호와 로그인 정보는 주지 않고, 과제 제출도 하지 않습니다.</p>
    {status.problem ? <p role="alert">{status.problem}</p> : null}
    <div className="drive-actions">
      <button disabled={busy} onClick={() => void set(!status.enabled)}>{status.enabled ? '연결 끄기' : '연결 켜기'}</button>
      {status.enabled ? <button onClick={() => { void navigator.clipboard.writeText(status.command).then(() => setMessage('명령을 복사했습니다.')).catch(() => setMessage('복사하지 못했습니다. 아래 명령을 직접 선택해 복사하세요.')); }}>연결 명령 복사</button> : null}
    </div>
    {status.enabled ? <><p className="meta">터미널에 붙여 넣어 한 번만 실행하면 다음에 여는 Claude Code부터 쓸 수 있습니다.</p><pre className="mcp-command">{status.command}</pre></> : null}
    <p role="status">{message}</p>
  </section>;
}
