import { qualifiedCourseTitle } from "@learningxxx/contracts";
import { CourseName } from './CourseName.tsx';
import { Details } from './Details.tsx';
import { useEffect, useRef, useState } from 'react';
import type { IpcResponse, PreparedAttachment, Session } from '@learningxxx/contracts';
import { invoke, onHostPush } from './host-api.ts';
import { MarkdownAnswer } from './MarkdownAnswer.tsx';
import { ChatOutputs } from './ChatOutputs.tsx';
import { Icon } from './StudyUI.tsx';
import type { SelectionRequest } from './selection.ts';
import { INTENT_LABEL } from './selection.ts';
import { chatMarkdown, commandItems, currentChatModel, MODE_LABEL, parseChatCommand } from './conversation-commands.ts';

type State = IpcResponse<'chat.state'>;
type Attachment = { id: string; name: string; text: string };
type Draft = { text: string; attachments: Attachment[] };
const emptyDraft = (): Draft => ({ text: '', attachments: [] });
/** `settings`: the notice offers to open that macOS Settings pane (WBS-080). */
type Note = { title: string; text: string; settings?: 'screen' | undefined };
type Rewind = { id: string; result: IpcResponse<'chat.rewind'> };
type Pane = 'sessions' | 'conversation' | 'board';

/** Session IDs are captured before every async action; switching views never retargets a send. */
export function RichChatPanel({ visible, courses, courseId, activeId, onActiveId, assignmentId, onAssignment, selectedAssets, selectionRequest, onSelectionUsed, viewing, screenLabel, fixed = false, blocked = false }: {
  visible: boolean; courses: readonly { id: string; title: string }[];
  courseId: string | undefined; activeId: string | undefined; onActiveId: (id: string) => void;
  assignmentId: string | undefined; onAssignment: () => void;
  selectedAssets: { id: string; name: string }[]; selectionRequest: SelectionRequest | undefined; onSelectionUsed: (id: string) => void;
  /** WBS-082: what is open in the viewer, sent with each message. */
  viewing?: { week?: string; title?: string; page?: number } | undefined;
  screenLabel?: string | undefined;
  fixed?: boolean; blocked?: boolean;
}) {
  const [sessions, setSessions] = useState<Session[]>([]);
  const [snapshot, setSnapshot] = useState<{ id: string; state: State }>();
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [notes, setNotes] = useState<Record<string, Note>>({});
  const [pending, setPending] = useState<{ sessionId: string; item: PreparedAttachment }>();
  const [rewind, setRewind] = useState<{ sessionId: string; item: Rewind }>();
  const [showArchived, setShowArchived] = useState(false);
  const [reconnect, setReconnect] = useState(0);
  const [pane, setPane] = useState<Pane>('conversation');
  const [commandIndex, setCommandIndex] = useState(0), [commandsHidden, setCommandsHidden] = useState(false);
  const [locked, setLocked] = useState<Set<string>>(new Set()), [creating, setCreating] = useState(false);
  const requests = useRef(new Map<string, { key: string; requestId: string }>());
  const [createError, setCreateError] = useState('');
  const locks = useRef(new Set<string>()), createLock = useRef(false), context = useRef({ courseId, activeId });
  context.current = { courseId, activeId };
  const input = useRef<HTMLTextAreaElement>(null), list = useRef<HTMLDivElement>(null), nearBottom = useRef(true);
  const commandMenu = useRef<HTMLDivElement>(null);
  const modelPicker = useRef<HTMLSelectElement>(null), effortPicker = useRef<HTMLSelectElement>(null), modePicker = useRef<HTMLSelectElement>(null);
  const sessionList = useRef<HTMLElement>(null);
  const active = sessions.find(s => s.appSessionId === activeId && !s.archivedAt &&
    (s.mode === 'independent' || courses.some(c => c.id === s.courseId)));
  const assignmentConversation = fixed || !!active?.assignmentChat;
  const activeCourse = courses.find(c => c.id === active?.courseId);
  const sameCourse = !!courseId && active?.courseId === courseId;
  const mayAddSelection = !!active && (sameCourse || active.mode === 'independent');
  const state = active && snapshot?.id === active.appSessionId ? snapshot.state : undefined;
  const draft = activeId ? drafts[activeId] ?? emptyDraft() : emptyDraft();
  const busy = !!activeId && locked.has(activeId);
  const note = activeId ? notes[activeId] : undefined;
  const items = commandItems(state?.commands ?? []);
  const commandMatch = /^\/([^\s]*)$/.exec(draft.text);
  const choices = commandMatch ? items.filter(c => c.name.startsWith(commandMatch[1]!.toLowerCase())) : [];
  const showCommands = !!state?.connected && !commandsHidden && choices.length > 0;
  useEffect(() => { if (showCommands) commandMenu.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' }); }, [showCommands, commandIndex, choices.length]);
  const setDraft = (id: string, fn: (old: Draft) => Draft) => setDrafts(old => ({ ...old, [id]: fn(old[id] ?? emptyDraft()) }));
  const tell = (id: string, title: string, text: string, settings?: Note['settings']) => setNotes(old => ({ ...old, [id]: { title, text, ...(settings ? { settings } : {}) } }));
  const accept = (id: string, value: State) => { if (context.current.activeId === id) setSnapshot({ id, state: value }); };
  const action = async (id: string, work: () => Promise<void>) => {
    if (locks.current.has(id)) return;
    locks.current.add(id); setLocked(new Set(locks.current));
    try { await work(); } catch { tell(id, '연결 오류', '요청을 완료하지 못했습니다. 전송 기록을 확인한 뒤 다시 시도하세요.'); }
    finally { locks.current.delete(id); setLocked(new Set(locks.current)); }
  };
  const listVersion = useRef(0);
  const reload = async () => {
    const version = ++listVersion.current;
    try {
      const r = await invoke('session.list', { includeArchived: true });
      if (version !== listVersion.current) return;
      if (r.ok) setSessions(r.data.sessions.filter(s => s.engine === 'chat'));
      else setCreateError(r.error.message);
    } catch {
      if (version === listVersion.current) setCreateError('대화 목록을 불러오지 못했습니다.');
    }
  };
  useEffect(() => { if (visible) { setPane('conversation'); void reload(); } }, [visible]);
  useEffect(() => { if (visible && assignmentId) void reload(); }, [assignmentId, visible]);
  useEffect(() => onHostPush(push => {
    if (push.kind !== 'chat.title') return;
    setSessions(old => old.map(s => {
      if (s.appSessionId !== push.appSessionId || !s.awaitingTitle) return s;
      const { awaitingTitle: _, ...saved } = s;
      return { ...saved, title: push.title };
    }));
    void reload();
  }), []);
  useEffect(() => {
    let alive = true, timer: ReturnType<typeof setTimeout>;
    nearBottom.current = true;
    if (!active || !visible) return;
    const id = active.appSessionId;
    const disconnected = (message: string) => {
      setSnapshot(old => old?.id === id ? { ...old, state: { ...old.state, connected: false, busy: false, permissions: [] } } : old);
      tell(id, '연결할 수 없습니다', message);
    };
    const poll = async (open: boolean) => {
      try {
        const r = await invoke(open ? 'chat.open' : 'chat.state', { appSessionId: id });
        if (!alive) return;
        if (r.ok) { accept(id, r.data); timer = setTimeout(() => void poll(false), r.data.busy ? 120 : 600); }
        else disconnected(r.error.message);
      } catch { if (alive) disconnected('다시 연결을 눌러주세요. 보낸 작업은 자동 재전송하지 않습니다.'); }
    };
    void poll(true); return () => { alive = false; clearTimeout(timer); };
  }, [active?.appSessionId, visible, reconnect]);
  useEffect(() => { if (visible && nearBottom.current && list.current) list.current.scrollTop = list.current.scrollHeight; }, [state?.messages, state?.permissions, note, visible, pane]);
  useEffect(() => { setCommandIndex(0); setCommandsHidden(false); }, [draft.text, activeId]);
  const create = async (targetCourse?: string) => {
    if (createLock.current) return;
    createLock.current = true; setCreating(true); const origin = { ...context.current };
    try {
      setCreateError('');
      const r = await invoke('session.create', targetCourse ? { mode: 'course', engine: 'chat', courseId: targetCourse } : { mode: 'independent', engine: 'chat' });
      if (r.ok) {
        await reload();
        if (context.current.activeId === origin.activeId && context.current.courseId === origin.courseId) {
          onActiveId(r.data.session.appSessionId);
          setPane('conversation');
        }
      }
      else setCreateError(r.error.message);
    } catch { setCreateError('새 대화를 만들지 못했습니다. 다시 시도하세요.'); } finally { createLock.current = false; setCreating(false); }
  };
  const configure = (change: { model?: string; effort?: string; mode?: string }) => {
    if (!activeId) return;
    const id = activeId;
    void action(id, async () => {
      const r = await invoke('chat.configure', { appSessionId: id, ...change });
      if (r.ok) accept(id, r.data); else tell(id, '설정을 바꾸지 못했습니다', r.error.message);
    });
  };
  const attach = async (kind: 'local' | 'capture' | 'asset', assetId?: string) => {
    if (!activeId || pending || (kind === 'asset' && (!sameCourse || !assetId))) return;
    const id = activeId;
    await action(id, async () => {
      if (kind === 'capture') {
        const r = await invoke('captures.start', { appSessionId: id });
        if (r.ok && r.data.capture) setPending({ sessionId: id, item: r.data.capture.attachment });
        else if (!r.ok) tell(id, '캡처 실패', r.error.message, r.error.code === 'CAPTURE_PERMISSION_DENIED' ? 'screen' : undefined);
      } else {
        const r = kind === 'asset' && courseId && assetId ? await invoke('attachments.prepareAsset', { appSessionId: id, courseId, assetId }) : await invoke('attachments.chooseLocal', { appSessionId: id });
        if (r.ok && r.data.attachment) setPending({ sessionId: id, item: r.data.attachment });
        else if (!r.ok) tell(id, '첨부 실패', r.error.message);
      }
    });
  };
  const send = async () => {
    if (!activeId || !state?.connected || busy || blocked) return;
    const id = activeId, content = { ...draft, attachments: [...draft.attachments] }, command = parseChatCommand(content.text);
    if (pending && command?.name !== 'stop') return;
    if (!content.text.trim() && !content.attachments.length) return;
    if (state.busy && command?.name !== 'stop') return;
    if (command && content.attachments.length) return tell(id, '첨부가 남아 있습니다', '명령을 실행하기 전에 첨부를 전송하거나 제거하세요.');
    await action(id, async () => {
      const clear = () => setDraft(id, old => ({ ...old, text: old.text === content.text ? '' : old.text }));
      if (command) {
        const item = items.find(c => c.name === command.name);
        if (!item || !item.available) { tell(id, `/${command.name}`, '이 명령은 현재 채팅 연결에서 제공되지 않습니다. 고급 터미널에서 사용할 수 있습니다.'); return; }
        if (assignmentConversation && item.action === 'new') return tell(id, '과제 전용 대화', '새 과제 대화는 수업의 초안 화면에서 시작할 수 있습니다.');
        if (['model', 'effort', 'mode', 'plan'].includes(item.action)) {
          if (!command.args && item.action !== 'plan') { const picker = ({ model: modelPicker, effort: effortPicker, mode: modePicker }[item.action])?.current; const settings = picker?.closest('details'); if (settings) settings.open = true; picker?.focus(); clear(); return; }
          const change = item.action === 'plan' ? { mode: /^(off|default|normal)$/i.test(command.args) ? 'default' : 'plan' } : item.action === 'model' ? { model: command.args } : item.action === 'effort' ? { effort: command.args.toLowerCase() } : { mode: ({ normal: 'default', edit: 'acceptEdits', off: 'default' } as Record<string, string>)[command.args] ?? command.args };
          const r = await invoke('chat.configure', { appSessionId: id, ...change });
          if (!r.ok) return tell(id, '설정 변경 실패', r.error.message);
          accept(id, r.data);
          if (item.action === 'plan' && command.args && !/^(on|off|mode|plan|default|normal)$/i.test(command.args)) {
            const key = JSON.stringify(content);
            if (requests.current.get(id)?.key !== key) requests.current.set(id, { key, requestId: crypto.randomUUID() });
            const next = await invoke('chat.send', { appSessionId: id, text: command.args, requestId: requests.current.get(id)!.requestId });
            if (!next.ok) return tell(id, '계획 요청 실패', next.error.message);
            requests.current.delete(id); accept(id, next.data);
          }
          clear();
          return;
        }
        if (item.action === 'new') { if (state.busy) return; await create(active?.courseId); clear(); return; }
        if (item.action === 'resume') { setPane('sessions'); requestAnimationFrame(() => sessionList.current?.focus()); clear(); return; }
        if (item.action === 'rename') {
          if (!command.args) return tell(id, '대화 이름', '/rename 뒤에 새 이름을 입력하세요.');
          const r = await invoke('session.rename', { appSessionId: id, title: command.args });
          if (!r.ok) return tell(id, '이름 변경 실패', r.error.message);
          await reload(); clear(); return;
        }
        if (['context', 'cost', 'usage', 'mcp', 'skills'].includes(item.action)) {
          const r = await invoke('chat.info', { appSessionId: id, kind: item.action as 'context' });
          if (!r.ok) return tell(id, item.label, r.error.message);
          tell(id, item.label, r.data.text); clear(); return;
        }
        if (item.action === 'help') { tell(id, '명령 안내', items.map(c => `- **/${c.name}** · ${c.label}${c.available ? '' : ' · 고급 터미널'}\n  ${c.description}`).join('\n')); clear(); return; }
        if (item.action === 'status') { tell(id, '현재 연결', `${state.connected ? '연결됨' : '연결 끊김'} · ${state.model || '기본 모델'} · ${state.effort} · ${MODE_LABEL[state.mode] ?? state.mode}\n일반 Claude Code 환경 · 전역 설정·기억 사용 · 격리 없음`); clear(); return; }
        if (item.action === 'copy') { await navigator.clipboard.writeText([...state.messages].reverse().find(m => m.role === 'assistant')?.text ?? ''); tell(id, '복사됨', '마지막 답변을 Markdown으로 복사했습니다.'); clear(); return; }
        if (item.action === 'export') { const url = URL.createObjectURL(new Blob([chatMarkdown(state.messages)], { type: 'text/markdown;charset=utf-8' })); const a = document.createElement('a'); a.href = url; a.download = 'YOLO-UNIV-chat.md'; a.click(); setTimeout(() => URL.revokeObjectURL(url), 1000); clear(); return; }
        if (item.action === 'rewind') { const message = [...state.messages].reverse().find(m => m.role === 'user'); if (!message) return tell(id, '복구할 체크포인트가 없습니다', '파일 작업을 요청한 메시지부터 사용할 수 있습니다.'); const r = await invoke('chat.rewind', { appSessionId: id, messageId: message.id, preview: true }); if (r.ok) { setRewind({ sessionId: id, item: { id: message.id, result: r.data } }); clear(); } else tell(id, '파일 복구', r.error.message); return; }
        if (item.action === 'stop') { const r = await invoke('chat.interrupt', { appSessionId: id }); if (r.ok) { accept(id, r.data); clear(); } else tell(id, '중지 실패', r.error.message); return; }
        content.text = `/${item.vendorName ?? item.name}${command.args ? ' ' + command.args : ''}`;
      }
      const key = JSON.stringify(content);
      if (requests.current.get(id)?.key !== key) requests.current.set(id, { key, requestId: crypto.randomUUID() });
      const r = await invoke('chat.send', { appSessionId: id, requestId: requests.current.get(id)!.requestId, text: [content.text, ...content.attachments.map(a => a.text)].filter(Boolean).join('\n\n'), ...(sameCourse && viewing ? { viewing } : {}) });
      if (r.ok) { requests.current.delete(id); accept(id, r.data); setDraft(id, old => ({ text: old.text === draft.text ? '' : old.text, attachments: old.attachments.filter(a => !content.attachments.some(b => b.id === a.id)) })); nearBottom.current = true; }
      else tell(id, '전송 실패', r.error.message);
    });
  };
  const currentModel = currentChatModel(state);
  const disabled = blocked || busy || !!state?.busy || !state?.connected;
  const sessionGroup = (groupCourse?: string) => sessions.filter(s =>
    s.appSessionId !== assignmentId && (!s.archivedAt || showArchived) &&
    (groupCourse ? s.courseId === groupCourse : s.mode === 'independent'));
  const pickSession = async (session: Session) => {
    setCreateError('');
    try {
      if (session.archivedAt) {
        const r = await invoke('session.archive', { appSessionId: session.appSessionId, archived: false });
        if (!r.ok) { setCreateError(r.error.message); return; }
        await reload();
      }
      onActiveId(session.appSessionId);
      setPane('conversation');
    } catch { setCreateError('대화를 열지 못했습니다. 다시 시도하세요.'); }
  };
  const sessionRows = (groupCourse?: string) => sessionGroup(groupCourse).map(s =>
    <button key={s.appSessionId} className="chat-session-row" type="button" aria-current={s.appSessionId === activeId ? 'true' : undefined}
      aria-label={s.archivedAt ? `${s.title} · 보관됨` : s.title} title={s.title} onClick={() => void pickSession(s)}>
      <span>{s.title}</span>{s.archivedAt ? <small>보관됨</small> : s.assignmentChat ? <small>과제</small> : null}
    </button>);

  return <div className="chat-desk" data-pane={pane}>
    <nav className="chat-pane-switch" aria-label="채팅 화면 전환">
      {([['sessions', '대화 목록'], ['conversation', '채팅'], ['board', '결과물']] as const).map(([id, label]) =>
        <button key={id} type="button" aria-pressed={pane === id} onClick={() => setPane(id)}>{label}</button>)}
    </nav>
    <aside className="chat-sessions" aria-labelledby="chat-sessions-label" tabIndex={-1} data-chat-focus ref={sessionList}>
      <header className="chat-column-head"><h2 id="chat-sessions-label">대화 목록</h2>
        <button type="button" aria-label="보관한 대화 포함" aria-pressed={showArchived} title="보관한 대화 포함"
          onClick={() => setShowArchived(value => !value)}><Icon name="archive" /></button>
      </header>
      <div className="chat-session-groups">
        {assignmentId ? <button className="chat-session-row assignment-session" aria-current={fixed ? 'true' : undefined}
          onClick={() => { onAssignment(); setPane('conversation'); }}>과제 전용 대화</button> : null}
        {courses.map(course => <div className="chat-session-group" key={course.id}>
          <div className="chat-group-label">
            <h3><CourseName title={course.title} /></h3>
            <button type="button" disabled={creating} aria-label={`${qualifiedCourseTitle(course.title)} 새 대화`} title="새 과목 대화"
              onClick={() => void create(course.id)}><Icon name="plus" /></button>
          </div>
          {sessionRows(course.id)}
        </div>)}
        <div className="chat-session-group">
          <div className="chat-group-label"><h3>일반 대화</h3>
            <button type="button" disabled={creating} aria-label="새 일반 대화" title="새 일반 대화" onClick={() => void create()}><Icon name="plus" /></button>
          </div>
          {sessionRows()}
        </div>
      </div>
    </aside>
    <section className="rich-chat" aria-label="Claude Code 채팅" tabIndex={-1} data-chat-focus>
      <header className="chat-conversation-head">
        <div>
          <div className="chat-target">{activeCourse ? qualifiedCourseTitle(activeCourse.title) : active ? '일반 대화' : 'Claude Code'}{assignmentConversation ? ' · 과제 전용' : ''}</div>
          <h2>{active?.title ?? (fixed ? '과제 대화 준비 중…' : '채팅')}</h2>
        </div>
        {active && !assignmentConversation ? <button title="대화 보관" aria-label="대화 보관" disabled={busy || !!state?.busy} onClick={() => {
          const id = active.appSessionId;
          void action(id, async () => {
            const r = await invoke('session.archive', { appSessionId: id, archived: true });
            if (r.ok) { await reload(); if (context.current.activeId === id) onActiveId(''); }
            else tell(id, '보관 실패', r.error.message);
          });
        }}><Icon name="archive" /></button> : null}
      </header>
    {screenLabel ? <div className="chat-screen-context" aria-label="채팅 화면 문맥"><span>현재 화면 · {screenLabel}</span></div> : null}
    {<>
      <div className="conversation-scroll" ref={list} onScroll={() => { if (list.current) nearBottom.current = list.current.scrollHeight - list.current.scrollTop - list.current.clientHeight < 80; }} role="log" aria-label="대화 기록">
        {!state?.messages.length ? <div className="chat-welcome"><span className="chat-welcome-icon"><Icon name="chat" /></span><h3>{fixed ? '과제를 함께 다듬어요' : '어떤 작업을 시작할까요?'}</h3><p>{fixed ? '이 과목의 주차 자료를 참고해 작성한 초안은 수업의 과제 화면에서 확인할 수 있습니다.' : '수업 내용을 묻거나, 결과물로 남길 작업을 요청해 보세요.'}</p>{!active && !fixed ? <button onClick={() => void create(courseId)} disabled={creating}>대화 시작</button> : null}</div> : null}
        {state?.messages.map(m => <article key={m.id} className={`conversation-message ${m.role}`}><div className="message-author">{m.role === 'user' ? '나' : m.role === 'assistant' ? 'Claude' : 'Claude Code'}</div>{m.text ? <MarkdownAnswer text={m.text} /> : null}{m.tools.map(t => <details className="tool-card" key={t.id}><summary><Icon name="code" /><span>{t.name}</span><Icon name="chevron" /></summary><pre>{t.input}</pre></details>)}</article>)}
        {state?.permissions.map(p => <PermissionCard key={p.id} permission={p} disabled={busy} onAnswer={(allow, answers) => { if (!activeId) return; const id = activeId; void action(id, async () => { const r = await invoke('chat.answer', { appSessionId: id, permissionId: p.id, allow, ...(answers ? { answers } : {}) }); if (r.ok) accept(id, r.data); else tell(id, '확인 요청', r.error.message); }); }} />)}
        {state?.busy ? <div className="working-status" role="status"><span />{state.permissions.length ? '확인을 기다리고 있어요' : 'Claude가 작업하고 있어요'}</div> : null}
        {note ? <aside className="chat-info"><button title="안내 닫기" aria-label="안내 닫기" onClick={() => setNotes(old => { const next = { ...old }; delete next[activeId!]; return next; })}>×</button><strong>{note.title}</strong><MarkdownAnswer text={note.text} />{note.settings ? <button onClick={() => void invoke('app.openSettings', { pane: note.settings! })}>시스템 설정 열기</button> : null}</aside> : null}
        {state?.error ? <p className="chat-error" role="alert">{state.error}</p> : null}
        {active && !state?.connected ? <button disabled={busy} onClick={() => {
          setNotes(old => { const next = { ...old }; delete next[active.appSessionId]; return next; });
          setReconnect(value => value + 1);
        }}><Icon name="refresh" /> 다시 연결</button> : null}
      </div>
      {selectionRequest ? <div className="chat-selection"><span>{INTENT_LABEL[selectionRequest.intent]} · {selectionRequest.selection.page}쪽</span><button disabled={!mayAddSelection} title="선택 문장을 입력창에 추가" onClick={() => { if (!activeId || !mayAddSelection) return; const r = selectionRequest; setDraft(activeId, d => ({ ...d, text: `${d.text}${d.text ? '\n\n' : ''}${INTENT_LABEL[r.intent]} · ${r.selection.page}쪽 선택 문장\n${r.selection.text}` })); onSelectionUsed(r.id); input.current?.focus(); }}>추가</button><button onClick={() => onSelectionUsed(selectionRequest.id)}>취소</button>{!mayAddSelection ? <small>현재 과목의 대화 또는 일반 대화를 선택하세요.</small> : null}</div> : null}
      {pending && pending.sessionId === activeId ? <div className="attachment-confirm"><strong>{pending.item.name}</strong><small>읽기 전용 전달 사본을 준비합니다. 전송은 별도입니다.</small><button disabled={busy} onClick={() => { const p = pending; void action(p.sessionId, async () => { const confirm = await invoke('attachments.confirm', { appSessionId: p.sessionId, attachmentId: p.item.id }); if (!confirm.ok) return tell(p.sessionId, '첨부 실패', confirm.error.message); const r = await invoke('terminal.stage', { appSessionId: p.sessionId, attachmentId: p.item.id }); if (!r.ok) return tell(p.sessionId, '첨부 실패', r.error.message); setDraft(p.sessionId, d => ({ ...d, attachments: [...d.attachments, { id: p.item.id, name: p.item.name, text: r.data.text }] })); setPending(undefined); }); }}>첨부 확인</button><button disabled={busy} onClick={() => { const p = pending; void action(p.sessionId, async () => { const r = await invoke('attachments.remove', { appSessionId: p.sessionId, attachmentId: p.item.id }); if (r.ok) setPending(undefined); else tell(p.sessionId, '첨부 취소 실패', r.error.message); }); }}>취소</button></div> : null}
      {rewind && rewind.sessionId === activeId ? <div className="attachment-confirm"><strong>파일 복구 미리보기</strong><pre>{rewind.item.result.error ?? ((rewind.item.result.filesChanged ?? []).join('\n') || '변경할 파일이 없습니다.')}</pre><small>체크포인트에 기록된 파일만 복구합니다. 새로 만든 파일은 삭제됩니다. Bash·외부 변경과 대화 기록은 복구하지 않습니다.</small><button disabled={busy || !rewind.item.result.canRewind || !rewind.item.result.filesChanged?.length} onClick={() => { const target = rewind; void action(target.sessionId, async () => { const r = await invoke('chat.rewind', { appSessionId: target.sessionId, messageId: target.item.id, preview: false }); if (r.ok) { tell(target.sessionId, '파일 복구', r.data.canRewind ? `엔진이 파일 복구를 완료했습니다.${r.data.skippedLinks ? ' 안전하게 복구할 수 없어 제외한 파일: ' + r.data.skippedLinks + '개' : ''}` : r.data.error ?? '복구하지 못했습니다.'); setRewind(undefined); } else tell(target.sessionId, '복구 실패', r.error.message); }); }}>이 파일 복구</button><button onClick={() => setRewind(undefined)}>취소</button></div> : null}
      {activeId ? <div className="rich-composer"><div className="composer">
        {showCommands ? <div ref={commandMenu} id="chat-command-menu" className="command-menu" role="listbox" aria-label="Claude Code 명령">{choices.map((c, i) => <button id={`chat-command-${i}`} key={c.name} type="button" role="option" aria-selected={i === commandIndex} onMouseDown={e => e.preventDefault()} onClick={() => { setDraft(activeId, d => ({ ...d, text: '/' + c.name + ' ' })); input.current?.focus(); }}><strong>/{c.name} <em>{c.label}</em></strong><span>{c.available ? c.description : '고급 터미널에서 사용'}</span></button>)}</div> : null}
        {draft.attachments.length ? <div className="attachment-chips">{draft.attachments.map(a => <span key={a.id}><Icon name="book" />{a.name}<button title="입력에서 첨부 제거" aria-label="입력에서 첨부 제거" onClick={() => setDraft(activeId, d => ({ ...d, attachments: d.attachments.filter(x => x.id !== a.id) }))}>×</button></span>)}</div> : null}
        <textarea ref={input} value={draft.text} disabled={!state?.connected || blocked} maxLength={90000} aria-label="Claude에게 메시지" aria-controls={showCommands ? "chat-command-menu" : undefined} aria-activedescendant={showCommands ? `chat-command-${Math.min(commandIndex, choices.length - 1)}` : undefined} placeholder={blocked ? '초안 생성 완료 후 수정할 수 있습니다.' : fixed ? '과제 초안을 어떻게 수정할까요?' : '무엇이든 물어보세요. / 명령'} onChange={e => setDraft(activeId, d => ({ ...d, text: e.target.value }))} onKeyDown={e => {
          if (e.nativeEvent.isComposing) return;
          if (e.key === 'Escape') { setCommandsHidden(true); return; }
          if (showCommands && ['ArrowDown', 'ArrowUp', 'Tab', 'Enter'].includes(e.key)) { e.preventDefault(); if (e.key === 'ArrowDown' || e.key === 'ArrowUp') setCommandIndex(i => (i + (e.key === 'ArrowDown' ? 1 : -1) + choices.length) % choices.length); else { setDraft(activeId, d => ({ ...d, text: '/' + choices[Math.min(commandIndex, choices.length - 1)]!.name + ' ' })); } return; }
          if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send(); }
        }} />
        <div className="composer-actions"><button disabled={busy || !!pending} aria-label="파일 첨부" title="파일 첨부" onClick={() => void attach('local')}><Icon name="plus" /></button><button disabled={busy || !!pending} aria-label="화면 캡처" title="화면 캡처" onClick={() => void attach('capture')}><Icon name="capture" /></button>{sameCourse && selectedAssets.map(a => <button key={a.id} disabled={busy || !!pending} title={`자료 첨부: ${a.name}`} aria-label={`자료 첨부: ${a.name}`} onClick={() => void attach('asset', a.id)}><Icon name="book" /></button>)}<span className="composer-spacer" />{state?.busy ? <button disabled={busy} className="send-button" aria-label="응답 중지" title="응답 중지" onClick={() => { const id = activeId; void action(id, async () => { const r = await invoke('chat.interrupt', { appSessionId: id }); if (r.ok) accept(id, r.data); else tell(id, '중지 실패', r.error.message); }); }}><Icon name="stop" /></button> : <button className="send-button" disabled={blocked || busy || !state?.connected || !!pending || !draft.text.trim() && !draft.attachments.length} aria-label="메시지 전송" title="메시지 전송" onClick={() => void send()}><Icon name="send" /></button>}</div>
      </div><Details title={<>대화 설정 <small>{MODE_LABEL[state?.mode ?? "default"]}</small></>} className="chat-settings"><div className="chat-controls"><select ref={modelPicker} aria-label="모델" title="/model" disabled={disabled} value={currentModel?.value ?? ''} onChange={e => configure({ model: e.target.value })}><option value="" disabled>기본 모델</option>{state?.models.map(m => <option key={m.value} value={m.value}>{m.displayName}</option>)}</select><select ref={effortPicker} aria-label="추론 강도" title="/effort · 다음 요청부터" disabled={disabled || !currentModel} value={state?.effort ?? 'default'} onChange={e => configure({ effort: e.target.value })}><option value="default">기본 강도</option>{currentModel?.supportedEffortLevels?.map(l => <option key={l} value={l}>{l}</option>)}</select><select ref={modePicker} aria-label="실행 모드" title="/plan · /permissions" disabled={disabled} value={state?.mode ?? 'default'} onChange={e => configure({ mode: e.target.value })}>{Object.entries(MODE_LABEL).filter(([key]) => key !== 'auto' || currentModel?.supportsAutoMode).map(([key, label]) => <option key={key} value={key}>{label}</option>)}</select></div></Details><div className="chat-environment" title="Claude Code 구독 로그인 · 전역 설정을 사용하는 일반 환경">일반 환경{state?.mode === 'acceptEdits' ? ' · 파일 편집 자동 승인' : state?.mode === 'auto' ? ' · 자동 판단: 위험한 작업은 Claude Code가 묻거나 막음' : ''}</div></div> : null}
    </>}
    </section>
    <aside className="chat-board" aria-label="결과물 보드" tabIndex={-1} data-chat-focus>
      <ChatOutputs key={active?.appSessionId ?? 'empty'} appSessionId={active?.appSessionId} busy={!!state?.busy} />
    </aside>
    {createError ? <div className="chat-desk-error" role="alert"><span>{createError}</span>
      <button type="button" onClick={() => { setCreateError(''); void reload(); }}>목록 새로 고침</button>
    </div> : null}
  </div>;
}

function PermissionCard({ permission, disabled, onAnswer }: { permission: State['permissions'][number]; disabled: boolean; onAnswer: (allow: boolean, answers?: Record<string, string>) => void }) {
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const questions = permission.tool === 'AskUserQuestion' && Array.isArray(permission.input.questions) ? permission.input.questions.filter((q): q is { question: string; options?: { label: string; description?: string }[]; multiSelect?: boolean } => !!q && typeof q === 'object' && typeof q.question === 'string').map(q => ({ ...q, options: Array.isArray(q.options) ? q.options.filter(o => !!o && typeof o.label === 'string').map(o => ({ label: o.label, description: typeof o.description === 'string' ? o.description : '' })) : [] })) : [];
  return <section className="permission-card"><strong>{questions.length ? 'Claude의 질문' : '실행 확인'} · {permission.tool}</strong>{questions.length ? questions.map((q, i) => <label key={i}><span>{q.question}</span>{q.options?.filter(o => typeof o.label === 'string').map(o => <button key={o.label} type="button" disabled={disabled} title={o.description} aria-pressed={(answers[q.question] ?? '').split(', ').includes(o.label)} onClick={() => setAnswers(old => { const selected = (old[q.question] ?? '').split(', ').filter(Boolean); return { ...old, [q.question]: q.multiSelect ? (selected.includes(o.label) ? selected.filter(x => x !== o.label) : [...selected, o.label]).join(', ') : o.label }; })}>{o.label}</button>)}<input value={answers[q.question] ?? ''} placeholder="직접 입력" onChange={e => setAnswers(old => ({ ...old, [q.question]: e.target.value }))} /></label>) : <pre>{JSON.stringify(permission.input, null, 2)}</pre>}<div><button disabled={disabled} onClick={() => onAnswer(false)}>거부</button><button disabled={disabled || questions.some(q => !answers[q.question]?.trim())} onClick={() => onAnswer(true, questions.length ? answers : undefined)}>{questions.length ? '답변 보내기' : '이번 요청 허용'}</button></div></section>;
}
