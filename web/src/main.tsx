import { Fragment, StrictMode, useCallback, useEffect, useMemo, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Columns2, FileText, ListVideo, MonitorPlay, Settings2, SquareSplitHorizontal } from 'lucide-react';
import type { ProjectState } from '@studio/shared/state';
import './index.css';
import { desktop, useUpdate } from './desktop';
import { LogPane } from './LogPane';
import { Checklist, doneCount, leftText } from './Checklist';
import { timeLeft } from './eta';
import { SignIn } from './SignIn';
import { connect, ShellContext, useNow, useStudio, type GoTarget, type LogTarget, type Shell, type View } from './store';
import { Button, Code, Empty, listKeys, Select } from './ui';
import { Files } from './views/Files';
import { needCount, Overview } from './views/Overview';
import { Review } from './views/Review';
import { Settings } from './views/Settings';
import { Tv } from './views/Tv';
import { Theater } from './views/Theater';
import { isLive, listed, Wall, type OpenProject } from './views/Wall';

const VIEWS: { id: View; label: string; icon: typeof ListVideo }[] = [
  { id: 'overview', label: 'Overview', icon: ListVideo },
  { id: 'theater', label: 'Theater', icon: MonitorPlay },
  { id: 'review', label: 'Review', icon: SquareSplitHorizontal },
  { id: 'files', label: 'Files', icon: FileText },
];

function useSaved<T extends string>(key: string, initial: T, ok: (v: string) => boolean = () => true) {
  const [v, set] = useState<T>(() => { const s = localStorage.getItem(key); return s !== null && ok(s) ? (s as T) : initial; });
  return [v, useCallback((n: T) => { localStorage.setItem(key, n); set(n); }, [key])] as const;
}

function ProjectLine({ p }: { p: ProjectState }) {
  const chats = useStudio().studio!.chats;
  const need = needCount(p), working = p.bots.filter((b) => b.status === 'running' && !b.stale).length;
  const now = useNow();
  if (!p.available) return <span className="block text-[12px] text-bad">Folder not found</span>;
  if (need) return <span className="block text-[12px] text-need">{need} {need === 1 ? 'needs' : 'need'} you</span>;
  return <span className="block text-[12px] text-faint">{working ? `${working} working` : isLive(p, chats, now) ? 'Live now' : p.bots.length ? 'Nothing running' : 'No bots reporting'}</span>;
}

/** Every chat's checklist, beside the views that do not show them already. */
function Checklists() {
  const now = useNow();
  const chats = useStudio().studio!.chats.filter((c) => c.steps.length > 0 && listed(c, now)).sort((a, b) => Number(a.status === 'idle') - Number(b.status === 'idle'));
  if (!chats.length) return null;
  return (
    <section aria-label="Checklists" className="min-h-0 flex-[3] overflow-auto border-t px-4 py-3">
      {chats.map((c) => { const left = timeLeft(c, now); return (
        <div key={c.id} className="pb-5 last:pb-0">
          <h2 className="flex gap-3 pb-1.5 text-[13px]"><span className="min-w-0 flex-1 truncate">{c.title || 'Claude chat'}</span><span className={`num shrink-0 ${c.status === 'waiting_approval' ? 'text-need' : 'text-faint'}`}>{c.status === 'waiting_approval' ? 'Needs you' : `${doneCount(c)} of ${c.steps.length}`}</span></h2>
          {left && <p className="num -mt-1 pb-1.5 text-[12px] text-soft">{leftText(left, c.status === 'running')}</p>}
          <Checklist chat={c} className="grid gap-1 text-[12.5px] leading-[18px]" />
        </div>
      ); })}
    </section>
  );
}

