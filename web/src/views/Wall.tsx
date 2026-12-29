import type { CSSProperties, ReactNode } from 'react';
import type { CaptureState, ChatState, ProjectState } from '@studio/shared/state';
import { Checklist, doneCount, leftText, unfinished } from '../Checklist';
import { timeLeft } from '../eta';
import { LiveView } from '../LiveView';
import { clockTime, dateTime, duration } from '../lib';
import { mediaUrl, useNow, useStudio } from '../store';
import { Code, Empty } from '../ui';
import { needCount } from './Overview';

const RECENT = 10 * 60_000, LOST = 60 * 60_000;
const working = (p: ProjectState) => p.bots.find((b) => b.status === 'running' && !b.stale);
const lastChange = (p: ProjectState) => Math.max(0, p.activity[0]?.at ?? 0, p.screenshots[0]?.mtime ?? 0);
/** Working or waiting, or finished a moment ago. */
const chatLive = (c: ChatState, now: number) => now - Date.parse(c.updated_at) < (c.status === 'running' ? LOST : c.status === 'waiting_approval' ? 12 * LOST : RECENT);
/** Chats worth showing. One that stopped before the end of its checklist stays, for as long as the server keeps it. */
export const listed = (c: ChatState, now: number) => chatLive(c, now) || (c.status !== 'running' && unfinished(c));
/** A window is open, a chat or bot is working on it, or its files are changing. */
export const isLive = (p: ProjectState, chats: ChatState[], now: number) => p.available && (p.windows.length > 0 || !!working(p) || chats.some((c) => c.project === p.id && chatLive(c, now)) || now - lastChange(p) < RECENT);

const ago = (ms: number) => (ms < 5000 ? 'just now' : ms < 60_000 ? `${Math.floor(ms / 1000)} s ago` : ms < 3600_000 ? `${Math.floor(ms / 60_000)} min ago` : `${Math.floor(ms / 3600_000)} h ago`);

/** A picture area with one caption line. It opens the project, if there is one. */
function Tile({ name, line, side, big = false, tall = false, id, open, children }: { tall?: boolean; id: string; name: string; line: ReactNode; side: ReactNode; big?: boolean; open?: () => void; children: ReactNode }) {
  const inner = (
    <>
      <span className="relative block min-h-0 w-full flex-1 overflow-hidden bg-well">{children}</span>
      <span className={`flex w-full shrink-0 items-center gap-4 px-4 py-2 transition-colors duration-150 ${open ? 'group-hover:bg-hover' : ''}`}>
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{name}</span>{line && <span className="num block truncate text-[13px] text-soft">{line}</span>}</span>
        <span className="shrink-0 text-right text-[13px]">{side}</span>
      </span>
    </>
  );
  const look = `group flex min-w-0 flex-col bg-page text-left ${tall ? 'lg:min-h-0' : 'min-h-0 max-lg:aspect-video'} ${big ? 'lg:col-span-2' : ''}`;
  return open ? <button type="button" data-item data-tile={id} onClick={open} aria-label={`Open ${name}`} className={look}>{inner}</button> : <div className={look}>{inner}</div>;
}

function WindowTile({ p, win, now, big, gap, open }: { gap?: number; p: ProjectState; win: CaptureState; now: number; big: boolean; open: () => void }) {
  return (
    <Tile id={win.id} name={p.name} line={win.place || win.title} big={big} open={open} side={<>
      {win.recording ? <span className="flex items-center gap-2 text-bad"><span className="lamp size-2 rounded-full bg-bad" />Recording</span> : <span className={win.live ? 'text-fg' : 'text-faint'}>{win.live ? 'Live' : 'Opening'}</span>}
      {win.live && <span className="num block text-[12px] text-faint">{win.recording ? duration(now - Date.parse(win.recording.started_at)) : `${win.fps} fps`}</span>}
    </>}><LiveView project={p} win={win} gap={gap} /></Tile>
  );
}

