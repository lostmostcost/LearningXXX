import { useCallback, useEffect, useRef, useState } from 'react';
import type { CatchUpPlan, CatchUpState } from '@learningxxx/contracts';
import { ConfirmDialog } from './ConfirmDialog.tsx';
import { invoke } from './host-api.ts';
import { readHidden } from './hidden-todos.ts';
import { currentStep, progressLines, stepLine, summarize } from './catch-up.ts';
import { WatchQueuePanel } from './WatchQueuePanel.tsx';

/**
 * WBS-119: one touch on the dashboard. The plan is read fresh from the LMS
 * and shown first; only after the student confirms it does the host record
 * views of unviewed materials, download lectures one by one and transcribe
 * them on this Mac. Lecture attendance is never recorded. The run goes on in
 * the host while the student moves around; this card follows it.
 */
export function CatchUpCard({ accountKeys, onFinished }: { accountKeys: readonly string[]; onFinished: () => void }) {
  const [plan, setPlan] = useState<CatchUpPlan>();
  const [state, setState] = useState<CatchUpState>();
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const finished = useRef(onFinished);
  finished.current = onFinished;
  const running = state?.phase === 'running';

  const phase = useRef<CatchUpState['phase'] | undefined>(undefined);
  const read = useCallback(async () => {
    const r = await invoke('catchup.status', {}).catch(() => undefined);
    if (!r?.ok) return;
    // The dashboard reads the LMS again once a run it watched has ended.
    if (phase.current === 'running' && r.data.phase !== 'running') finished.current();
    phase.current = r.data.phase;
    setState(r.data);
  }, []);
  useEffect(() => { void read(); }, [read]);
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void read(), 2000);
    return () => clearInterval(timer);
  }, [running, read]);

  const check = async () => {
    setBusy(true); setNote('');
    // Items the student took off the dashboard list stay as they are.
    const skip = [...new Set(accountKeys)].flatMap(a => [...readHidden(window.localStorage, a)]).slice(-2000);
    const r = await invoke('catchup.plan', { skip }).catch(() => undefined);
    setBusy(false);
    if (!r) return setNote('확인하지 못했습니다. 다시 시도하세요.');
    if (!r.ok) return setNote(r.error.message);
    if (!r.data.steps.length) return setNote(r.data.problems.length ? `처리할 항목을 찾지 못했습니다. ${r.data.problems.map(p => `${p.courseTitle}: ${p.message}`).join(' / ')}` : '밀린 자료와 전사할 강의가 없습니다.');
    setPlan(r.data);
  };
  const start = async () => {
    if (!plan) return;
    setBusy(true);
    const r = await invoke('catchup.start', { planId: plan.planId }).catch(() => undefined);
    setBusy(false); setPlan(undefined);
    if (!r) return setNote('시작하지 못했습니다. 다시 확인하세요.');
    if (!r.ok) return setNote(r.error.message);
    setNote(''); phase.current = r.data.phase; setState(r.data);
  };
  const cancel = async () => {
    setBusy(true);
    const r = await invoke('catchup.cancel', {}).catch(() => undefined);
    setBusy(false);
    if (r?.ok) { phase.current = r.data.phase; setState(r.data); finished.current(); } else setNote(r && !r.ok ? r.error.message : '중지하지 못했습니다.');
  };

  const sum = plan ? summarize(plan.steps) : undefined;
  const lectures = sum ? sum.transcribe.total : 0;
  const shown = state && state.phase !== 'idle' ? state : undefined;
  const now = shown ? currentStep(shown.steps) : undefined;
  const failures = shown?.steps.filter(s => s.state === 'failed') ?? [];
  return <section className="catch-up" aria-label="밀린 학습 한 번에 처리">
    <div className="catch-up-head">
      <div><strong>밀린 학습 한 번에 처리</strong><small className="subtle">대상을 먼저 확인하세요. 자료 열람은 LMS에 기록되고, 영상 받기와 전사는 이 Mac에서 진행됩니다.</small></div>
      {running
        ? <button disabled={busy} onClick={() => void cancel()}>중지</button>
        : <button className="primary-action" disabled={busy} onClick={() => void check()}>{busy ? '확인 중…' : '한 번에 처리'}</button>}
    </div>
    {shown ? <div className="catch-up-progress" role="status">
      <p>{shown.phase === 'running' ? (now ? `지금: ${now.title}${now.message ? ` · ${now.message}` : ''}` : '마무리하는 중…') : shown.phase === 'done' ? '모두 처리했습니다.' : shown.phase === 'cancelled' ? '중지했습니다. 이미 대기열에 들어간 전사는 계속됩니다.' : `중단했습니다. ${shown.message ?? ''}`}</p>
      <ul>{progressLines(shown.steps).map(line => <li key={line}>{line}</li>)}</ul>
      {shown.transcriptionPaused && shown.phase === 'running' ? <p className="subtle">전사가 일시 정지되어 있습니다. 녹음·전사 화면에서 다시 시작하세요.</p> : null}
      {failures.length && !running ? <p className="subtle">실패한 항목은 다시 “한 번에 처리”를 누르면 다시 시도합니다.</p> : null}
      <details><summary>{`항목별 상태 ${shown.steps.length}개`}</summary><ul className="catch-up-steps">{shown.steps.map((s, i) => <li key={i} className={`is-${s.state}`}>{stepLine(s)}</li>)}</ul></details>
    </div> : null}
    {note ? <p className="subtle" role="status">{note}</p> : null}
    <WatchQueuePanel accountKeys={accountKeys} onFinished={onFinished} />
    <ConfirmDialog open={!!plan} title="밀린 학습을 한 번에 처리할까요?" approve="확인하고 시작" busy={busy} onCancel={() => setPlan(undefined)} onApprove={() => void start()}>
      {sum ? <ul className="catch-up-plan">
        {sum.view.total ? <li><strong>{`자료 열람 기록 ${sum.view.total}개`}</strong> · LMS에 실제로 “열람”으로 남으며 되돌릴 수 없습니다. 한 번에 하나씩 기록합니다.</li> : null}
        {sum.download.total ? <li><strong>{`강의 영상 받기 ${sum.download.total}개`}</strong> · 하나씩 차례로 받습니다. 영상이 크면 디스크 공간과 시간이 많이 듭니다.</li> : null}
        {lectures ? <li><strong>{`강의 전사 ${lectures}개`}</strong> · 이 Mac에서 전사합니다(구독 사용 없음).{plan?.transcriptionPaused ? ' 일시 정지된 전사를 다시 시작합니다.' : ''}</li> : null}
      </ul> : null}
      <p className="subtle">강의 출석(시청)은 기록하지 않습니다. 대시보드에서 뺀 항목은 제외합니다. 진행 중 다른 화면으로 가도 계속되며, 언제든 중지할 수 있습니다.</p>
      {plan?.problems.length ? <details><summary>{`확인하지 못한 과목 ${plan.problems.length}개`}</summary><ul>{plan.problems.map((p, i) => <li key={i} className="subtle">{p.courseTitle}: {p.message}</li>)}</ul></details> : null}
      <details><summary>{`항목 보기 ${plan?.steps.length ?? 0}개`}</summary><ul className="catch-up-steps">{plan?.steps.map((s, i) => <li key={i}>{stepLine(s)}</li>)}</ul></details>
    </ConfirmDialog>
  </section>;
}