function App() {
  const { link, studio } = useStudio();
  const update = useUpdate();
  const [view, setView] = useSaved<View>('studio.view', 'overview', (v) => VIEWS.some((x) => x.id === v));
  const [projectId, setProjectId] = useSaved<string>('studio.project', '');
  const [split, setSplit] = useSaved<'on' | 'off'>('studio.split', 'off');
  const [settings, setSettings] = useState(false);
  const [target, setTarget] = useState<GoTarget | null>(null);
  /** Theater shows every live project, or one in detail. */
  const [focus, setFocus] = useState(false);
  const [log, setLog] = useState<LogTarget | null>(null);
  const [note, setNote] = useState<{ text: string; id: number } | null>(null);
  const project = studio?.projects.find((p) => p.id === projectId) ?? studio?.projects[0];
  const toast = useCallback((text: string) => setNote({ text, id: Date.now() }), []);
  const run = useCallback(async (a: Promise<unknown>, done?: string) => { try { await a; if (done) toast(done); return true; } catch (e) { toast((e as Error).message); return false; } }, [toast]);
  const go = useCallback((v: View, t?: GoTarget) => { setSettings(false); setTarget(t ?? null); setFocus(!!t); setView(v); }, [setView]);
  const open = useCallback((id: string) => { setLog(null); setTarget(null); setSettings(false); setFocus(true); setProjectId(id); }, [setProjectId]);
  // The Android app asks this when you go back: true means something was closed here.
  useEffect(() => {
    (window as { studioBack?: () => boolean }).studioBack = () => {
      if (!log && !settings && !focus) return false;
      if (log) setLog(null); else if (settings) setSettings(false); else setFocus(false);
      return true;
    };
  }, [log, settings, focus]);
  useEffect(() => { if (!note) return; const t = setTimeout(() => setNote(null), 5000); return () => clearTimeout(t); }, [note]);
  useEffect(() => desktop?.onGo((to) => { open(to.project); if (VIEWS.some((v) => v.id === to.view)) go(to.view as View); }), [open, go]);
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.altKey || e.metaKey || (e.target as HTMLElement).closest('input, textarea, select')) return;
      const v = VIEWS[Number(e.key) - 1];
      if (v) go(v.id);
      else if (e.key === 'Escape') { setLog(null); setSettings(false); setFocus(false); }
    };
    addEventListener('keydown', key);
    return () => removeEventListener('keydown', key);
  }, [go]);
  const total = studio?.projects.reduce((n, p) => n + needCount(p), 0) ?? 0;
  useEffect(() => { document.title = total ? `(${total}) Bot Studio` : 'Bot Studio'; }, [total]);
  const shell = useMemo<Shell | null>(() => (project ? { project, target, go, openLog: setLog, toast, run } : null), [project, target, go, toast, run]);

  if (link === 'locked') return <SignIn />;
  if (!studio) return <main className="drag grid h-dvh place-content-center text-soft">Starting…</main>;
  const showSettings = settings || !project;
  const splitOn = split === 'on' && !showSettings;
  const show: OpenProject = (id, v, t) => { open(id); if (v) go(v, t); };
  /** The first thing that waits for you, in any project. */
  const toNeed = () => {
    const p = studio.projects.find((x) => x === project && needCount(x)) ?? studio.projects.find((x) => needCount(x)), r = p?.reviews.find((x) => x.pending);
    if (p) { open(p.id); if (r) go('review', { review: r.task_id }); else go('overview'); }
  };
  const wall = view === 'theater' && !focus && !splitOn && !showSettings;
  const body = view === 'theater' && (focus || !splitOn) ? (focus ? <Theater compact={splitOn} /> : <Wall onOpen={show} />) : view === 'review' ? <Review /> : view === 'files' ? <Files /> : <Overview />;
  const pending = project?.reviews.filter((r) => r.pending).length ?? 0;
  const problem = link === 'lost' ? 'Connection lost. Trying again…' : studio.config_error;
  return (
    <div className="flex h-dvh max-lg:flex-col">
      {!wall && <aside className="flex w-[232px] shrink-0 flex-col border-r bg-rail max-lg:hidden">
        <h1 className="drag flex h-13 shrink-0 items-center px-4 text-[15px] font-semibold">Bot Studio</h1>
        <nav aria-label="Projects" onKeyDown={listKeys} className="min-h-0 flex-[2] overflow-auto px-2 pb-2">
          <ul className="grid gap-0.5">{studio.projects.map((p) => { const on = p === project && !showSettings && !wall; return <li key={p.id}><button type="button" data-item aria-current={on || undefined} onClick={() => open(p.id)} className={`block w-full rounded-lg px-2 py-1.5 text-left transition-colors duration-150 ${on ? 'bg-raised' : 'hover:bg-hover'}`}><span className="block truncate">{p.name}</span><ProjectLine p={p} /></button></li>; })}</ul>
        </nav>
        {!wall && !splitOn && <Checklists />}
        <div className="grid gap-0.5 p-2">
          {update.phase === 'ready' && <button type="button" onClick={() => void desktop!.installUpdate()} className="rounded-lg px-2 py-1.5 text-left transition-colors duration-150 hover:bg-hover"><span className="block">Restart to update</span><span className="block text-[12px] text-faint">Version {update.version} is ready</span></button>}
          <button type="button" aria-current={showSettings || undefined} onClick={() => setSettings(true)} className={`flex h-9 items-center gap-2 rounded-lg px-2 text-left transition-colors duration-150 ${showSettings ? 'bg-raised' : 'text-soft hover:bg-hover hover:text-fg'}`}><Settings2 />Settings</button>
        </div>
      </aside>}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="drag window-end flex h-13 shrink-0 items-center gap-1 border-b pl-2">
          {wall && <h1 className="shrink-0 px-2 text-[15px] font-semibold lg:mr-3">Bot Studio</h1>}
          {!wall && <Select aria-label="Project" value={showSettings ? '' : project.id} onChange={(e) => open(e.target.value)} className="flex-1 lg:hidden">{showSettings && <option value="">Settings</option>}{studio.projects.map((p) => <option key={p.id} value={p.id}>{p.name}{needCount(p) ? ` (${needCount(p)})` : ''}</option>)}</Select>}
          {showSettings ? <p className="px-2 max-lg:hidden">Settings</p> : <nav aria-label="Views" className="flex gap-1 max-lg:hidden">{VIEWS.map((v, i) => <Button key={v.id} variant={view === v.id ? 'plain' : 'quiet'} aria-current={view === v.id ? 'page' : undefined} title={`${v.label} (${i + 1})`} onClick={() => go(v.id)}>{v.label}{v.id === 'review' && pending > 0 && <span className="num text-need">{pending}</span>}</Button>)}</nav>}
          <span className={wall ? 'flex-1' : 'flex-1 max-lg:hidden'} />
          {wall && update.phase === 'ready' && <Button onClick={() => void desktop!.installUpdate()}>Restart to update</Button>}
          {total > 0 && !showSettings && <button type="button" onClick={toNeed} className="num h-8 shrink-0 rounded-lg bg-[#2a2417] px-3 text-[13px] font-medium text-need transition-colors duration-150 hover:bg-[#352d1b] max-lg:h-11">{total} {total === 1 ? 'needs' : 'need'} you</button>}
          {!showSettings && <Button variant={splitOn ? 'plain' : 'quiet'} aria-pressed={splitOn} title="Keep everything live beside any view" onClick={() => setSplit(split === 'on' ? 'off' : 'on')}><Columns2 />Split</Button>}
          <Button variant="quiet" className={wall ? '' : 'lg:hidden'} aria-label="Settings" onClick={() => setSettings(!settings)}><Settings2 /></Button>
        </header>
        {problem && <p role="alert" className="shrink-0 border-b px-4 py-2 text-bad">{problem}</p>}
        {showSettings || !shell ? <main className="min-h-0 flex-1 overflow-auto"><Settings run={run} /></main> : (
          <ShellContext value={shell}>
            <main className="min-h-0 flex-1 overflow-auto">
              {!project.available && !wall ? <Empty title={`${project.name} was not found`}><p>Looked in <Code>{project.path}</Code></p><p className="mt-2">Move the folder back, or disconnect it in Settings. This page updates by itself.</p></Empty>
                : splitOn ? <div className="grid min-h-0 lg:h-full lg:grid-cols-2"><div className="min-h-0 lg:border-r"><Wall onOpen={(id, v, t) => { show(id, v, t); if (!v) setView('theater'); }} /></div><div key={project.id} className="min-h-0 min-w-0 overflow-auto max-lg:border-t">{body}</div></div> : <Fragment key={wall ? 'wall' : project.id}>{body}</Fragment>}
            </main>
            {log && project.available && <LogPane target={log} />}
          </ShellContext>
        )}
      </div>
      <nav aria-label="Views" className="flex h-[calc(56px+env(safe-area-inset-bottom))] shrink-0 border-t bg-rail pb-[env(safe-area-inset-bottom)] lg:hidden">{VIEWS.map(({ id, label, icon: Icon }) => { const on = view === id && !showSettings; return <button key={id} type="button" aria-current={on ? 'page' : undefined} onClick={() => go(id)} className={`relative flex flex-1 flex-col items-center justify-center gap-1 text-[12px] leading-4 ${on ? 'text-fg' : 'text-faint'}`}><Icon />{label}{id === 'review' && pending > 0 && <span className="num absolute top-1.5 left-1/2 ml-3 text-need">{pending}</span>}</button>; })}</nav>
      <div aria-live="polite" className="pointer-events-none fixed inset-x-4 bottom-20 z-50 grid justify-items-center lg:bottom-6">{note && <p key={note.id} className="enter max-w-xl rounded-xl border bg-raised px-4 py-2.5 shadow-[0_8px_24px_rgb(0_0_0/0.4)]">{note.text}</p>}</div>
    </div>
  );
}

// The TV app opens this address. A TV reports 960 px across, which would get the phone layout.
const tv = new URLSearchParams(location.search).has('tv');
if (tv) document.querySelector('meta[name=viewport]')!.setAttribute('content', 'width=1040');
document.documentElement.classList.toggle('desktop', !!desktop);
void connect();
createRoot(document.getElementById('root')!).render(<StrictMode>{tv ? <Tv signIn={<SignIn />} /> : <App />}</StrictMode>);
