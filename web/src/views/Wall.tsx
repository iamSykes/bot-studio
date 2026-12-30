import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { CaptureState, ChatState, FileEntry, ProjectState, Tests } from '@studio/shared/state';
import { Checklist, doneCount, leftText, unfinished } from '../Checklist';
import { timeLeft } from '../eta';
import { LiveView } from '../LiveView';
import { clipAt, clockTime, dateTime, duration } from '../lib';
import { mediaUrl, useNow, useStudio, type GoTarget, type View } from '../store';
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

/** A file name as words. */
const words = (file: string) => { const s = file.split('/').pop()!.replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim(); return s.charAt(0).toUpperCase() + s.slice(1); };
const when = (ms: number, now: number) => (now - ms < 3600_000 ? ago(now - ms) : now - ms < 12 * 3600_000 ? clockTime(ms) : dateTime(new Date(ms).toISOString()));

/** A picture area with its caption below, so nothing ever covers the picture. It opens something, if there is something to open. */
function Tile({ name, line, side, kind, area = '', tall = false, id, open, children, edge }: { area?: string; kind?: string; edge?: ReactNode; tall?: boolean; id: string; name: string; line: ReactNode; side?: ReactNode; open?: () => void; children: ReactNode }) {
  const inner = (
    <>
      <span className="relative block min-h-0 w-full flex-1 overflow-hidden bg-well">{children}</span>
      {edge}
      <span className={`flex w-full shrink-0 items-center gap-3 px-3.5 pt-[7px] pb-2 transition-colors duration-150 ${open ? 'group-hover:bg-hover' : ''}`}>
        <span className="min-w-0 flex-1"><span className="tile-name block truncate font-medium">{name}</span>{line && <span className="num block truncate text-[12.5px] leading-[17px] text-soft">{line}</span>}</span>
        <span className="num shrink-0 text-right text-[13px]">{side}{kind && <span className="block text-[12.5px] leading-[17px] text-faint">{kind}</span>}</span>
      </span>
    </>
  );
  const look = `tile group flex min-h-0 min-w-0 flex-col bg-page text-left ${tall ? 'tall' : ''} ${area}`;
  return open ? <button type="button" data-item data-tile={id} onClick={open} aria-label={`Open ${name}`} className={look}>{inner}</button> : <div className={look}>{inner}</div>;
}

function WindowTile({ p, win, now, doing, gap, open, area }: { area?: string; doing?: string; gap?: number; p: ProjectState; win: CaptureState; now: number; open: () => void }) {
  return (
    <Tile id={win.id} area={area} name={p.name} line={doing || win.place || win.title} kind={p.kind === 'blender' ? 'Blender' : 'Gameplay'} open={open} side={
      win.recording ? <span className="flex items-center justify-end gap-[7px] text-bad"><span className="lamp size-2 rounded-full bg-bad" />Recording, {duration(now - Date.parse(win.recording.started_at))}</span> : <span className={win.live ? 'text-fg' : 'text-faint'}>{win.live ? 'Live' : 'Opening'}</span>
    }><LiveView project={p} win={win} gap={gap} /></Tile>
  );
}

