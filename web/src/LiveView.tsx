import { useEffect, useRef, useState } from 'react';
import type { CaptureState, ProjectState } from '@studio/shared/state';

/** Draws one live window of a project, and reconnects by itself. Stops while nobody can see the page.
 *  `gap` is the shortest time between two frames, for a TV stick that cannot draw many windows quickly. */
export function LiveView({ project, win, gap = 0 }: { project: ProjectState; win: CaptureState; gap?: number }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [drawn, setDrawn] = useState(false);
  const { id, method, error, live } = win;
  useEffect(() => {
    let ws: WebSocket | null = null, timer: ReturnType<typeof setTimeout> | undefined, busy = false, gone = false, drawnAt = 0;
    setDrawn(false);
    const open = () => {
      clearTimeout(timer);
      if (gone || document.hidden || ws) return;
      const s = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/live/${encodeURIComponent(project.id)}/${id}`);
      ws = s;
      s.binaryType = 'blob';
      s.onmessage = (e) => {
        if (busy || performance.now() - drawnAt < gap) return; // skip a frame instead of falling behind
        busy = true; drawnAt = performance.now();
        createImageBitmap(e.data as Blob).then((frame) => {
          const c = canvas.current;
          if (c && !gone) {
            if (c.width !== frame.width || c.height !== frame.height) { c.width = frame.width; c.height = frame.height; }
            c.getContext('2d')!.drawImage(frame, 0, 0);
            setDrawn(true);
          }
          frame.close();
        }).catch(() => {}).finally(() => { busy = false; });
      };
      s.onclose = () => { if (ws === s) ws = null; if (!gone) timer = setTimeout(open, 2000); };
    };
    const seen = () => { if (document.hidden) ws?.close(); else open(); };
    document.addEventListener('visibilitychange', seen);
    open();
    return () => { gone = true; clearTimeout(timer); ws?.close(); document.removeEventListener('visibilitychange', seen); };
  }, [id, method, project.id, gap]);
  return (
    <>
      <canvas ref={canvas} role="img" aria-label={`Live view of ${project.name}`} className={`absolute inset-0 size-full object-contain ${drawn ? '' : 'invisible'}`} />
      {error && !live ? <p className="absolute inset-x-0 bottom-0 bg-well/90 px-4 py-3 text-[13px] text-soft">Live view stopped, trying again. {error}</p> : !drawn && <p className="absolute inset-0 grid place-content-center text-soft">Opening the window…</p>}
    </>
  );
}
