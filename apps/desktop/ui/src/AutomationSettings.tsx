import { useEffect, useRef, useState } from 'react';
import type { AutomationSettings as Settings } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';
import { LoginItemSetting } from './LoginItemSetting.tsx';

const ITEMS: { key: keyof Settings; label: string; detail: string }[] = [
  { key: 'alerts', label: '마감·새 공지 알림', detail: '과제·퀴즈·강의 마감 24시간·3시간 전과, 새 공지·과제·자료가 들어오면 Mac 알림을 보냅니다. 알림을 누르면 해당 과목이 열립니다.' },
  { key: 'autoSync', label: '켜져 있는 동안 2시간마다 새로 가져오기', detail: '학교 로그인을 설정에 저장해 둔 경우에만, 로그인 창 없이 조용히 다시 수집합니다.' },
  { key: 'classAlerts', label: '수업 시작 때 녹음 알림', detail: '시간표의 수업이 시작될 즈음(5분 전~10분 뒤) Mac 알림을 보냅니다. 누르면 그 과목의 녹음 화면이 열리고, 녹음은 직접 시작합니다.' },
  { key: 'menuBar', label: '창을 닫아도 메뉴 막대에서 계속 실행', detail: '창을 모두 닫으면 Dock 대신 메뉴 막대의 학사모 아이콘으로 남아 알림·수집을 계속합니다. 아이콘에서 다음 마감 확인, 열기, 지금 새로 가져오기, 종료를 할 수 있습니다.' },
  { key: 'transcribe', label: '녹음 직후 전사', detail: '새 녹음과 받은 강의 영상을 바로 받아 적습니다(이 Mac 안에서). 끄면 전사가 멈춰 기다립니다.' },
];

/** WBS-083: what the app does by itself, on this Mac. */
export function AutomationSettings() {
  const [settings, setSettings] = useState<Settings>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let alive = true;
    void invoke('app.preferences', {}).then(r => { if (alive) { if (r.ok) { setSettings(r.data.automation); setNote(''); } else setNote(r.error.message); } }).catch(() => { if (alive) setNote('설정을 불러오지 못했습니다.'); });
    return () => { alive = false; };
  }, [reload]);
  const save = async (automation: Partial<Settings>) => {
    if (lock.current) return;
    lock.current = true; setBusy(true); setNote('');
    try {
      const r = await invoke('app.setPreferences', { automation });
      if (r.ok) { setSettings(r.data.automation); setNote('저장했습니다.'); } else setNote(r.error.message);
    } catch { setNote('저장하지 못했습니다. 다시 시도하세요.'); }
    finally { lock.current = false; setBusy(false); }
  };
  return <section className="automation-setting">
    <fieldset className="automation-group">
      <legend>이 Mac의 수집·알림·전사</legend>
      {ITEMS.map((item) => <label key={item.key} className="automation-item">
        <input type="checkbox" disabled={!settings || busy} checked={settings?.[item.key] ?? false} onChange={(e) => void save({ [item.key]: e.target.checked })} />
        <span><strong>{item.label}</strong><small className="meta">{item.detail}</small></span>
      </label>)}
      <LoginItemSetting />
    </fieldset>
    {note ? <p className="meta" role="status">{note}</p> : null}
    {!settings && note ? <button onClick={() => setReload(v => v + 1)}>다시 읽기</button> : null}
  </section>;
}
