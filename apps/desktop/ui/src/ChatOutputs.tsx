import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatOutput } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';
import { MarkdownAnswer } from './MarkdownAnswer.tsx';
import { outputSize, outputTime } from './files.ts';

/**
 * WBS-081: the files this conversation made — in its own folder or written
 * elsewhere by Claude Code's file tools — with a text view inside the app,
 * opening documents in their own app, and showing any of them in Finder.
 * Listed again whenever Claude finishes a turn.
 */
export function ChatOutputs({ appSessionId, busy }: { appSessionId: string | undefined; busy: boolean }) {
  const [files, setFiles] = useState<ChatOutput[]>();
  const [folder, setFolder] = useState('');
  const [error, setError] = useState('');
  const [viewing, setViewing] = useState<{ file: ChatOutput; text: string }>();
  const listVersion = useRef(0), previewVersion = useRef(0);
  const load = useCallback(async () => {
    if (!appSessionId) return;
    const version = ++listVersion.current;
    try {
      const r = await invoke('chat.outputs', { appSessionId });
      if (version !== listVersion.current) return;
      if (r.ok) { setFiles(r.data.files); setFolder(r.data.folder); setError(''); } else setError(r.error.message);
    } catch { if (version === listVersion.current) setError('결과물을 불러오지 못했습니다. 다시 시도하세요.'); }
  }, [appSessionId]);
  useEffect(() => { if (!busy) void load(); }, [load, busy]);

  const view = async (file: ChatOutput) => {
    if (!appSessionId) return;
    const version = ++previewVersion.current;
    try {
      const r = await invoke('chat.readOutput', { appSessionId, id: file.id });
      if (version !== previewVersion.current) return;
      if (r.ok) { setViewing({ file, text: r.data.text }); setError(''); } else setError(r.error.message);
    } catch { if (version === previewVersion.current) setError('파일을 읽지 못했습니다. 다시 시도하세요.'); }
  };
  const show = async (file: ChatOutput, how: 'open' | 'reveal') => {
    if (!appSessionId) return;
    try {
      const r = await invoke('chat.showOutput', { appSessionId, id: file.id, how });
      if (!r.ok) setError(r.error.message);
    } catch { setError('파일을 열지 못했습니다. 다시 시도하세요.'); }
  };

  return <>
    <header className="chat-column-head"><h2>결과물</h2>{appSessionId ? <button onClick={() => { void load(); if (viewing) void view(viewing.file); }} title="결과물 새로 고침" aria-label="결과물 새로 고침">↻</button> : null}</header>
    <div className="chat-outputs" aria-label="이 대화가 만든 파일">
    {error ? <p className="chat-error" role="alert">{error}</p> : null}
    {!appSessionId ? <p className="chat-board-empty">대화를 선택하면 해당 결과물이 여기에 표시됩니다.</p> : viewing ? <div className="chat-output-view">
      <div className="chat-outputs-head"><button aria-label="결과물 목록" onClick={() => { previewVersion.current++; setViewing(undefined); }}>‹ 목록</button><span>{viewing.file.name}</span>{viewing.file.openable ? <button onClick={() => void show(viewing.file, 'open')}>열기</button> : null}<button onClick={() => void show(viewing.file, 'reveal')}>Finder에서 보기</button></div>
      {/\.(md|markdown)$/i.test(viewing.file.name) ? <MarkdownAnswer text={viewing.text} /> : <pre>{viewing.text}</pre>}
    </div> : files === undefined && !error ? <p className="meta" role="status">{busy ? '작업이 끝나면 결과물을 확인합니다.' : '찾는 중…'}</p> : files?.length ? <ul>
      {files.map(f => <li key={f.id}>
        <span className="chat-output-name" title={f.location}>{f.name}<small className="meta">{f.where === 'folder' ? (f.location === f.name ? '대화 폴더' : `대화 폴더 · ${f.location}`) : f.location} · {outputSize(f.bytes)} · {outputTime(f.modifiedAt)}</small></span>
        <span className="chat-output-actions">
          {f.kind === 'text' ? <button onClick={() => void view(f)}>미리보기</button> : null}
          {f.openable ? <button onClick={() => void show(f, 'open')}>기본 앱에서 열기</button> : null}
          <button onClick={() => void show(f, 'reveal')} title="Finder에서 보기">Finder</button>
        </span>
      </li>)}
    </ul> : !error ? <p className="chat-board-empty">아직 만든 파일이 없습니다. “노트를 Markdown 파일로 저장해 줘”처럼 요청할 수 있습니다.</p> : null}
    {folder && files?.length ? <p className="meta chat-output-folder">대화 폴더 · {folder}</p> : null}
    </div>
  </>;
}
