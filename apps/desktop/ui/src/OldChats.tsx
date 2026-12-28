import { useEffect, useRef, useState } from 'react';
import type { ChatOutput, IpcResponse, OldChat } from '@learningxxx/contracts';
import { qualifiedCourseTitle } from '@learningxxx/contracts';
import { outputSize, outputTime } from './files.ts';
import { invoke } from './host-api.ts';
import { MarkdownAnswer } from './MarkdownAnswer.tsx';

/**
 * Conversations from when the app had its own chat, and the files they made.
 * Read only, and nothing is shown to a student who never used that chat.
 */
export function OldChats() {
  const [chats, setChats] = useState<OldChat[]>([]);
  const [chosen, setChosen] = useState<string>();
  const [opened, setOpened] = useState<{ id: string } & IpcResponse<'chats.read'>>();
  const [file, setFile] = useState<{ name: string; text: string }>();
  const [error, setError] = useState('');
  const dialog = useRef<HTMLDialogElement>(null), latest = useRef(0);

  useEffect(() => {
    let alive = true;
    void invoke('chats.list', {}).then(r => { if (alive && r.ok) setChats(r.data.chats); }).catch(() => undefined);
    return () => { alive = false; };
  }, []);
  const open = async (id: string) => {
    const version = ++latest.current;
    setChosen(id); setOpened(undefined); setFile(undefined); setError('');
    const r = await invoke('chats.read', { id }).catch(() => undefined);
    if (version !== latest.current) return;
    if (r?.ok) setOpened({ id, ...r.data }); else setError(r?.error.message ?? '대화를 읽지 못했습니다. 다시 눌러 주세요.');
  };
  const view = async (id: string, item: ChatOutput) => {
    const version = ++latest.current;
    const r = await invoke('chats.readFile', { id, fileId: item.id }).catch(() => undefined);
    if (version !== latest.current) return;
    if (r?.ok) { setFile({ name: item.name, text: r.data.text }); setError(''); } else setError(r?.error.message ?? '파일을 읽지 못했습니다. 다시 눌러 주세요.');
  };
  const show = async (id: string, item: ChatOutput, how: 'open' | 'reveal') => {
    const r = await invoke('chats.showFile', { id, fileId: item.id, how }).catch(() => undefined);
    setError(r?.ok ? '' : r?.error.message ?? '파일을 열지 못했습니다. 다시 눌러 주세요.');
  };
  if (!chats.length) return null;

  return <section className="old-chats-entry">
    <h3>앱에서 하던 대화</h3>
    <p className="meta">예전 버전의 앱에서 Claude와 나눈 대화 {chats.length}개와 그때 만든 파일을 읽을 수 있습니다. 새 대화는 내 Claude Code에서 합니다.</p>
    <button type="button" onClick={() => { dialog.current?.showModal(); if (!chosen) void open(chats[0]!.id); }}>전에 하던 대화 보기</button>
    <dialog ref={dialog} className="old-chats" aria-label="앱에서 하던 대화">
      <header><h2>앱에서 하던 대화</h2><button type="button" onClick={() => dialog.current?.close()}>대화 닫기</button></header>
      <nav aria-label="대화 목록">{chats.map(c => <button type="button" key={c.id} aria-current={c.id === chosen ? 'true' : undefined} onClick={() => void open(c.id)}>
        <span>{c.title}</span><small className="meta">{c.courseTitle ? qualifiedCourseTitle(c.courseTitle) : '일반 대화'} · {outputTime(c.lastUsedAt)}</small>
      </button>)}</nav>
      <div className="old-chats-body">
        {error ? <p role="alert">{error}</p> : null}
        {!opened && !error ? <p className="meta" role="status">불러오는 중…</p> : null}
        {opened?.files.length ? <section aria-label="이 대화가 만든 파일">
          <h3>만든 파일</h3>
          <ul>{opened.files.map(f => <li key={f.id}>
            <span title={f.location}>{f.name}<small className="meta">{outputSize(f.bytes)} · {outputTime(f.modifiedAt)}</small></span>
            <span className="old-chats-actions">
              {f.kind === 'text' ? <button type="button" onClick={() => void view(opened.id, f)}>미리보기</button> : null}
              {f.openable ? <button type="button" onClick={() => void show(opened.id, f, 'open')}>열기</button> : null}
              <button type="button" onClick={() => void show(opened.id, f, 'reveal')}>Finder</button>
            </span>
          </li>)}</ul>
          <p className="meta">폴더 · {opened.folder}</p>
          {file ? <div className="old-chats-file"><p><strong>{file.name}</strong> <button type="button" onClick={() => setFile(undefined)}>미리보기 닫기</button></p>
            {/\.(md|markdown)$/i.test(file.name) ? <MarkdownAnswer text={file.text} /> : <pre>{file.text}</pre>}</div> : null}
        </section> : null}
        {opened?.messages.map((m, i) => <article key={i} className={`old-chats-${m.role}`}><h3>{m.role === 'user' ? '나' : 'Claude'}</h3>
          {m.role === 'user' ? <p>{m.text}</p> : <MarkdownAnswer text={m.text} />}</article>)}
        {opened && !opened.messages.length ? <p className="meta">이 대화의 글은 남아 있지 않습니다.</p> : null}
      </div>
    </dialog>
  </section>;
}
