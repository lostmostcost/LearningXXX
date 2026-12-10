import { useEffect, useState } from 'react';
import type { LoginItem } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';

/**
 * Opening at Mac login, menu bar only. It is a macOS setting, so it is read
 * from the system each time; macOS may ask the student to allow it.
 */
export function LoginItemSetting() {
  const [state, setState] = useState<LoginItem>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  useEffect(() => { void invoke('app.loginItem', {}).then((r) => { if (r.ok) setState(r.data); else setNote(r.error.message); }).catch(() => setNote('Mac 로그인 항목을 확인하지 못했습니다. 설정을 다시 열어 주세요.')); }, []);
  const set = async (enabled: boolean) => {
    setBusy(true); setNote('');
    try { const r = await invoke('app.setLoginItem', { enabled }); if (r.ok) setState(r.data); else setNote(r.error.message); }
    catch { setNote('바꾸지 못했습니다. 다시 시도하세요.'); }
    finally { setBusy(false); }
  };
  return <label className="automation-item">
    <input type="checkbox" disabled={!state?.available || busy} checked={state?.enabled ?? false} onChange={(e) => void set(e.target.checked)} />
    <span><strong>Mac에 로그인하면 자동으로 시작</strong>
      <small className="meta">창 없이 메뉴 막대에서 시작해 마감 알림과 수집을 이어 갑니다. 시스템 설정 → 일반 → 로그인 항목에서도 끌 수 있습니다.</small>
      {state && !state.available ? <small className="meta">설치한 앱에서만 켤 수 있습니다(지금은 개발 실행 중).</small> : null}
      {state?.needsApproval ? <small className="meta" role="status">macOS가 허용을 기다립니다: 시스템 설정 → 일반 → 로그인 항목에서 YOLO UNIV를 허용하세요.</small> : null}
      {note ? <small className="meta" role="alert">{note}</small> : null}
    </span>
  </label>;
}