const WORD = { running: 'Working', waiting_approval: 'Needs you', rate_limited: 'At limit', error: 'Stopped', idle: 'Finished' } as const;
function ChatTile({ c, p, now, large = false, open }: { large?: boolean; c: ChatState; p?: ProjectState; now: number; open?: () => void }) {
  const list = c.steps.length > 0, paused = c.status === 'idle' && unfinished(c);
  const age = now - Date.parse(c.updated_at), at = c.steps.findIndex((s) => s.status === 'in_progress'), silent = c.status === 'running' && age > RECENT;
  const left = timeLeft(c, now), counting = left && c.status === 'running' && !silent;
  const ink = c.status === 'waiting_approval' ? 'text-need' : c.status === 'error' || silent ? 'text-bad' : c.status === 'running' ? 'text-fg' : 'text-faint';
  const recent = [...c.recent].reverse().map((r) => <span key={r.at + r.text} className="flex gap-3"><time className="shrink-0 text-faint">{clockTime(r.at)}</time><span className="truncate">{r.text}</span></span>);
  return (
    <Tile id={c.id} name={c.title || 'Claude chat'} tall={list} line={c.status === 'idle' ? `${p ? `${p.name}, ` : ''}${paused ? 'stopped' : 'finished'} ${ago(age)}` : list && c.status === 'running' ? (counting && !left.late ? `Done around ${clockTime(now + left.ms)}` : '') : c.task} open={open} side={<>
      <span className={ink}>{silent ? 'No signal' : paused ? 'Paused' : list && c.status === 'running' ? `Step ${at + 1 || doneCount(c)} of ${c.steps.length}` : WORD[c.status]}</span>
      {counting && <span className="num block text-[12px] text-soft">{leftText(left)}</span>}
      {list && c.status !== 'running' && <span className="num block text-[12px] text-faint">{doneCount(c)} of {c.steps.length} done{left && !silent ? `, ${leftText(left, false)}` : ''}</span>}
    </>}>
      {list ? (
        <span className={`listbox flex flex-col px-4 py-3 lg:absolute lg:inset-0 ${large ? 'text-[20px] leading-9' : 'text-[14px] leading-6 lg:leading-[22px]'}`}>
          {c.said && <span className="words block shrink-0 overflow-hidden" style={{ '--list': `${c.steps.length * (large ? 36 : 22)}px`, '--words': large ? '84px' : '52px' } as CSSProperties}><span className={`mb-3 text-soft ${large ? 'line-clamp-3 text-[17px] leading-6' : 'line-clamp-2 text-[13px] leading-5'}`}>{c.said}</span></span>}
          <span className="flex min-h-0 flex-1 gap-8">
            <Checklist chat={c} fit className="min-h-0 min-w-0 flex-1 lg:overflow-hidden" />
            <span className="recent hidden min-w-0 flex-1 overflow-hidden text-[12.5px] leading-6 text-soft">{recent}</span>
          </span>
        </span>
      ) : (
        <span className="absolute inset-0 flex flex-col gap-3 overflow-hidden p-4">
          {c.said && <span className={`${large ? 'line-clamp-[14] text-[18px] leading-7' : 'line-clamp-6 text-[13.5px] leading-5'} shrink-0 whitespace-pre-line text-fg`}>{c.said}</span>}
          <span className="block min-h-0 flex-1 overflow-hidden text-[12.5px] leading-6 text-soft">{recent}</span>
        </span>
      )}
    </Tile>
  );
}

/** A project that is changing without an open window: its newest picture, or what changed. */
function ProjectTile({ p, now, open }: { p: ProjectState; now: number; open: () => void }) {
  const shot = p.screenshots[0], bot = working(p), change = p.activity[0], need = needCount(p);
  const line = bot ? `${bot.name}: ${bot.task}` : change ? `${change.path.split('/').pop()} changed ${ago(now - change.at)}` : shot ? `New picture ${ago(now - shot.mtime)}` : '';
  return (
    <Tile id={p.id} name={p.name} line={line} open={open} side={need > 0 ? <span className="text-need">{need} {need === 1 ? 'needs' : 'need'} you</span> : <span className="text-faint">No window</span>}>
      {shot ? <img src={mediaUrl(p, shot.path, shot.mtime)} alt="" className="absolute inset-0 size-full object-contain" />
        : <span className="absolute inset-0 overflow-hidden p-4 font-mono text-[12.5px] leading-6 text-soft">{p.activity.map((a) => <span key={a.path} className="flex gap-4"><time className="shrink-0 text-faint">{clockTime(a.at)}</time><span className="truncate">{a.path}</span></span>)}</span>}
      {shot && <span className="absolute top-3 left-3 rounded-md bg-page/85 px-2 py-1 text-[12px] text-soft">Picture from {now - shot.mtime < 12 * 3600_000 ? clockTime(shot.mtime) : dateTime(new Date(shot.mtime).toISOString())}</span>}
    </Tile>
  );
}

/** Every open window and every chat at once, without choosing anything.
 *  On a TV, `tv` replaces opening a project: one tile can fill the screen, and nothing else is loaded meanwhile. */
