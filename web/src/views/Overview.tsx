import { useEffect, useMemo, useState } from 'react';
import { Pause, Play, SquareTerminal } from 'lucide-react';
import { isSession } from '@studio/shared/protocol';
import type { BotState, GitInfo, History, ProjectState } from '@studio/shared/state';
import { botName, clipFor, clockTime, duration, limitWindow, resumeQueue, ROLE } from '../lib';
import { api, mediaUrl, projectUrl, useNow, useShell, useStudio } from '../store';
import { botWord, Button, Code, Empty, PaneTitle } from '../ui';

export const needsYou = (p: ProjectState, b: BotState) => b.status === 'error' || b.status === 'waiting_approval' || b.stale || p.runs.some((r) => r.overdue && r.bot_id === b.bot_id);
/** Things waiting for a person, counted once each. */
export const needCount = (p: ProjectState) => p.bots.filter((b) => needsYou(p, b)).length + p.reviews.filter((r) => r.pending && !p.bots.some((b) => b.bot_id === r.bot_id && needsYou(p, b))).length;

export function useProjectData<T>(rest: string, key: string, every = 0) {
  const { project } = useShell();
  const [data, setData] = useState<T | null>(null);
  useEffect(() => {
    let gone = false;
    const load = () => void api<T>(projectUrl(project, rest)).then((h) => { if (!gone) setData(h); }).catch(() => {});
    const t = setTimeout(load, 200), i = every ? setInterval(load, every) : undefined;
    return () => { gone = true; clearTimeout(t); clearInterval(i); };
  }, [project.id, rest, key, every]);
  return data;
}

const BAND: Record<string, string> = { running: 'h-1 bg-fg/40', waiting_approval: 'h-1 bg-need', error: 'h-1 bg-bad', rate_limited: 'h-1.5 hatch', idle: 'h-px bg-fg/20' };

/** One bot's work as a track: status along the bottom, runs as clips, findings as marks. */
function Track({ bot, from, now, onRun }: { bot: BotState; from: number; now: number; onRun: (runId: string) => void }) {
  const { project } = useShell();
  const span = now - from;
  const at = (t: number) => Math.min(100, Math.max(0, ((t - from) / span) * 100));
  const end = bot.stale ? Date.parse(bot.updated_at) : now;
  const runs = project.runs.filter((r) => r.bot_id === bot.bot_id && (r.ended_at ? Date.parse(r.ended_at) : now) > from);
  const marks = project.findings.filter((f) => f.bot_id === bot.bot_id && Date.parse(f.ts) > from);
  return (
    <div className="relative h-full">
      {bot.lane.map((s, i) => {
        const a = s.at, b = bot.lane[i + 1]?.at ?? end;
        return BAND[s.status] && b > from && b > a ? <span key={s.at + s.status} className={`absolute bottom-2 ${BAND[s.status]}`} style={{ left: `${at(a)}%`, width: `${at(b) - at(a)}%` }} /> : null;
      })}
      {runs.map((r) => {
        const a = at(Date.parse(r.started_at)), b = at(r.ended_at ? Date.parse(r.ended_at) : now);
        return <button key={r.run_id} type="button" title={`${r.title}, ${clockTime(r.started_at)}`} aria-label={`Open ${r.title}`} onClick={() => onRun(r.run_id)} style={{ left: `min(${a}%, calc(100% - 4px))`, width: `max(4px, ${b - a}%)` }} className={`absolute top-2 bottom-4 overflow-hidden rounded-[3px] ${b - a > 7 ? 'px-1.5' : ''} text-left text-[12px] leading-4 whitespace-nowrap transition-colors duration-150 ${r.overdue ? 'bg-bad/30 text-fg hover:bg-bad/40' : 'bg-fg/14 text-soft hover:bg-fg/22 hover:text-fg'}`}>{b - a > 7 ? r.title : ''}</button>;
      })}
      {marks.map((f) => <span key={f.run_id + f.id} title={f.title} className={`pointer-events-none absolute top-1 bottom-4 w-0.5 ${f.severity === 'critical' ? 'bg-bad' : f.severity === 'warning' ? 'bg-fg' : 'bg-fg/35'}`} style={{ left: `${at(Date.parse(f.ts))}%` }} />)}
    </div>
  );
}

/** Wide: bot, track, status. Narrow (phone or split view): the track gets its own line. */
const COLS = 'grid grid-cols-[minmax(0,1fr)_auto] @3xl:grid-cols-[264px_minmax(0,1fr)_196px]';