type Media = { p: ProjectState; f: FileEntry };
const clock = (s: number) => duration((Number.isFinite(s) ? s : 0) * 1000);
/** The newest animation, silent and in a loop. It only plays while it can be seen. */
function FilmTile({ film: { p, f }, area, open, onShape, onBroken }: { film: Media; area?: string; open?: () => void; onShape?: (wide: boolean) => void; onBroken?: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [at, setAt] = useState({ now: 0, all: 0 });
  useEffect(() => {
    const v = video.current;
    if (!v) return;
    let seen = false;
    const play = () => { if (seen && !document.hidden) void v.play().catch(() => {}); else v.pause(); };
    const watch = new IntersectionObserver(([e]) => { seen = !!e?.isIntersecting; play(); });
    watch.observe(v);
    document.addEventListener('visibilitychange', play);
    return () => { watch.disconnect(); document.removeEventListener('visibilitychange', play); };
  }, []);
  return (
    <Tile id="film" area={area} name={words(f.path)} line={p.name} kind="Animation" open={open} side={at.all > 0 && `${clock(at.now)} of ${clock(at.all)}`}
      edge={<span className="block h-1 w-full shrink-0 bg-[#38383b]"><span className="block h-full origin-left bg-fg" style={{ transform: `scaleX(${at.all ? at.now / at.all : 0})` }} /></span>}>
      <video ref={video} src={mediaUrl(p, f.path, f.mtime)} muted loop playsInline preload="auto" onError={onBroken}
        onLoadedMetadata={(e) => { const v = e.currentTarget; setAt({ now: v.currentTime, all: v.duration }); onShape?.(v.videoWidth > v.videoHeight); }}
        onTimeUpdate={(e) => setAt({ now: e.currentTarget.currentTime, all: e.currentTarget.duration })} className="absolute inset-0 size-full object-contain" />
    </Tile>
  );
}
const MODEL = /model|asset|character|creature|mesh|rig\b|turnaround/i;
function PictureTile({ pic: { p, f }, now, area, open }: { pic: Media; now: number; area?: string; open?: () => void }) {
  return <Tile id="picture" area={area} name={words(f.path)} line={p.name} kind={MODEL.test(f.path) ? 'Model' : 'Picture'} side={when(f.mtime, now)} open={open}><img src={mediaUrl(p, f.path, f.mtime)} alt="" className="absolute inset-0 size-full object-contain" /></Tile>;
}

interface Shown { key: string; id: string; p?: ProjectState; title: string; status: 'running' | 'passed' | 'failed' | 'cancelled'; overdue: boolean; start: number; end: number | null; tests: Tests; early: number }
type Failed = Tests['failed'][number];
/** Every test run of the last day, from bots that report and from chats that just run tests. Running ones first. */
function testRuns(projects: ProjectState[], chats: ChatState[], now: number): Shown[] {
  const all = [
    ...projects.flatMap((p) => p.runs.map((r): Shown => ({ key: `${p.id}/${r.run_id}`, id: r.run_id, p, title: r.title, status: r.status, overdue: r.overdue, start: Date.parse(r.started_at), end: r.ended_at ? Date.parse(r.ended_at) : null, tests: r.tests, early: 0 }))),
    // A chat hears about a failure when the test has ended, so its moment lies a little earlier.
    ...chats.flatMap((c) => c.runs.map((r): Shown => ({ key: r.id, id: r.id, p: projects.find((p) => p.id === c.project), title: r.title, status: r.status, overdue: false, start: Date.parse(r.started_at), end: r.ended_at ? Date.parse(r.ended_at) : null, tests: r.tests, early: 6 }))),
  ];
  return all.filter((r) => now - (r.end ?? r.start) < 24 * 3600_000).sort((a, b) => Number(b.status === 'running') - Number(a.status === 'running') || (b.end ?? b.start) - (a.end ?? a.start)).slice(0, 14);
}
const count = (t: Tests, c: string) => t.marks.split(c).length - 1;
const LOOK: Record<string, string> = { p: 'bg-[#a9a9ae]', x: 'bg-bad', r: 'border-2 border-fg', w: 'border-[1.5px] border-[#48484c]' };
/** One square for each test. Many of them get smaller ones. */
function Squares({ tests, large = false }: { tests: Tests; large?: boolean }) {
  const n = tests.marks.length, size = large ? (n > 150 ? 12 : 20) : n > 120 ? 7 : n > 60 ? 10 : 13;
  if (!n) return null;
  return <span aria-hidden className="flex flex-wrap" style={{ gap: size > 12 ? 3 : 2 }}>{[...tests.marks].map((c, i) => <span key={i} className={`shrink-0 ${LOOK[c]}`} style={{ width: size, height: size, borderRadius: size > 9 ? 3 : 1.5 }} />)}</span>;
}
function RunHead({ r, now }: { r: Shown; now: number }) {
  const bad = r.overdue || r.status === 'failed', broken = count(r.tests, 'x') > 0;
  const word = r.status === 'running' ? `${r.overdue ? 'Over limit' : 'Running'}, ${duration(now - r.start)}` : `${r.status === 'passed' ? 'Passed' : r.status === 'cancelled' ? 'Stopped' : broken || !r.tests.marks ? 'Failed' : 'Ended early'}${r.end ? `, ${clockTime(r.end)}` : ''}`;
  return <span className="flex justify-between gap-3"><span className="min-w-0 truncate font-medium">{r.title}</span><span className={`num shrink-0 text-[13px] ${bad ? 'text-bad' : r.status === 'running' ? 'text-fg' : 'text-faint'}`}>{word}</span></span>;
}
function RunSum({ r }: { r: Shown }) {
  const p = count(r.tests, 'p'), x = count(r.tests, 'x'), left = count(r.tests, 'w') + count(r.tests, 'r');
  if (!r.tests.marks) return null;
  return <span className="num flex justify-between gap-3 text-[12.5px] leading-[17px] text-soft"><span>{p} passed{x > 0 && <>, <span className="text-bad">{x} failed</span></>}</span>{r.status === 'running' && left > 0 && <span>{left} to go</span>}</span>;
}
const moment = (r: Shown, f: Failed) => (r.p && f.at ? clipAt(r.p, f.at, r.id) : null);
const failedAt = (r: Shown, f: Failed) => (f.at ? `Failed at ${duration(Date.parse(f.at) - r.start)}` : 'Failed');
/** One failed test: the moment itself from the clip, else the picture that came with it, else what went wrong. */
function Failure({ r, f, large, open }: { r: Shown; f: Failed; large: boolean; open?: OpenProject }) {
  const hit = moment(r, f), shot = !hit && r.p && f.picture, see = !!hit || !!shot;
  const go = hit && open ? () => open(r.p!.id, 'theater', { run: hit.clip.run_id ?? undefined, clip: hit.clip.path, at: Math.max(0.1, hit.at - r.early) }) : undefined;
  const text = <span className="min-w-0 flex-1"><span className="num float-right pl-3 text-[13px] text-bad">{failedAt(r, f)}</span><span className="block font-medium [overflow-wrap:anywhere]">{f.name}</span>{f.detail && <span className="line-clamp-2 text-[12.5px] leading-[17px] text-soft [overflow-wrap:anywhere]">{f.detail}</span>}{go && <span className="block text-[12.5px] leading-[17px] text-soft"><span className="pointer-coarse:hidden">Click</span><span className="hidden pointer-coarse:inline">Tap</span> to watch the moment</span>}</span>;
  const inner = <>{see && large && <span className="relative block aspect-video w-full shrink-0 overflow-hidden rounded-lg bg-well">{hit ? <video src={`${mediaUrl(r.p!, hit.clip.path)}#t=${Math.max(0.1, hit.at - r.early).toFixed(1)}`} muted playsInline preload="metadata" tabIndex={-1} className="absolute inset-0 size-full object-cover" /> : <img src={mediaUrl(r.p!, f.picture!)} alt="" className="absolute inset-0 size-full object-cover" />}</span>}{text}</>;
  const look = 'grid w-full gap-[7px] text-left';
  return go ? <button type="button" onClick={go} className={`${look} -m-1.5 w-[calc(100%+12px)] rounded-xl p-1.5 transition-colors duration-150 hover:bg-hover`}>{inner}</button> : <span className={look}>{inner}</span>;
}
function Run({ r, now, first, open, pick }: { r: Shown; now: number; first: boolean; open?: OpenProject; pick?: () => void }) {
  const fails = [...r.tests.failed].reverse(), best = fails.find((f) => moment(r, f)) ?? fails.find((f) => f.picture), order = best ? [best, ...fails.filter((f) => f !== best)] : fails;
  // Failures in full while they matter. Older runs only keep their red squares.
  const shown = first || r.status === 'running' ? order.slice(0, 3) : [];
  const inner = <><RunHead r={r} now={now} />{r.tests.now.length > 0 && <span className="block truncate text-[12.5px] leading-[17px] text-soft">Now: {r.tests.now.join(', ')}</span>}<Squares tests={r.tests} /><RunSum r={r} />{shown.map((f) => <Failure key={f.name} r={r} f={f} large={f === best} open={open} />)}{shown.length > 0 && count(r.tests, 'x') > shown.length && <span className="text-[12.5px] text-faint">{count(r.tests, 'x') - shown.length} more failed</span>}</>;
  const look = 'grid w-full grid-cols-1 gap-[7px] border-t px-4 pt-[11px] pb-3 text-left';
  return pick ? <button type="button" data-tile={r.key} onClick={pick} className={look}>{inner}</button> : <div className={look}>{inner}</div>;
}
function TestsPanel({ runs, now, open, pick }: { runs: Shown[]; now: number; open?: OpenProject; pick?: (key: string) => void }) {
  const running = runs.filter((r) => r.status === 'running').length, failed = runs.filter((r) => count(r.tests, 'x') > 0 || r.status === 'failed'), first = failed.find((r) => r.status !== 'running');
  return (
    <section aria-label="Tests" className="tests relative min-h-0 min-w-0 bg-page">
      <div className="scroller">
        <h2 className="sticky top-0 z-10 flex justify-between gap-3 bg-page px-4 pt-3 pb-2.5"><span>Tests</span><span className="num text-[13px] font-normal text-faint">{[running && `${running} running`, failed.length && `${failed.length} failed`].filter(Boolean).join(', ') || 'All passed'}</span></h2>
        {runs.map((r) => <Run key={r.key} r={r} now={now} first={r === first} open={open} pick={pick && (() => pick(r.key))} />)}
      </div>
    </section>
  );
}
/** One run on the whole TV, with the names of what failed. */
function RunScreen({ r, now, open }: { r: Shown; now: number; open: () => void }) {
  const f = [...r.tests.failed].reverse().find((x) => moment(r, x)), hit = f && moment(r, f);
  return (
    <button type="button" data-tile={r.key} onClick={open} className="flex h-full flex-col gap-5 overflow-hidden bg-page p-8 text-left text-[18px] leading-7">
      <span className="block w-full text-[22px]"><RunHead r={r} now={now} /></span><RunSum r={r} /><Squares tests={r.tests} large />
      {hit && <video key={hit.clip.path} autoPlay muted loop playsInline src={`${mediaUrl(r.p!, hit.clip.path)}#t=${Math.max(0.1, hit.at - r.early).toFixed(1)},${(hit.at + 4).toFixed(1)}`} className="min-h-0 w-full flex-1 bg-well object-contain" />}
      <span className="grid w-full gap-2">{r.tests.failed.slice(-(hit ? 2 : 8)).reverse().map((x) => <span key={x.name} className="block"><span className="text-bad">{failedAt(r, x)}: </span>{x.name}{x.detail && <span className="line-clamp-2 text-soft">{x.detail}</span>}</span>)}</span>
    </button>
  );
}

/** A chat in one glance: its step, the time left and how far it is. */
function ChatCard({ c, now, open, className = '' }: { c: ChatState; now: number; open?: () => void; className?: string }) {
  const at = c.steps.findIndex((s) => s.status === 'in_progress'), wait = c.status === 'waiting_approval', silent = c.status === 'running' && now - Date.parse(c.updated_at) > RECENT;
  const left = timeLeft(c, now), paused = c.status === 'idle' && unfinished(c), n = at + 1 || doneCount(c);
  const word = wait ? 'Needs you' : silent ? 'No signal' : c.status === 'running' ? (left ? leftText(left) : 'Working') : paused ? 'Paused' : WORD[c.status];
  const doing = (wait || at < 0) && c.status !== 'idle' ? c.task : c.steps[at]?.text;
  const inner = <>
    <span className="flex justify-between gap-3"><span className="min-w-0 truncate font-medium">{c.title || 'Claude chat'}</span><span className={`num shrink-0 text-[13px] ${wait ? 'text-need' : silent || c.status === 'error' ? 'text-bad' : c.status === 'running' ? 'text-soft' : 'text-faint'}`}>{word}</span></span>
    <span className="num block truncate text-[12.5px] leading-[17px] text-soft">{c.steps.length ? `${paused || c.status === 'running' || wait ? `Step ${n} of ${c.steps.length}` : `${doneCount(c)} of ${c.steps.length} done`}${doing ? `: ${doing}` : ''}` : c.status === 'idle' ? `Finished ${ago(now - Date.parse(c.updated_at))}` : c.task || c.said}</span>
    {c.steps.length > 0 && <span aria-hidden className="mt-[9px] flex gap-[3px]">{c.steps.map((s, i) => <span key={i} title={s.text} className={`h-[5px] min-w-0 flex-1 rounded-sm ${s.status === 'completed' ? 'bg-faint' : s.status === 'in_progress' ? (wait ? 'bg-need' : 'bg-fg') : 'bg-[#38383b]'}`} />)}</span>}
  </>;
  const look = `block min-w-0 bg-page px-4 pt-[11px] pb-[13px] text-left ${className}`;
  return open ? <button type="button" data-tile={c.id} onClick={open} className={`${look} transition-colors duration-150 hover:bg-hover`}>{inner}</button> : <div className={look}>{inner}</div>;
}

const WORD = { running: 'Working', waiting_approval: 'Needs you', rate_limited: 'At limit', error: 'Stopped', idle: 'Finished' } as const;
function ChatTile({ c, p, now, large = false, open }: { large?: boolean; c: ChatState; p?: ProjectState; now: number; open?: () => void }) {
  const list = c.steps.length > 0, paused = c.status === 'idle' && unfinished(c);
  const age = now - Date.parse(c.updated_at), at = c.steps.findIndex((s) => s.status === 'in_progress'), silent = c.status === 'running' && age > RECENT;
  const left = timeLeft(c, now), counting = left && c.status === 'running' && !silent;
  const ink = c.status === 'waiting_approval' ? 'text-need' : c.status === 'error' || silent ? 'text-bad' : c.status === 'running' ? 'text-fg' : 'text-faint';
  const recent = [...c.recent].reverse().map((r) => <span key={r.at + r.text} className="flex gap-3"><time className="shrink-0 text-faint">{clockTime(r.at)}</time><span className="truncate">{r.text}</span></span>);
  return (
    <Tile id={c.id} name={c.title || 'Claude chat'} tall={list} line={c.status === 'idle' ? `${p ? `${p.name}, ` : ''}${paused ? 'stopped' : 'finished'} ${ago(age)}` : list && c.status === 'running' ? (counting ? `Done around ${clockTime(now + left.ms)}` : '') : c.task} open={open} side={<>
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

export type OpenProject = (id: string, view?: View, target?: GoTarget) => void;

/** Where everything goes. The same parts are placed three times: for a wide screen, an open foldable and a phone. What is missing leaves no hole. */
function places(has: { hero: boolean; rest: number; film: boolean; pic: boolean; tests: boolean; strip: boolean; need: boolean; live: boolean }) {
  const { hero, rest, film, pic, tests, strip } = has, rows = (list: (string | false)[]) => list.filter(Boolean).map((r) => `"${r}"`).join(' ');
  const wide = (a: string, b: string) => [hero && a, film && b, tests && 'tests'].filter(Boolean).join(' ');
  const under = rest ? 'rest' : 'hero', cols = [hero && 'minmax(0,1fr)', film && 'clamp(200px,23.2cqw,420px)', tests && (hero || film ? 'clamp(230px,23.8cqw,420px)' : 'minmax(0,1fr)')].filter(Boolean).join(' ');
  const low = rest === 1 || rest > 4 ? 44 : 27.3, model = 22.7, across = (n: number, a: string) => Array(n).fill(a).join(' ');
  const width = [hero, film, tests].filter(Boolean).length;
  return {
    '--wide': rows([wide('hero', 'film'), wide(under, 'film'), wide(under, pic ? 'pic' : 'film'), strip && across(width, 'strip')]),
    '--wide-cols': cols,
    '--wide-rows': `minmax(0,1fr) ${rest ? low - model : 0}vh ${model}vh${strip ? ' auto' : ''}`,
    '--fold': rows([
      hero && (film ? 'hero hero film' : 'hero hero hero'), !hero && film && 'film film film',
      rest > 0 && (tests ? 'rest tests tests' : pic ? 'rest rest pic' : 'rest rest rest'),
      pic && (rest > 0 ? tests && 'pic tests tests' : tests ? 'pic tests tests' : 'pic pic pic'),
      tests && !rest && !pic && 'tests tests tests', strip && 'strip strip strip',
    ]),
    '--fold-rows': [hero && (has.live ? 'minmax(280px,5fr)' : 'var(--chats-row)'), !hero && film && 'minmax(280px,5fr)', rest > 0 && `minmax(${tests || rest > 1 ? 240 : 200}px,4fr)`, pic && (rest > 0 ? tests && 'minmax(120px,2fr)' : 'minmax(260px,3fr)'), tests && !rest && !pic && 'minmax(260px,4fr)', strip && 'auto'].filter(Boolean).join(' '),
    '--phone': rows([has.need && 'need need', hero && 'hero hero', tests && 'tests tests', film ? (rest ? 'film rest' : 'film film') : rest > 0 && 'rest rest', pic && 'pic pic', strip && 'strip strip']),
  } as CSSProperties;
}

/** Everything at once, without choosing anything: gameplay, animation, models, tests and every chat.
 *  On a TV, `tv` replaces opening a project: one tile can fill the screen, and nothing else is loaded meanwhile. */
export function Wall({ onOpen = () => {}, tv }: { onOpen?: OpenProject; tv?: { picked: string | null; pick: (key: string) => void } }) {
  const { projects, chats, ffmpeg } = useStudio().studio!;
  const now = useNow();
  const [shape, setShape] = useState<{ path: string; wide: boolean } | null>(null);
  const [broken, setBroken] = useState<string[]>([]);
  const main = useRef('');
  const key = (m: Media) => `${m.p.id}/${m.f.path}/${m.f.mtime}`;
  const talk = chats.filter((c) => listed(c, now)).sort((a, b) => order(a) - order(b));
  const runs = testRuns(projects, chats, now);
  const newest = (get: (p: ProjectState) => FileEntry[]) => projects.filter((p) => p.available).flatMap((p) => get(p).map((f): Media => ({ p, f }))).sort((a, b) => b.f.mtime - a.f.mtime);
  const film = newest((p) => p.previews).find((m) => !broken.includes(key(m))), pic = newest((p) => p.screenshots.slice(0, 1))[0];

  // The window that is recorded or worked on gets the big place, and keeps it until another one matters more.
  const chatOf = (p: ProjectState) => talk.find((c) => c.project === p.id && c.status === 'running');
  const doing = (p: ProjectState) => { const b = working(p); return b ? b.task : chatOf(p)?.task; };
  const rank = ({ p, win }: { p: ProjectState; win: CaptureState }) => (win.recording ? 2 : doing(p) ? 1 : 0);
  let windows = projects.flatMap((p) => p.windows.map((win) => ({ p, win })));
  const top = Math.max(...windows.map(rank)), stay = windows.find((w) => w.win.id === main.current && rank(w) === top) ?? windows.find((w) => rank(w) === top);
  if (stay) { main.current = stay.win.id; windows = [stay, ...windows.filter((w) => w !== stay)]; }

  const act = (id: string, project?: string, view?: View, target?: GoTarget) => (tv ? () => tv.pick(id) : project ? () => onOpen(project, view, target) : undefined);
  const chatTile = (c: ChatState, large = false) => { const p = projects.find((x) => x.id === c.project); return <ChatTile key={c.id} c={c} p={p} now={now} large={large} open={act(c.id, p?.id)} />; };
  const gap = tv && windows.length + (film ? 1 : 0) > 1 ? 100 : 0;
  const windowTile = ({ p, win }: (typeof windows)[number], area?: string) => <WindowTile key={win.id} area={area} p={p} win={win} now={now} doing={doing(p)} gap={gap} open={act(win.id, p.id)!} />;
  const filmTile = (area?: string) => film && <FilmTile key={key(film)} area={area} film={film} open={act('film', film.p.id, 'theater', { clip: film.f.path })} onShape={(wide) => { if (shape?.path !== film.f.path || shape.wide !== wide) setShape({ path: film.f.path, wide }); }} onBroken={() => setBroken((b) => [...b, key(film)])} />;
  const picTile = (area?: string) => pic && <PictureTile key="picture" area={area} pic={pic} now={now} open={act('picture', pic.p.id, 'files', { file: pic.f.path })} />;

  if (tv?.picked) {
    const id = tv.picked, w = windows.find((x) => x.win.id === id), c = chats.find((x) => x.id === id), p = projects.find((x) => x.id === id), r = runs.find((x) => x.key === id);
    const one = w ? windowTile(w) : c ? chatTile(c, true) : r ? <RunScreen r={r} now={now} open={() => tv.pick(id)} /> : id === 'film' ? filmTile() : id === 'picture' ? picTile() : p && <ProjectTile p={p} now={now} open={act(id)!} />;
    if (one) return <div className="grid h-full grid-rows-1">{one}</div>;
  }

  // A project that changes gets a place of its own only when nothing else shows it.
  const alone = projects.filter((p) => p.available && !p.windows.length && p !== pic?.p && p !== film?.p && isLive(p, [], now) && !talk.some((c) => c.project === p.id));
  const loose = alone.map((p) => <ProjectTile key={p.id} p={p} now={now} open={act(p.id, p.id)!} />);
  const live = windows.length > 0;
  // An upright animation has its own column. A wide one, or one without anything beside it, goes with the other tiles.
  const column = !!film && !(shape?.path === film.f.path && shape.wide) && (live || talk.length + loose.length > 0);
  if (!column) loose.push(...[filmTile(), picTile()].filter((x) => !!x));
  // Without an open window, the full checklists take the big place instead of the strip below.
  const big = live ? [] : [...talk.map((c) => chatTile(c)), ...loose], rest = live ? [...windows.slice(1).map((w) => windowTile(w)), ...loose] : [];
  const need = live ? talk.filter((c) => c.status === 'waiting_approval') : [];
  const has = { hero: live || big.length > 0, live, rest: rest.length, film: column, pic: column && !!pic, tests: runs.length > 0, strip: live && talk.length > 0, need: need.length > 0 };
  const card = (c: ChatState, className = '') => <ChatCard key={c.id} c={c} now={now} className={className} open={act(c.id, c.project ?? undefined)} />;
  return (
    <div className="flex min-h-full flex-col lg:h-full">
      {!ffmpeg.available && <p className="shrink-0 border-b px-4 py-2 text-soft">Live windows need ffmpeg. Run <Code>winget install Gyan.FFmpeg</Code>, then restart.</p>}
      {has.hero || has.tests ? (
        <div className="theater">
          <div className="stage" style={places(has)}>
            {need.length > 0 && !tv && <div className="need grid gap-px">{need.map((c) => card(c))}</div>}
            {live ? windowTile(windows[0]!, 'hero') : big.length > 0 && <div className={`hero chats ${big.length > 1 ? 'many' : ''} ${big.length > 4 ? 'crowd' : ''}`}>{big}</div>}
            {rest.length > 0 && <div className="rest" style={{ '--n': rest.length > 4 ? Math.ceil(rest.length / 2) : rest.length } as CSSProperties}>{rest}</div>}
            {column && filmTile('film')}
            {has.pic && picTile('pic')}
            {has.tests && <TestsPanel runs={runs} now={now} open={onOpen} pick={tv?.pick} />}
            {has.strip && <div className="strip" style={{ '--n': Math.min(4, talk.length) } as CSSProperties}>{talk.map((c) => card(c, c.status === 'waiting_approval' ? 'waits' : ''))}</div>}
          </div>
        </div>
      ) : <div className="flex-1"><Empty title="Nothing is live right now">Game and Blender windows of your projects appear here when they open, and so do tests, new animations and every Claude chat that starts working.</Empty></div>}
    </div>
  );
}
const ORDER: Partial<Record<ChatState['status'], number>> = { waiting_approval: 0, idle: 2 };
const order = (c: ChatState) => ORDER[c.status] ?? 1;
