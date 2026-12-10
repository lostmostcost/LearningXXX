import { useCallback, useEffect, useRef, useState } from 'react';
import { WATCH_RATES, type WatchPlan, type WatchRate, type WatchState } from '@learningxxx/contracts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { invoke } from './host-api.ts';
import { readHidden } from './hidden-todos.ts';
import { savedBackground, savedRate, WATCH_BACKGROUND_KEY, WATCH_RATE_KEY, watchLine, watchProgress } from './catch-up.ts';

/**
 * WBS-121 (CR-054 policy updated 2026-12-09): online lectures one after another
 * in the LMS's own player, either in a visible window or in a hidden muted
 * background window according to the user's toggle. The host presses only the
 * player's play and speed buttons; the player reports progress to the LMS as always.
 */
export function WatchQueuePanel({ accountKeys, onFinished }: { accountKeys: readonly string[]; onFinished: () => void }) {
  const [plan, setPlan] = useState<WatchPlan>();
  const [state, setState] = useState<WatchState>();
  const [rate, setRate] = useState<WatchRate>(() => savedRate(window.localStorage));
  const [background, setBackground] = useState<boolean>(() => savedBackground(window.localStorage));
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const phase = useRef<WatchState['phase'] | undefined>(undefined);
  const running = state?.phase === 'running';

  const read = useCallback(async () => {
    const r = await invoke('watchlist.status', {}).catch(() => undefined);
    if (!r?.ok) return;
    if (phase.current === 'running' && r.data.phase !== 'running') finished.current();
    phase.current = r.data.phase;
    setState(r.data);
    if (r.data.phase === 'running' && typeof r.data.background === 'boolean') setBackground(r.data.background);
  }, []);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void read(), 2000);
    return () => clearInterval(timer);
  }, [running, read]);

  const pick = (value: WatchRate) => { setRate(value); window.localStorage.setItem(WATCH_RATE_KEY, String(value)); };
  const toggleBackground = async (next: boolean) => {
    const prev = background;
    setBackground(next);
    window.localStorage.setItem(WATCH_BACKGROUND_KEY, next ? '1' : '0');
    if (!running) return;
    setBusy(true);
    const r = await invoke('watchlist.setBackground', { background: next }).catch(() => undefined);
    setBusy(false);
    if (r?.ok) {
      setState(r.data);
      if (typeof r.data.background === 'boolean') {
        setBackground(r.data.background);
        window.localStorage.setItem(WATCH_BACKGROUND_KEY, r.data.background ? '1' : '0');
      }
    } else {
      setBackground(prev);
      window.localStorage.setItem(WATCH_BACKGROUND_KEY, prev ? '1' : '0');
      setNote(r && !r.ok ? r.error.message : '재생 창 표시 방식을 바꾸지 못했습니다.');
    }
  };
  const check = async () => {
    setBusy(true); setNote('');
    const skip = [...new Set(accountKeys)].flatMap(a => [...readHidden(window.localStorage, a)]).slice(-2000);
    const r = await invoke('watchlist.plan', { skip }).catch(() => undefined);
    setBusy(false);
    if (!r) return setNote('확인하지 못했습니다. 다시 시도하세요.');
    if (!r.ok) return setNote(r.error.message);
    if (!r.data.steps.length) return setNote(r.data.problems.length ? `이어 볼 강의를 찾지 못했습니다. ${r.data.problems.map(p => `${p.courseTitle}: ${p.message}`).join(' / ')}` : '학습을 마치지 않은 온라인 강의가 없습니다.');
    setPlan(r.data);
  };
  const start = async () => {
    if (!plan) return;
    setBusy(true);
    const r = await invoke('watchlist.start', { planId: plan.planId, rate, background }).catch(() => undefined);
    setBusy(false); setPlan(undefined);
    if (!r) return setNote('시작하지 못했습니다. 다시 확인하세요.');
    if (!r.ok) return setNote(r.error.message);
    setNote(''); phase.current = r.data.phase; setState(r.data);
  };
  const stop = async () => {
    setBusy(true);
    const r = await invoke('watchlist.stop', {}).catch(() => undefined);
    setBusy(false);
    if (r?.ok) { phase.current = r.data.phase; setState(r.data); finished.current(); } else setNote(r && !r.ok ? r.error.message : '중지하지 못했습니다.');
  };

  const shown = state && state.phase !== 'idle' ? state : undefined;
  const now = shown?.steps.find(s => s.state === 'running');
  const toggle = <label className="subtle catch-up-watch-toggle">
    <input type="checkbox" role="switch" aria-label="백그라운드 재생" checked={background} disabled={busy} onChange={e => void toggleBackground(e.target.checked)} />
    <span>백그라운드 재생</span>
  </label>;
  return <div className="catch-up-watch">
    <div className="catch-up-head">
      <div><strong>온라인 강의 이어 보기</strong><small className="subtle">학습을 마치지 않은 강의를 LMS 공식 플레이어에서 차례로 재생합니다. 창을 띄우거나 백그라운드로 재생할 수 있습니다.</small></div>
      <div className="catch-up-watch-actions">
        {toggle}
        {running
          ? <button disabled={busy} onClick={() => void stop()}>이어 보기 중지</button>
          : <>
            <label className="subtle">배속 <select aria-label="이어 보기 배속" value={rate} disabled={busy} onChange={e => pick(Number(e.target.value) as WatchRate)}>{WATCH_RATES.map(r => <option key={r} value={r}>{`${r}배속`}</option>)}</select></label>
            <button disabled={busy} onClick={() => void check()}>{busy ? '확인 중…' : '이어 보기'}</button>
          </>}
      </div>
    </div>
    {shown ? <div className="catch-up-progress" role="status">
      <p>{shown.phase === 'running' ? (now ? `지금: ${now.title}${now.message ? ` · ${now.message}` : ''}` : '다음 강의를 준비하는 중…') : shown.phase === 'done' ? '모두 재생했습니다.' : shown.phase === 'cancelled' ? (shown.background ? '이어 보기를 중지하고 백그라운드 재생 창을 닫았습니다.' : '이어 보기를 중지했습니다. 지금 강의는 창에 그대로 있습니다.') : `멈췄습니다. ${shown.message ?? ''}`}</p>
      <ul><li>{watchProgress(shown.steps)}</li></ul>
      {running && <p className="meta">공식 플레이어 · {shown.background ? '숨김 창 · 음소거' : '창 표시'}</p>}
      <details><summary>{`강의별 상태 ${shown.steps.length}개`}</summary><ul className="catch-up-steps">{shown.steps.map((s, i) => <li key={i} className={`is-${s.state}`}>{watchLine(s)}</li>)}</ul></details>
    </div> : null}
    {note ? <p className="subtle" role="status">{note}</p> : null}
    <ConfirmDialog open={!!plan} title="온라인 강의를 이어서 볼까요?" approve="확인하고 시작" busy={busy} onCancel={() => setPlan(undefined)} onApprove={() => void start()}>
      <ul className="catch-up-plan">
        <li><strong>{`온라인 강의 ${plan?.steps.length ?? 0}개 · 최대 ${rate}배속 · ${background ? '백그라운드 재생' : '창 띄우기'}`}</strong>{background ? ' · 브라우저 창을 띄우지 않고 백그라운드(숨김 창·음소거)에서 한 강의씩 재생하고, 끝나면 다음 강의를 엽니다.' : ' · LMS 공식 플레이어 창에서 한 강의씩 재생하고, 끝나면 다음 강의를 엽니다. 소리가 납니다.'}</li>
        <li>화면 가림이나 자리비움으로 자동 일시 정지하지 않습니다. 실행 중에도 백그라운드 재생 토글로 창을 보이거나 숨길 수 있습니다.</li>
        <li>진도와 출석은 LMS 플레이어가 기록합니다. 앱은 건너뛰거나 진도를 따로 보내지 않으며, 배속은 플레이어가 제공하는 범위에서만 고릅니다.</li>
      </ul>
      <p className="subtle">{`대시보드에서 뺀 강의는 제외합니다. ${background ? '중지하거나 모든 강의가 끝나면 백그라운드 창을 닫습니다.' : '이어 보기 창을 닫거나 다른 페이지를 열면 멈춥니다.'}`}</p>
      {plan?.problems.length ? <details><summary>{`확인하지 못한 과목 ${plan.problems.length}개`}</summary><ul>{plan.problems.map((p, i) => <li key={i} className="subtle">{p.courseTitle}: {p.message}</li>)}</ul></details> : null}
      <details><summary>{`강의 보기 ${plan?.steps.length ?? 0}개`}</summary><ul className="catch-up-steps">{plan?.steps.map((s, i) => <li key={i}>{watchLine(s)}</li>)}</ul></details>
    </ConfirmDialog>
  </div>;
}
