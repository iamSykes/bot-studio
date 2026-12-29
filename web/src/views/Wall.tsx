import type { ProjectState } from '@studio/shared/state';
import { LiveView } from '../LiveView';
import { clockTime, dateTime, duration } from '../lib';
import { mediaUrl, useNow, useStudio } from '../store';
import { Code, Empty } from '../ui';
import { needCount } from './Overview';

const RECENT = 10 * 60_000;
const working = (p: ProjectState) => p.bots.find((b) => b.status === 'running' && !b.stale);
const lastChange = (p: ProjectState) => Math.max(0, p.activity[0]?.at ?? 0, p.screenshots[0]?.mtime ?? 0);
/** Its window is open, a bot is working on it, or its files are changing. */
export const isLive = (p: ProjectState, now: number) => p.available && (!!p.capture.target || !!working(p) || now - lastChange(p) < RECENT);

const ago = (ms: number) => (ms < 5000 ? 'just now' : ms < 60_000 ? `${Math.floor(ms / 1000)} s ago` : ms < 3600_000 ? `${Math.floor(ms / 60_000)} min ago` : `${Math.floor(ms / 3600_000)} h ago`);

function Tile({ p, now, big, onOpen }: { p: ProjectState; now: number; big: boolean; onOpen: () => void }) {
  const cap = p.capture, shot = p.screenshots[0], bot = working(p), change = p.activity[0], need = needCount(p);
  const doing = bot ? `${bot.name}: ${bot.task}` : change ? `${change.path.split('/').pop()} changed ${ago(now - change.at)}` : cap.target ? cap.target.title : shot ? `New picture ${ago(now - shot.mtime)}` : '';
  return (
    <button type="button" data-item onClick={onOpen} aria-label={`Open ${p.name}`} title={change?.path} className={`group flex min-h-0 min-w-0 flex-col bg-page text-left max-lg:aspect-video ${big ? 'lg:row-span-2' : ''}`}>
      <span className="relative block min-h-0 w-full flex-1 overflow-hidden bg-well">
        {cap.target ? <LiveView project={p} /> : shot ? <img src={mediaUrl(p, shot.path, shot.mtime)} alt="" className="absolute inset-0 size-full object-contain" />
          : <span className="absolute inset-0 overflow-hidden p-4 font-mono text-[12.5px] leading-6 text-soft">{p.activity.map((a) => <span key={a.path} className="flex gap-4"><time className="shrink-0 text-faint">{clockTime(a.at)}</time><span className="truncate">{a.path}</span></span>)}</span>}
        {!cap.target && shot && <span className="absolute top-3 left-3 rounded-md bg-page/85 px-2 py-1 text-[12px] text-soft">Picture from {now - shot.mtime < 12 * 3600_000 ? clockTime(shot.mtime) : dateTime(new Date(shot.mtime).toISOString())}</span>}
      </span>
      <span className="flex w-full shrink-0 items-center gap-4 px-4 py-2 transition-colors duration-150 group-hover:bg-hover">
        <span className="min-w-0 flex-1"><span className="block truncate font-medium">{p.name}</span><span className="num block truncate text-[13px] text-soft">{doing}</span></span>
        <span className="shrink-0 text-right text-[13px]">
          {cap.recording ? <span className="flex items-center gap-2 text-bad"><span className="lamp size-2 rounded-full bg-bad" />Recording</span> : <span className={cap.live ? 'text-fg' : 'text-faint'}>{cap.live ? 'Live' : cap.target ? 'Opening' : 'No window'}</span>}
          {need > 0 ? <span className="block text-need">{need} {need === 1 ? 'needs' : 'need'} you</span> : cap.live && <span className="num block text-[12px] text-faint">{cap.recording ? duration(now - Date.parse(cap.recording.started_at)) : `${cap.fps} fps`}</span>}
        </span>
      </span>
    </button>
  );
}

/** Every project that is being worked on right now, without choosing anything. */
export function Wall({ compact = false, onOpen }: { compact?: boolean; onOpen: (id: string) => void }) {
  const { projects, ffmpeg } = useStudio().studio!;
  const now = useNow();
  const live = projects.filter((p) => isLive(p, now)), quiet = projects.filter((p) => !live.includes(p));
  // Moving pictures get the room, still ones sit beside them.
  const video = live.filter((p) => p.capture.target), still = live.filter((p) => !p.capture.target);
  const grid = (list: ProjectState[], narrow: boolean) => {
    const cols = narrow || list.length < 2 ? '' : list.length < 5 ? 'lg:grid-cols-2' : list.length < 10 ? 'lg:grid-cols-3' : 'lg:grid-cols-4';
    return <div className={`grid min-h-0 min-w-0 auto-rows-[minmax(0,1fr)] gap-px max-lg:auto-rows-auto ${cols}`}>{list.map((p, i) => <Tile key={p.id} p={p} now={now} big={!narrow && list.length === 3 && i === 0} onOpen={() => onOpen(p.id)} />)}</div>;
  };
  const both = video.length > 0 && still.length > 0;
  return (
    <div className="flex min-h-0 flex-col lg:h-full">
      {!ffmpeg.available && <p className="shrink-0 border-b px-4 py-2 text-soft">Live windows need ffmpeg. Run <Code>winget install Gyan.FFmpeg</Code>, then restart.</p>}
      {live.length ? <div className={`grid min-h-0 flex-1 gap-px bg-[#2a2a2c] ${both ? (compact ? 'lg:grid-rows-[minmax(0,2fr)_minmax(0,1fr)]' : 'lg:grid-cols-[minmax(0,5fr)_minmax(0,2fr)]') : 'lg:grid-rows-1'}`}>{video.length > 0 && grid(video, compact)}{still.length > 0 && grid(still, compact || both)}</div>
        : <div className="flex-1"><Empty title="Nothing is live right now">A project appears here by itself when its game or Blender window opens, a bot starts working, or its files change.</Empty></div>}
      {quiet.length > 0 && <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-1 border-t px-2 text-[13px]"><span className="px-2 text-faint">Quiet</span>{quiet.map((p) => <button key={p.id} type="button" onClick={() => onOpen(p.id)} className="h-8 rounded-lg px-2 text-soft transition-colors duration-150 hover:bg-raised hover:text-fg max-lg:h-11">{p.name}{lastChange(p) > 0 && <span className="text-faint">, {dateTime(new Date(lastChange(p)).toISOString())}</span>}</button>)}</div>}
    </div>
  );
}