function Row({ bot, from, now }: { bot: BotState; from: number; now: number }) {
  const title = useStudio().studio!.chats.find((c) => bot.bot_id === `claude-${c.id}`)?.title;
  const { project, openLog, go, run } = useShell();
  const need = needsYou(project, bot), late = project.runs.find((r) => r.overdue && r.bot_id === bot.bot_id);
  const review = project.reviews.find((r) => r.pending && (r.task_id === bot.waiting_task_id || r.bot_id === bot.bot_id));
  const limit = bot.status === 'rate_limited' ? limitWindow(bot) : null;
  const broken = bot.status === 'error' || bot.stale || late;
  const word = late ? 'Over time limit' : botWord(bot);
  const time = limit ? (limit.resume > now ? `Restarts in ${duration(limit.resume - now)}` : 'Restart due') : bot.stale ? `Last seen ${clockTime(bot.updated_at)}` : bot.status !== 'idle' && bot.task_started_at ? duration(now - Date.parse(bot.task_started_at)) : '';
  const openRun = (id: string) => { const f = project.findings.find((x) => x.run_id === id && clipFor(project, x)); go('theater', { run: id, finding: f }); };
  return (
    <li className={`${COLS} items-stretch border-t transition-colors duration-150 hover:bg-hover`}>
      <button type="button" data-item onClick={() => openLog({ bot: bot.bot_id })} title={bot.task} className="block w-full min-w-0 px-4 py-2 text-left">
        <span className="flex items-baseline gap-2"><span className="truncate font-medium">{title || bot.name}</span><span className="shrink-0 text-[12px] text-faint">{isSession(bot.bot_id) ? 'Claude' : ROLE[bot.role]}</span></span>
        <span className="block truncate text-[13px] text-soft">{bot.task || 'No task'}</span>
      </button>
      <div className="col-span-2 row-start-2 mx-4 h-9 min-w-0 @3xl:col-span-1 @3xl:col-start-2 @3xl:row-start-1 @3xl:mx-0 @3xl:h-auto @3xl:border-l"><Track bot={bot} from={from} now={now} onRun={openRun} /></div>
      <div className="flex items-center gap-1 pr-2 pl-3 @3xl:col-start-3">
        <p className="min-w-0 flex-1 text-[13px] max-@3xl:pr-2 max-@3xl:text-right"><span className={`block truncate ${broken ? 'text-bad' : need ? 'text-need' : 'text-soft'}`}>{word}</span>{time && <time className="block truncate text-[12px] text-faint">{time}</time>}</p>
        {review ? <Button onClick={() => go('review', { review: review.task_id })}>Review</Button> : (
          <>
            {!isSession(bot.bot_id) && <Button variant="quiet" className="px-2" aria-label={bot.paused ? `Resume ${bot.name}` : `Pause ${bot.name}`} title={bot.paused ? 'Resume' : 'Pause'} onClick={() => void run(api(projectUrl(project, `bots/${encodeURIComponent(bot.bot_id)}/control`), { action: bot.paused ? 'resume' : 'pause' }), bot.paused ? `Asked ${bot.name} to carry on` : `Asked ${bot.name} to pause at its next check`)}>{bot.paused ? <Play /> : <Pause />}</Button>}
            <Button variant="quiet" className="px-2" aria-label={`Log of ${bot.name}`} title="Log" onClick={() => openLog({ bot: bot.bot_id })}><SquareTerminal /></Button>
          </>
        )}
      </div>
    </li>
  );
}

const RULES = 'Report your work to Bot Studio. Read .studio/BOT_PROTOCOL.md and use the .studio/studio.mjs commands in it.';

