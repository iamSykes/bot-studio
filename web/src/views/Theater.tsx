import { useCallback, useEffect, useRef, useState } from 'react';
import { Circle, RefreshCw, Square } from 'lucide-react';
import type { Severity } from '@studio/shared/protocol';
import type { CaptureMethod, ClipState, FindingState, WindowInfo } from '@studio/shared/state';
import { botName, clipFor, clockTime, dateTime, duration } from '../lib';
import { api, mediaUrl, projectUrl, useNow, useShell, useStudio } from '../store';
import { Button, Code, listKeys, PaneTitle, runWord, Select, SEVERITY, severityInk } from '../ui';

const METHOD: Record<CaptureMethod, string> = { gfxcapture: 'Window', ddagrab: 'Screen area', gdigrab: 'Classic' };
type Playing = { clip: ClipState; at: number; key: number } | null;

function LiveImage({ src }: { src: string }) {
  const ref = useRef<HTMLImageElement>(null);
  // Clearing src closes the stream; browsers otherwise keep reading it after the image is gone.
  useEffect(() => { const el = ref.current; if (el) el.src = src; return () => { if (el) el.src = ''; }; }, [src]);
  return <img ref={ref} alt="Live view of the selected window" className="absolute inset-0 size-full object-contain" />;
}

function Stage() {
  const { project, run } = useShell();
  const { ffmpeg } = useStudio().studio!;
  const [nonce, setNonce] = useState(0);
  const cap = project.capture, shot = project.screenshots[0];
  if (!ffmpeg.available || !cap.target) return (
    <>
      {shot && <img src={mediaUrl(project, shot.path, shot.mtime)} alt="Newest picture from this project" className="absolute inset-0 size-full object-contain" />}
      <div className="absolute inset-x-0 bottom-0 flex flex-wrap items-center gap-x-4 gap-y-2 bg-well/90 px-4 py-3">
        <p className="min-w-0 flex-1">{ffmpeg.available ? 'Choose a window above to watch it live' : <>Live view needs ffmpeg. Run <Code>winget install Gyan.FFmpeg</Code>, then restart.</>}{shot && <span className="block text-[13px] text-faint">Showing the newest picture, {dateTime(new Date(shot.mtime).toISOString())}</span>}</p>
        {!ffmpeg.available && <Button onClick={() => void run(api('/api/ffmpeg/recheck', {}))}>Check again</Button>}
      </div>
    </>
  );
  if (cap.error && !cap.live) return <div className="absolute inset-0 grid place-content-center gap-3 p-6"><p>The live view stopped</p><p className="max-w-[56ch] text-soft">{cap.error}</p><div><Button onClick={() => setNonce((n) => n + 1)}>Try again</Button></div>{nonce > 0 && <LiveImage src={projectUrl(project, `stream?n=${nonce}`)} />}</div>;
  return <><LiveImage key={`${cap.target.hwnd}${cap.method}${nonce}`} src={projectUrl(project, `stream?w=${cap.target.hwnd}-${cap.method}-${nonce}`)} />{!cap.live && <p className="absolute inset-0 grid place-content-center text-soft">Opening the window…</p>}</>;
}

function Clip({ playing, onSeek }: { playing: NonNullable<Playing>; onSeek: (at: number) => void }) {
  const { project } = useShell();
  const video = useRef<HTMLVideoElement>(null);
  const [length, setLength] = useState(0);
  const [failed, setFailed] = useState(false);
  const { clip, at, key } = playing;
  const seek = useCallback(() => { const v = video.current; if (v && v.readyState > 0) { v.currentTime = Math.max(0, at - 2); void v.play().catch(() => {}); } }, [at, key]);
  useEffect(seek, [seek]);
  useEffect(() => { setFailed(false); setLength(0); }, [clip.path]);
  const marks = project.findings.flatMap((f) => { const hit = clipFor(project, f); return hit?.clip.path === clip.path ? [{ f, at: hit.at }] : []; });
  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="relative min-h-0 flex-1">
        <video ref={video} src={mediaUrl(project, clip.path)} controls muted playsInline onError={() => setFailed(true)} onLoadedMetadata={(e) => { setLength(e.currentTarget.duration); seek(); }} className="absolute inset-0 size-full object-contain" />
        {failed && <p className="absolute inset-0 grid place-content-center bg-well text-soft">This clip cannot be played. The file may be damaged or gone.</p>}
      </div>
      {marks.length > 0 && <div className="relative mx-4 h-8 shrink-0"><span className="absolute inset-x-0 top-1/2 h-px bg-fg/20" />{length > 0 && marks.map((m) => <button key={m.f.run_id + m.f.id} type="button" title={`${duration(m.at * 1000)} ${m.f.title}`} aria-label={`Go to ${m.f.title}`} onClick={() => onSeek(m.at)} style={{ left: `${Math.min(100, (m.at / length) * 100)}%` }} className="group absolute inset-y-0 w-4 -translate-x-1/2"><span className={`mx-auto block h-5 w-1 rounded-sm transition-transform duration-150 group-hover:scale-y-125 ${m.f.severity === 'critical' ? 'bg-bad' : m.f.severity === 'warning' ? 'bg-fg' : 'bg-faint'}`} /></button>)}</div>}
    </div>
  );
}

