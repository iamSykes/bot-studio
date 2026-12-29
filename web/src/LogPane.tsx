import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { X } from 'lucide-react';
import type { LogLine } from '@studio/shared/state';
import { botName } from './lib';
import { api, projectUrl, useShell, useStudio, type LogTarget } from './store';
import { Button, Select } from './ui';

const ink = (t: string) => (/\b(ERROR|Error|error:|FATAL|CRITICAL|Traceback)|Exception\b/.test(t) ? 'text-bad' : /\b(WARN(ING)?|Warning|warning:)/.test(t) ? 'text-fg' : 'text-soft');
const NONE: LogLine[] = [];

export function LogPane({ target }: { target: LogTarget }) {
  const { project, openLog } = useShell();
  const live = useStudio().logs[project.id]?.[target.bot] ?? NONE;
  const [excerpt, setExcerpt] = useState<{ lines: LogLine[]; focus: number | null } | null>(null);
  const [error, setError] = useState('');
  const [follow, setFollow] = useState(true);
  const [height, setHeight] = useState(() => Number(localStorage.getItem('studio.log')) || 260);
  const box = useRef<HTMLDivElement>(null);
  const { bot, line, match } = target;
  const jumping = line !== undefined || match !== undefined;

  useEffect(() => {
    setExcerpt(null); setError(''); setFollow(true);
    if (!jumping) return;
    let gone = false;
    const q = new URLSearchParams();
    if (line) q.set('line', String(line));
    if (match) q.set('match', match);
    api<{ lines: LogLine[]; focus: number | null }>(projectUrl(project, `logs/${encodeURIComponent(bot)}?${q}`))
      .then((r) => { if (!gone) { setExcerpt(r); if (!r.focus) setError('That line is not in the log. Showing the end.'); } })
      .catch((e: Error) => { if (!gone) setError(e.message); });
    return () => { gone = true; };
  }, [project.id, target]);
  const lines = excerpt?.lines ?? live;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const hit = excerpt?.focus ? el.querySelector<HTMLElement>('[data-focus]') : null;
    if (hit) el.scrollTop = hit.offsetTop - el.clientHeight / 2;
    else if (follow) el.scrollTop = el.scrollHeight;
  }, [lines, follow, excerpt]);

  const resize = (e: PointerEvent) => {
    if (!e.currentTarget.hasPointerCapture(e.pointerId)) return;
    const h = Math.round(Math.min(innerHeight * 0.7, Math.max(120, innerHeight - e.clientY)));
    setHeight(h); localStorage.setItem('studio.log', String(h));
  };
  const bots = [...new Set([...project.bots.map((b) => b.bot_id), bot])];
  return (
    <section aria-label="Log" style={{ height }} className="relative flex max-h-[60dvh] shrink-0 flex-col border-t bg-page">
      <div aria-hidden onPointerDown={(e) => e.currentTarget.setPointerCapture(e.pointerId)} onPointerMove={resize} className="absolute inset-x-0 -top-1 h-2 cursor-ns-resize touch-none" />
      <header className="flex h-11 shrink-0 items-center gap-2 pr-2 pl-2">
        <Select aria-label="Bot" value={bot} onChange={(e) => openLog({ bot: e.target.value })} className="max-w-56">{bots.map((b) => <option key={b} value={b}>{botName(project, b)}</option>)}</Select>
        <p className="num min-w-0 flex-1 truncate text-[13px] text-faint">{error || (excerpt?.focus ? `Line ${excerpt.focus}` : follow ? 'Live' : 'Scrolled back')}</p>
        {(excerpt || !follow) && <Button variant="quiet" onClick={() => { setFollow(true); if (jumping) openLog({ bot }); }}>Go to live</Button>}
        <Button variant="quiet" aria-label="Close log" className="px-2" onClick={() => openLog(null)}><X /></Button>
      </header>
      <div ref={box} tabIndex={0} className="relative flex-1 overflow-auto bg-well py-2 font-mono text-[12px] leading-5" onScroll={(e) => { const el = e.currentTarget; if (!excerpt) setFollow(el.scrollHeight - el.scrollTop - el.clientHeight < 40); }}>
        {lines.length === 0 && <p className="px-4 font-sans text-[13px] text-soft">No lines yet. This bot writes to .studio/logs/{bot}.log</p>}
        {lines.map((l) => {
          const hit = l.n === excerpt?.focus;
          return <div key={l.n} data-focus={hit || undefined} className={`flex gap-4 px-4 ${hit ? 'bg-fg text-page' : ink(l.text)}`}><span className={`w-8 shrink-0 text-right select-none ${hit ? '' : 'text-[#6d6d73]'}`}>{l.n}</span><span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{l.text || ' '}</span></div>;
        })}
      </div>
    </section>
  );
}