export function Overview() {
  const { project, go, run } = useShell();
  const now = useNow();
  const [hours, setHours] = useState(1);
  const from = now - hours * 3600_000;
  const queue = resumeQueue(project).map((q) => q.bot);
  const need = project.bots.filter((b) => needsYou(project, b));
  const working = project.bots.filter((b) => !need.includes(b) && b.status === 'running');
  const idle = project.bots.filter((b) => !need.includes(b) && !queue.includes(b) && !working.includes(b));
  const loose = project.reviews.filter((r) => r.pending && !need.some((b) => b.bot_id === r.bot_id));
  const key = useMemo(() => JSON.stringify([project.bots.map((b) => [b.status, b.paused]), project.runs.map((r) => [r.status, r.overdue]), project.clips.length, project.reviews.map((r) => [r.revision, r.approval?.decided_at])]), [project]);
  const history = useProjectData<History>('history', key);
  const git = useProjectData<GitInfo>('git', '', 20_000);
  const groups: [string, BotState[]][] = [['Needs you', need], ['Working', working], ['Restarting next', queue], ['Idle', idle]];
  const pictures = project.screenshots.slice(0, 12);
  return (
    <div className="@container pb-8">
      {loose.map((r) => <div key={r.task_id} className="flex items-center gap-4 border-b px-4 py-2"><p className="min-w-0 flex-1"><span className="block truncate font-medium">{r.title}</span><span className="block text-[13px] text-need">Needs approval</span></p><Button onClick={() => go('review', { review: r.task_id })}>Review</Button></div>)}
      {project.bots.length ? (
        <section aria-label="Bots">
          <div className={`${COLS} h-11 items-center`}>
            <h2 className="px-4">Bots</h2>
            <div aria-hidden className="relative hidden h-full border-l @3xl:block">{[0, 25, 50, 75].map((p) => <time key={p} className="absolute top-3 border-l pl-2 text-[12px] text-faint" style={{ left: `${p}%` }}>{clockTime(from + (hours * 3600_000 * p) / 100)}</time>)}</div>
            <div role="group" aria-label="Time shown" className="flex justify-end gap-1 pr-2">{[1, 6].map((h) => <Button key={h} variant={h === hours ? 'plain' : 'quiet'} aria-pressed={h === hours} className="px-2.5" onClick={() => setHours(h)}>{h === 1 ? '1 hour' : '6 hours'}</Button>)}</div>
          </div>
          {groups.map(([title, bots]) => bots.length > 0 && (
            <div key={title}><h3 className={`border-t bg-rail px-4 py-1.5 text-[12px] ${title === 'Needs you' ? 'text-need' : 'text-faint'}`}>{title} <span className="num">{bots.length}</span></h3><ul>{bots.map((b) => <Row key={b.bot_id} bot={b} from={from} now={now} />)}</ul></div>
          ))}
        </section>
      ) : (
        <Empty title="No bots are reporting here yet">
          {project.has_rule ? <p>This project's rules already tell bots to report. They show up the next time one starts working here.</p> : <>
          <p>Give your bots this rule. They show up as soon as they start working.</p>
          <p className="my-3 rounded-lg bg-well px-3 py-2.5"><Code>{RULES}</Code></p>
          <Button onClick={() => void run(navigator.clipboard.writeText(RULES), 'Rule copied')}>Copy rule</Button></>}
        </Empty>
      )}
      {pictures.length > 0 && <section className="border-t"><PaneTitle aside={`Newest ${clockTime(pictures[0]!.mtime)}`}>Latest pictures</PaneTitle><div className="flex gap-2 overflow-x-auto px-4 pb-4">{pictures.map((s) => <button key={s.path} type="button" title={s.path} aria-label={`Open ${s.path}`} onClick={() => go('files', { file: s.path })} className="h-36 shrink-0 overflow-hidden rounded-md bg-well"><img loading="lazy" src={mediaUrl(project, s.path, s.mtime)} alt="" className="h-full w-auto max-w-80 object-cover" /></button>)}</div></section>}
      <div className={`grid border-t ${git ? '@3xl:grid-cols-2' : ''}`}>
        <section className={`min-w-0 ${git ? '@3xl:border-r' : ''}`}><PaneTitle>Activity</PaneTitle>
          {history?.events.length ? <ul className="max-h-72 overflow-auto pb-2">{history.events.slice(0, 40).map((e) => <li key={e.id} className="flex gap-3 px-4 py-1 text-[13px]"><time className="w-16 shrink-0 text-faint">{clockTime(e.ts)}</time><span className="min-w-0 text-soft">{e.message}</span></li>)}</ul> : <p className="px-4 pb-4 text-[13px] text-faint">What your bots do is listed here.</p>}
        </section>
        {git && <section className="min-w-0 max-@3xl:border-t"><PaneTitle aside={git.changed.length ? `${git.changed.length} uncommitted` : 'All committed'}>Commits on {git.branch || 'this version'}</PaneTitle>
          <ul className="max-h-72 overflow-auto pb-2">{git.commits.map((c) => <li key={c.hash} className="flex gap-3 px-4 py-1 text-[13px]"><time className="w-16 shrink-0 text-faint">{new Date(c.at).toDateString() === new Date(now).toDateString() ? clockTime(c.at) : new Date(c.at).toLocaleDateString([], { month: 'short', day: 'numeric' })}</time><span className="min-w-0 text-soft">{c.subject}</span></li>)}</ul></section>}
      </div>
      {project.issues.length > 0 && <section className="border-t"><PaneTitle>Files that could not be read</PaneTitle><ul>{project.issues.map((i) => <li key={i.file} className="px-4 pb-3 text-[13px]"><Code>{i.file}</Code><p className="text-soft">{i.message}</p></li>)}</ul></section>}
      {project.runs.some((r) => r.overdue && !project.bots.some((b) => b.bot_id === r.bot_id)) && <p className="px-4 text-bad">{project.runs.filter((r) => r.overdue).map((r) => `${r.title} (${botName(project, r.bot_id)}) is over its time limit`).join('. ')}</p>}
    </div>
  );
}
