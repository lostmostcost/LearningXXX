import { useEffect, useState } from 'react';
import type { MadeArtifact } from '@learningxxx/contracts';
import { invoke } from './host-api.ts';

/** Explanation videos an earlier version of the app made for this week; nothing is shown when there are none. */
export function MadeVideos({ courseId, weekId }: { courseId: string; weekId: string }) {
  const [videos, setVideos] = useState<MadeArtifact[]>([]);
  const [error, setError] = useState('');
  useEffect(() => {
    let alive = true;
    setVideos([]); setError('');
    void invoke('artifacts.list', { courseId }).then((r) => {
      if (alive && r.ok) setVideos(r.data.made.filter((m) => m.scope.kind === 'video' && m.scope.weekId === weekId));
    }).catch(() => undefined);
    return () => { alive = false; };
  }, [courseId, weekId]);
  const open = async (id: string) => {
    setError('');
    const r = await invoke('artifacts.open', { courseId, id, file: 'mp4', how: 'open' });
    if (!r.ok) setError(r.error.message);
  };
  if (!videos.length) return null;
  return <div className="made-videos">
    {videos.map((v) => <button key={v.id} onClick={() => void open(v.id)}>전에 만든 설명 영상 열기 · {v.title}</button>)}
    {error ? <p className="chat-error" role="alert">{error}</p> : null}
  </div>;
}