export function Wall({ compact = false, onOpen = () => {}, tv }: { compact?: boolean; onOpen?: (id: string) => void; tv?: { picked: string | null; pick: (key: string) => void } }) {
  const { projects, chats, ffmpeg } = useStudio().studio!;
  const now = useNow();
  const windows = projects.flatMap((p) => p.windows.map((win) => ({ p, win })));
  const talk = chats.filter((c) => listed(c, now)).sort((a, b) => Number(a.status === 'idle') - Number(b.status === 'idle'));
  // A project gets its own tile only when no window or chat already shows it, or when it has a new picture.
  const alone = projects.filter((p) => p.available && !p.windows.length && (now - (p.screenshots[0]?.mtime ?? 0) < RECENT || (isLive(p, [], now) && !talk.some((c) => c.project === p.id))));
  const quiet = projects.filter((p) => !isLive(p, chats, now)), old = chats.filter((c) => !talk.includes(c));
  const act = (key: string, project?: string) => (tv ? () => tv.pick(key) : project ? () => onOpen(project) : undefined);
  if (tv?.picked) {
    const key = tv.picked, w = windows.find((x) => x.win.id === key), c = chats.find((x) => x.id === key), p = projects.find((x) => x.id === key);
    const one = w ? <WindowTile p={w.p} win={w.win} now={now} big={false} open={act(key)!} /> : c ? <ChatTile c={c} p={projects.find((x) => x.id === c.project)} now={now} large open={act(key)} /> : p && <ProjectTile p={p} now={now} open={act(key)!} />;
    if (one) return <div className="grid h-full grid-rows-1">{one}</div>;
  }
  const side = [
    ...talk.map((c) => { const p = projects.find((x) => x.id === c.project); return <ChatTile key={c.id} c={c} p={p} now={now} open={act(c.id, p?.id)} />; }),
    ...alone.map((p) => <ProjectTile key={p.id} p={p} now={now} open={act(p.id, p.id)!} />),
  ];
  const both = windows.length > 0 && side.length > 0;
  const cols = (n: number) => (n < 2 ? '' : compact || n < 5 ? 'lg:grid-cols-2' : n < 10 ? 'lg:grid-cols-3' : 'lg:grid-cols-4');
  // Beside live windows, a longer checklist gets a taller tile, so it folds only when the screen is full.
  const heights = [...talk.map((c) => (c.steps.length ? Math.min(c.steps.length, 12) + 3 : 6)), ...alone.map(() => 7)].map((n) => `minmax(9rem,${n}fr)`).join(' ');
  const grid = (tiles: ReactNode[], columns: string, rows?: string) => <div style={rows ? { '--rows': rows } as CSSProperties : undefined} className={`${rows ? 'lg:[grid-template-rows:var(--rows)] ' : ''}grid min-h-0 min-w-0 gap-px overflow-auto auto-rows-[minmax(11rem,1fr)] max-lg:auto-rows-auto pairs fold:grid-cols-2 ${columns}`}>{tiles}</div>;
  return (
    <div className="flex min-h-0 flex-col lg:h-full">
      {!ffmpeg.available && <p className="shrink-0 border-b px-4 py-2 text-soft">Live windows need ffmpeg. Run <Code>winget install Gyan.FFmpeg</Code>, then restart.</p>}
      {windows.length || side.length ? <div className={`grid min-h-0 flex-1 gap-px bg-[#2a2a2c] ${both ? (compact ? 'lg:grid-rows-[minmax(0,3fr)_minmax(0,2fr)]' : 'lg:grid-cols-[minmax(0,5fr)_minmax(0,2fr)]') : 'lg:grid-rows-1'}`}>
        {windows.length > 0 && grid(windows.map(({ p, win }, i) => <WindowTile key={win.id} p={p} win={win} now={now} big={!compact && windows.length === 3 && i === 0} gap={tv && windows.length > 1 ? 100 : 0} open={act(win.id, p.id)!} />), both && !compact && windows.length === 2 ? '' : cols(windows.length))} {/* two wide windows are larger one above the other */}
        {side.length > 0 && grid(side, both && !compact ? '' : cols(side.length), both && !compact ? heights : undefined)}
      </div>
        : <div className="flex-1"><Empty title="Nothing is live right now">Game and Blender windows of your projects appear here when they open, and so does every Claude chat that starts working.</Empty></div>}
      {!tv && quiet.length + old.length > 0 && <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-1 border-t px-2 text-[13px]"><span className="px-2 text-faint">Quiet</span>{quiet.map((p) => <button key={p.id} type="button" onClick={() => onOpen(p.id)} className="h-8 rounded-lg px-2 text-soft transition-colors duration-150 hover:bg-raised hover:text-fg max-lg:h-11">{p.name}{lastChange(p) > 0 && <span className="text-faint">, {dateTime(new Date(lastChange(p)).toISOString())}</span>}</button>)}
        {old.map((c) => <span key={c.id} className="max-w-72 truncate px-2 text-soft">{c.title || 'Claude chat'}<span className="text-faint">, {clockTime(c.updated_at)}</span></span>)}</div>}
    </div>
  );
}
