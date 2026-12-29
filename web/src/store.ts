import { createContext, useContext, useSyncExternalStore } from 'react';
import type { FindingState, LogLine, ProjectState, ServerMessage, StudioState } from '@studio/shared/state';

type Link = 'connecting' | 'open' | 'lost' | 'locked';
interface Snapshot { link: Link; studio: StudioState | null; logs: Record<string, Record<string, LogLine[]>> }

let current: Snapshot = { link: 'connecting', studio: null, logs: {} };
const listeners = new Set<() => void>();
const set = (next: Partial<Snapshot>) => { current = { ...current, ...next }; listeners.forEach((l) => l()); };
const subscribe = (l: () => void) => { listeners.add(l); return () => { listeners.delete(l); }; };
export const useStudio = () => useSyncExternalStore(subscribe, () => current);

let retry = 500;
export async function connect() {
  try {
    const s = (await (await fetch('/api/session')).json()) as { locked: boolean };
    if (s.locked) { set({ link: 'locked' }); return; }
  } catch { again(); return; }
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  ws.onmessage = (e) => { retry = 500; receive(JSON.parse(e.data as string) as ServerMessage); };
  ws.onclose = again;
}
function again() {
  set({ link: current.studio ? 'lost' : 'connecting' });
  setTimeout(() => void connect(), retry);
  retry = Math.min(retry * 1.6, 5000);
}
/** The dashboard this page came from. After an update the PC hands out another one, so the page loads itself again. */
let page = '';
const typing = () => !!document.activeElement?.matches('input:not([type=range]), textarea') || [...document.querySelectorAll('textarea')].some((e) => e.value !== '');
function refresh() {
  if (typing()) setTimeout(refresh, 3000); // never throw away a half-written comment
  else location.reload();
}
function receive(m: ServerMessage) {
  if (m.type === 'snapshot') {
    if (!page) page = m.page;
    else if (m.page && m.page !== page) { page = m.page; refresh(); }
    set({ link: 'open', studio: m.state, logs: m.logs });
  }
  else if (!current.studio) return;
  else if (m.type === 'studio') set({ studio: { ...m.state, projects: current.studio.projects, chats: current.studio.chats } });
  else if (m.type === 'chats') set({ studio: { ...current.studio, chats: m.chats } });
  else if (m.type === 'project') set({ studio: { ...current.studio, projects: current.studio.projects.map((p) => (p.id === m.project.id ? m.project : p)) } });
  else {
    const proj = current.logs[m.project] ?? {};
    const lines = [...(m.reset ? [] : (proj[m.bot] ?? [])), ...m.lines].slice(-1000);
    set({ logs: { ...current.logs, [m.project]: { ...proj, [m.bot]: lines } } });
  }
}

export async function api<T = unknown>(path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, body === undefined ? undefined : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  } catch { throw new Error('The studio server is not answering. Restart Bot Studio.'); }
  const data = (await res.json().catch(() => ({}))) as T & { error?: string };
  if (res.status === 401 && path !== '/api/login') set({ link: 'locked' });
  if (!res.ok) throw new Error(data.error ?? `The request failed (${res.status}).`);
  return data;
}

export const projectUrl = (p: Pick<ProjectState, 'id'>, rest: string) => `/api/projects/${encodeURIComponent(p.id)}/${rest}`;
export const mediaUrl = (p: Pick<ProjectState, 'id'>, path: string, version?: string | number) =>
  projectUrl(p, `media?path=${encodeURIComponent(path)}${version === undefined ? '' : `&v=${encodeURIComponent(version)}`}`);

export interface LogTarget { bot: string; line?: number; match?: string }
export type View = 'overview' | 'theater' | 'review' | 'files';
/** What a view should show when another one sends you there. */
export interface GoTarget { run?: string; finding?: FindingState; review?: string; file?: string }
export interface Shell {
  project: ProjectState;
  target: GoTarget | null;
  go: (view: View, target?: GoTarget) => void;
  openLog: (t: LogTarget | null) => void;
  toast: (message: string) => void;
  run: (action: Promise<unknown>, done?: string) => Promise<boolean>;
}
export const ShellContext = createContext<Shell | null>(null);
export function useShell() { const s = useContext(ShellContext); if (!s) throw new Error('ShellContext is missing'); return s; }

let clock = Date.now();
const ticks = new Set<() => void>();
setInterval(() => { clock = Date.now(); ticks.forEach((t) => t()); }, 1000);
export const useNow = () => useSyncExternalStore((l) => { ticks.add(l); return () => { ticks.delete(l); }; }, () => clock);