function Source() {
  const { project, run, toast } = useShell();
  const { ffmpeg } = useStudio().studio!;
  const now = useNow();
  const [windows, setWindows] = useState<WindowInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const cap = project.capture;
  const refresh = useCallback(() => { setBusy(true); api<WindowInfo[]>('/api/windows').then(setWindows).catch((e: Error) => toast(e.message)).finally(() => setBusy(false)); }, [toast]);
  useEffect(() => { if (ffmpeg.available) refresh(); }, [ffmpeg.available, refresh]);
  if (!ffmpeg.available) return null;
  const pick = async (hwnd: string | null, method?: CaptureMethod) => { setBusy(true); await run(api(projectUrl(project, 'capture'), { hwnd, method })); setBusy(false); };
  const option = (w: WindowInfo) => <option key={w.hwnd} value={w.hwnd}>{w.title}{w.minimized ? ' (minimized)' : ''}</option>;
  const games = windows?.filter((w) => w.suggested) ?? [], others = windows?.filter((w) => !w.suggested) ?? [];
  const locked = busy || !!cap.recording;
  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-1 px-2 max-lg:py-1">
      <Select aria-label="Window to watch" className="min-w-40 flex-1" disabled={locked} value={cap.target?.hwnd ?? ''} onChange={(e) => void pick(e.target.value || null)}>
        <option value="">{windows ? 'Choose a window' : 'Looking for windows…'}</option>
        {cap.target && !windows?.some((w) => w.hwnd === cap.target?.hwnd) && <option value={cap.target.hwnd}>{cap.target.title}</option>}
        {games.length > 0 && <optgroup label="Games and tools">{games.map(option)}</optgroup>}
        <optgroup label="Other windows">{others.map(option)}</optgroup>
      </Select>
      <Button variant="quiet" className="px-2" aria-label="Look for windows again" title="Look for windows again" disabled={busy} onClick={refresh}><RefreshCw /></Button>
      {cap.target && <Select aria-label="Capture method" title="Black picture? Try another method" disabled={locked} value={cap.method ?? ''} onChange={(e) => void pick(cap.target!.hwnd, e.target.value as CaptureMethod)}>{ffmpeg.methods.map((m) => <option key={m} value={m}>{METHOD[m]}</option>)}</Select>}
      {cap.recording ? <Button variant="danger" onClick={() => void run(api(projectUrl(project, 'record'), { action: 'stop' }), 'Clip saved')}><Square className="fill-current" />Stop <time>{duration(now - Date.parse(cap.recording.started_at))}</time></Button>
        : <Button disabled={!cap.target} onClick={() => void run(api(projectUrl(project, 'record'), { action: 'start' }))}><Circle className="fill-bad text-bad" />Record</Button>}
    </div>
  );
}

function Feed({ selected, onPick }: { selected: string | null; onPick: (f: FindingState) => void }) {
  const { project } = useShell();
  const [filter, setFilter] = useState<Severity | 'all'>('all');
  const shown = project.findings.filter((f) => filter === 'all' || f.severity === filter);
  return (
    <section aria-label="Findings" className="flex min-h-0 flex-col">
      <header className="flex h-11 shrink-0 items-center justify-between pr-2 pl-4"><h2>Findings</h2>
        <Select aria-label="Severity" value={filter} onChange={(e) => setFilter(e.target.value as typeof filter)}><option value="all">All {project.findings.length}</option>{(['critical', 'warning', 'info'] as const).map((s) => <option key={s} value={s}>{SEVERITY[s]} {project.findings.filter((f) => f.severity === s).length}</option>)}</Select>
      </header>
      {shown.length ? <ul onKeyDown={listKeys} className="min-h-0 flex-1 overflow-auto border-t">{shown.map((f) => {
        const key = `${f.run_id}/${f.id}`, on = selected === key, hit = clipFor(project, f);
        return (
          <li key={key} className="border-b"><button type="button" data-item aria-pressed={on} onClick={() => onPick(f)} className={`block w-full px-4 py-2.5 text-left transition-colors duration-150 ${on ? 'bg-raised' : 'hover:bg-hover'}`}>
            <span className="flex justify-between gap-3 text-[12px]"><span className={severityInk(f.severity)}>{SEVERITY[f.severity]}, {f.type.replace('_', ' ')}</span><time className="text-faint">{clockTime(f.ts)}</time></span>
            <span className="mt-0.5 block font-medium">{f.title}</span>
            {f.detail && <span className={`text-[13px] text-soft ${on ? 'block whitespace-pre-line' : 'line-clamp-1'}`}>{f.detail}</span>}
            <span className="num block text-[12px] text-faint">{botName(project, f.bot_id)}{hit ? `, at ${duration(hit.at * 1000)} in the clip` : ', not recorded'}</span>
          </button></li>
        );
      })}</ul> : <p className="border-t px-4 py-3 text-[13px] text-faint">{project.findings.length ? 'Nothing at this level' : 'Crashes, clipping and exploits are listed here when testers find them.'}</p>}
    </section>
  );
}

