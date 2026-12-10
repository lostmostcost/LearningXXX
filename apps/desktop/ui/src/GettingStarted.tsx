import { useCallback, useEffect, useState } from "react";
import type { ClaudeReadiness, CredentialStatus, SttStatus } from "@learningxxx/contracts";
import { invoke } from "./host-api.ts";
import { OPEN_SETTINGS_EVENT, OPEN_TIMETABLE_EVENT, REOPEN_EVENT, TIMETABLE_CONFIRMED_EVENT, allFinished, confirmTimetable, gettingStartedSteps, progressText, readDismissed, readTimetableConfirmed, writeDismissed, type Step } from "./getting-started.ts";

/**
 * The first thing a student who just installed the app sees on the dashboard:
 * the steps left before the app can work for them, each with the button that
 * does it. Hidden once everything is ready, or until settings brings it back
 * when the student chose "나중에 하기".
 */
export function GettingStarted({ courses, collecting, syncText, onCollect, timetable, accountKey }: { courses: number; collecting: boolean; syncText: string; onCollect: () => void; timetable?: { total: number; withTimes: number } | undefined; accountKey?: string | undefined }) {
  const [dismissed, setDismissed] = useState(() => readDismissed(window.localStorage));
  const [credentials, setCredentials] = useState<CredentialStatus>();
  const [claude, setClaude] = useState<ClaudeReadiness>();
  const [engine, setEngine] = useState<SttStatus>();
  const [busy, setBusy] = useState<string>();
  const [note, setNote] = useState("");
  const [confirmedFor, setConfirmedFor] = useState<string>();
  useEffect(() => { const done = () => setConfirmedFor(accountKey); window.addEventListener(TIMETABLE_CONFIRMED_EVENT, done); return () => window.removeEventListener(TIMETABLE_CONFIRMED_EVENT, done); }, [accountKey]);
  const timetableConfirmed = !!accountKey && (confirmedFor === accountKey || readTimetableConfirmed(window.localStorage, accountKey));

  const readClaude = useCallback(async (refresh: boolean) => {
    const r = await invoke("app.claudeStatus", { refresh }).catch(() => undefined);
    if (r?.ok) setClaude(r.data);
    else setClaude({ state: "failed", message: r && !r.ok ? r.error.message : "Claude Code 상태를 확인하지 못했습니다.", checkedAt: new Date().toISOString() });
  }, []);
  const readEngine = useCallback(async () => {
    const r = await invoke("stt.status", {}).catch(() => undefined);
    if (r?.ok) setEngine(r.data);
  }, []);

  useEffect(() => {
    if (dismissed) return;
    void invoke("credentials.status", {}).then(r => { if (r.ok) setCredentials(r.data); }).catch(() => undefined);
    void readClaude(false);
    void readEngine();
  }, [dismissed, readClaude, readEngine]);
  useEffect(() => {
    const reopen = () => { writeDismissed(window.localStorage, false); setDismissed(false); };
    window.addEventListener(REOPEN_EVENT, reopen);
    return () => window.removeEventListener(REOPEN_EVENT, reopen);
  }, []);
  // Coming back from Terminal: check Claude Code again without another click.
  useEffect(() => {
    if (dismissed || claude?.state === "ready") return;
    const back = () => void readClaude(true);
    window.addEventListener("focus", back);
    return () => window.removeEventListener("focus", back);
  }, [dismissed, claude?.state, readClaude]);
  useEffect(() => {
    if (dismissed || engine?.state !== "installing") return;
    const timer = setInterval(() => void readEngine(), 3000);
    return () => clearInterval(timer);
  }, [dismissed, engine?.state, readEngine]);
  // Credentials can change in settings while the card is open.
  useEffect(() => {
    if (dismissed || courses > 0) return;
    const timer = setInterval(() => void invoke("credentials.status", {}).then(r => { if (r.ok) setCredentials(r.data); }).catch(() => undefined), 5000);
    return () => clearInterval(timer);
  }, [dismissed, courses]);

  const steps = gettingStartedSteps({ courses, collecting, syncText, credentials, claude, engine, timetable, timetableConfirmed });
  if (dismissed || allFinished(steps)) return null;

  const act = async (key: string, work: () => Promise<void>) => {
    if (busy) return;
    setBusy(key); setNote("");
    try { await work(); } catch (error) { setNote(error instanceof Error ? error.message : "요청을 처리하지 못했습니다."); }
    finally { setBusy(undefined); }
  };
  const openTerminal = () => act("claude", async () => {
    const r = await invoke("app.claudeSetup", {});
    if (!r.ok) throw new Error(r.error.message);
    setNote("터미널을 열었습니다. 안내대로 마친 뒤 이 창으로 돌아오면 자동으로 다시 확인합니다.");
  });
  const recheck = () => act("recheck", async () => { setClaude(undefined); await readClaude(true); });
  const prepareEngine = (cancel: boolean) => act("engine", async () => {
    const r = cancel ? await invoke("stt.cancel", {}) : await invoke("stt.prepare", {});
    if (!r.ok) throw new Error(r.error.message);
    setEngine(r.data);
  });

  const actions = (step: Step) => {
    if (step.state === "done" || step.state === "skipped") return null;
    switch (step.id) {
      case "school": return <>
        <button className="primary-action" disabled={collecting} onClick={onCollect}>{collecting ? "가져오는 중…" : "과목 가져오기"}</button>
        <button disabled={!!busy} onClick={() => window.dispatchEvent(new Event(OPEN_SETTINGS_EVENT))}>자동 로그인 설정</button>
      </>;
      case "timetable": return courses > 0 && timetable ? <>
        <button className="primary-action" onClick={() => window.dispatchEvent(new Event(OPEN_TIMETABLE_EVENT))}>시간표 보기·고치기</button>
        <button disabled={!accountKey} onClick={() => { if (accountKey) confirmTimetable(accountKey); }}>맞아요</button>
      </> : null;
      case "claude": return <>
        {claude?.state === "not_installed" || claude?.state === "not_logged_in"
          ? <button className="primary-action" disabled={!!busy} onClick={() => void openTerminal()}>{claude.state === "not_installed" ? "터미널에서 설치·로그인" : "터미널에서 로그인"}</button>
          : null}
        <button disabled={!!busy || !claude} onClick={() => void recheck()}>{busy === "recheck" ? "확인 중…" : "다시 확인"}</button>
      </>;
      case "engine": return engine?.state === "installing"
        ? <button disabled={!!busy} onClick={() => void prepareEngine(true)}>준비 취소</button>
        : <button disabled={!!busy || !engine} onClick={() => void prepareEngine(false)}>{busy === "engine" ? "시작하는 중…" : "전사 엔진 준비"}</button>;
    }
  };

  return <section className="getting-started" aria-label="시작하기">
    <div className="getting-started-head">
      <div><strong>시작하기</strong><small className="subtle">{progressText(steps)} · 이 단계를 마치면 앱이 학기 일을 대신 처리할 수 있습니다.</small></div>
      <button onClick={() => { writeDismissed(window.localStorage, true); setDismissed(true); }}>나중에 하기</button>
    </div>
    <ol className="getting-started-steps">
      {steps.map(step => <li key={step.id} className={`is-${step.state}`} aria-label={`${step.title} · ${stateLabel(step)}`}>
        <span className="getting-started-mark" aria-hidden="true">{step.state === "done" ? "✓" : step.state === "skipped" ? "–" : ""}</span>
        <div>
          <strong>{step.title}{step.optional ? <small> 선택</small> : null}</strong>
          <p className="subtle">{step.detail}</p>
          <div className="getting-started-actions">{actions(step)}</div>
        </div>
      </li>)}
    </ol>
    {note ? <p className="subtle" role="status">{note}</p> : null}
  </section>;
}

function stateLabel(step: Step): string {
  return { done: "완료", todo: "할 일", working: "진행 중", blocked: "확인 필요", skipped: "해당 없음" }[step.state];
}
