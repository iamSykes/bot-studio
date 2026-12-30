import { useLayoutEffect, useRef, useState } from 'react';
import type { ChatState } from '@studio/shared/state';
import { duration } from './lib';

type Step = ChatState['steps'][number];
export const doneCount = (c: ChatState) => c.steps.filter((s) => s.status === 'completed').length;
export const unfinished = (c: ChatState) => c.steps.length > 0 && doneCount(c) < c.steps.length;

/** The estimate in words. It counts by the second while Claude works, and shows whole minutes while it waits or when the estimate is rough. */
export const leftText = ({ ms, rough }: { ms: number; rough: boolean }, counting = true) =>
  counting && !rough ? `~${duration(ms)} left` : `~${Math.max(1, Math.round(ms / 60_000))} min left`;

/** Ticked, being worked on, or still to do. The ring only turns while the chat is working. */
function Mark({ status, busy }: { status: string; busy: boolean }) {
  return (
    <svg viewBox="0 0 16 16" aria-hidden="true" className={`mt-[3px] size-[1.15em] shrink-0 ${status === 'in_progress' ? `text-fg ${busy ? 'turn' : ''}` : 'text-faint'}`}>
      {status === 'completed' ? <><circle cx="8" cy="8" r="7.5" fill="currentColor" /><path d="m5 8.3 2.1 2.1L11.2 6" fill="none" stroke="var(--color-well)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></>
        : status === 'in_progress' ? <><circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeOpacity="0.3" strokeWidth="1.5" /><path d="M8 1.25A6.75 6.75 0 0 1 8 14.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" /></>
          : <circle cx="8" cy="8" r="6.75" fill="none" stroke="currentColor" strokeWidth="1.5" strokeDasharray="2.6 2.7" />}
    </svg>
  );
}
const SAY: Record<string, string> = { completed: 'Done: ', in_progress: 'Now: ' };

/** What fits in `rows` lines. Finished steps at the top fold into a count first, then steps at the end. The current step always stays. */
export function fold(steps: Step[], rows: number) {
  const lead = steps.findIndex((s) => s.status !== 'completed');
  let from = 0, to = steps.length;
  const lines = () => (from > 0 ? 1 : 0) + to - from + (to < steps.length ? 1 : 0);
  while (lines() > rows && from < (lead < 0 ? steps.length - 1 : lead)) from++;
  while (lines() > rows && to > from + 1) to--;
  const head = from > 0 && rows > 1;
  return { from, to, head, tail: to < steps.length && rows > (head ? 2 : 1) };
}

/** A chat's own step list. With `fit` it stays inside its tile, otherwise it shows every step in full. */
export function Checklist({ chat, fit = false, className = '' }: { chat: ChatState; fit?: boolean; className?: string }) {
  const box = useRef<HTMLSpanElement>(null);
  const [rows, setRows] = useState(Infinity);
  useLayoutEffect(() => {
    const el = box.current;
    if (!fit || !el) return setRows(Infinity);
    // Below the full layout a tile grows with its list, so there is nothing to fold.
    const measure = () => setRows(matchMedia('(width >= 1024px)').matches ? Math.max(1, Math.floor((el.clientHeight + 1) / parseFloat(getComputedStyle(el).lineHeight))) : Infinity);
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(el);
    return () => watch.disconnect();
  }, [fit]);
  const { from, to, head, tail } = fold(chat.steps, rows), left = chat.steps.length - to, busy = chat.status === 'running';
  const row = 'flex gap-[0.7em]';
  return (
    <span ref={box} role="list" aria-label={`Checklist of ${chat.title || 'Claude chat'}`} className={`block ${className}`}>
      {head && <span role="listitem" className={`${row} text-faint`}><Mark status="completed" busy={false} />{from} done</span>}
      {chat.steps.slice(from, to).map((s, i) => (
        <span key={from + i} role="listitem" className={`${row} ${s.status === 'in_progress' ? 'text-fg' : s.status === 'completed' ? 'text-faint' : 'text-soft'}`}>
          <Mark status={s.status} busy={busy} /><span className={fit ? 'min-w-0 lg:truncate' : 'min-w-0'}><span className="sr-only">{SAY[s.status] ?? 'To do: '}</span>{s.text}</span>
        </span>
      ))}
      {tail && <span role="listitem" className={`${row} text-faint`}><Mark status="pending" busy={false} />{left} more</span>}
    </span>
  );
}