function Runs({ playing, onPlay }: { playing: Playing; onPlay: (c: ClipState) => void }) {
  const { project } = useShell();
  const now = useNow();
  const clipOf = (id: string) => project.clips.find((c) => c.run_id === id);
  const rows = [
    ...project.runs.map((r) => ({ key: r.run_id, at: Date.parse(r.started_at), title: r.title, who: botName(project, r.bot_id), word: runWord(r), bad: r.overdue || r.status === 'failed', length: (r.ended_at ? Date.parse(r.ended_at) : now) - Date.parse(r.started_at), clip: clipOf(r.run_id), note: r.summary })),
    ...project.clips.filter((c) => !project.runs.some((r) => r.run_id === c.run_id)).map((c) => ({ key: c.path, at: Date.parse(c.started_at), title: c.title, who: 'Recording', word: '', bad: false, length: c.has_times ? Date.parse(c.ended_at) - Date.parse(c.started_at) : 0, clip: c as ClipState | undefined, note: undefined as string | undefined })),
  ].sort((a, b) => b.at - a.at);
  return (
    <section aria-label="Runs" className="flex min-h-0 flex-col border-t lg:h-56 lg:shrink-0">
      <PaneTitle>Runs and clips</PaneTitle>
      {rows.length ? <ul onKeyDown={listKeys} className="min-h-0 flex-1 overflow-auto">{rows.map((r) => (
        <li key={r.key}><button type="button" data-item disabled={!r.clip} title={r.note} onClick={() => r.clip && onPlay(r.clip)} className={`grid w-full grid-cols-[minmax(0,1fr)_auto_3.5rem] items-center gap-4 border-t px-4 py-1.5 text-left text-[13px] transition-colors duration-150 enabled:hover:bg-hover lg:grid-cols-[minmax(0,1fr)_7rem_6rem_3.5rem_4rem] ${playing && playing.clip === r.clip ? 'bg-raised' : ''}`}>
          <span className="truncate text-fg">{r.title}</span><span className="truncate text-faint max-lg:hidden">{r.who}</span><span className={r.bad ? 'text-bad' : 'text-soft'}>{r.word}</span><time className="text-right text-soft">{duration(r.length)}</time><span className="text-right text-faint max-lg:hidden">{r.clip ? 'Play' : 'No clip'}</span>
        </button></li>
      ))}</ul> : <p className="px-4 pb-4 text-[13px] text-faint">Test runs are listed here, with a clip when a window was being watched.</p>}
    </section>
  );
}

export function Theater({ compact = false }: { compact?: boolean }) {
  const { project, openLog, target } = useShell();
  const [playing, setPlaying] = useState<Playing>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const cap = project.capture;
  const play = (clip: ClipState, at = 2) => setPlaying({ clip, at, key: Date.now() });
  const pick = (f: FindingState) => {
    setSelected(`${f.run_id}/${f.id}`);
    const hit = clipFor(project, f);
    if (hit) play(hit.clip, hit.at);
    openLog({ bot: f.bot_id, line: f.log_line, match: f.log_match ?? (f.log_line ? undefined : f.title) });
  };
  useEffect(() => {
    if (!target?.run) return;
    const clip = project.clips.find((c) => c.run_id === target.run);
    if (clip) play(clip);
    if (target.finding) setSelected(`${target.finding.run_id}/${target.finding.id}`);
  }, [target]);
  return (
    <div className={`min-h-0 lg:h-full ${compact ? 'flex flex-col' : 'grid lg:grid-cols-[minmax(0,1fr)_336px]'}`}>
      <div className={`flex min-h-0 min-w-0 flex-col ${compact ? 'shrink-0' : ''}`}>
        <Source />
        <div className={`relative w-full bg-well max-lg:aspect-video ${compact ? 'aspect-video' : 'min-h-0 lg:flex-1'}`}>{playing ? <Clip playing={playing} onSeek={(at) => play(playing.clip, at)} /> : <Stage />}</div>
        <footer className="flex min-h-11 shrink-0 items-center gap-4 pr-2 pl-4 text-[13px]">
          {playing ? <><p className="min-w-0 flex-1 truncate">{playing.clip.title}{playing.clip.has_times && <span className="text-faint">, {dateTime(playing.clip.started_at)}</span>}</p><Button onClick={() => setPlaying(null)}>Back to live</Button></>
            : <><p className="min-w-0 flex-1 truncate text-soft">{cap.target?.title ?? 'No window chosen'}</p>{cap.recording && <span className="flex items-center gap-2 pr-2 text-bad"><span className="lamp size-2 rounded-full bg-bad" />{cap.recording.auto ? 'Recording this test' : 'Recording'}</span>}{cap.live && <span className="num pr-2 text-faint">{cap.fps} fps</span>}</>}
        </footer>
        {!compact && <Runs playing={playing} onPlay={(c) => play(c)} />}
      </div>
      <div className={`flex min-h-0 min-w-0 flex-col ${compact ? 'flex-1 border-t' : 'max-lg:border-t lg:border-l'}`}><Feed selected={selected} onPick={pick} /></div>
    </div>
  );
}
