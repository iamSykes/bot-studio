import { useCallback, useEffect, useState, type ReactNode } from 'react';
import type { SettingsInfo } from '@studio/shared/state';
import { desktop, useUpdate, type Prefs } from '../desktop';
import { api } from '../store';
import { Button, Code, Switch } from '../ui';

const Group = ({ title, children }: { title: string; children: ReactNode }) => <section className="border-t py-6 first:border-0 lg:grid lg:grid-cols-[160px_minmax(0,1fr)] lg:gap-8"><h2 className="mb-2">{title}</h2><div className="grid grid-cols-[minmax(0,1fr)] gap-4">{children}</div></section>;
const Line = ({ label, note, children }: { label: string; note?: ReactNode; children?: ReactNode }) => <div className="flex min-h-8 items-center justify-between gap-6"><div className="min-w-0"><p>{label}</p>{note && <p className="text-[13px] text-faint">{note}</p>}</div>{children}</div>;

function Minutes({ label, value, disabled, onSave }: { label: string; value: number; disabled: boolean; onSave: (seconds: number) => void }) {
  const [text, setText] = useState(String(value / 60));
  useEffect(() => setText(String(value / 60)), [value]);
  const save = () => { const n = Number(text); if (n >= 0.5 && n <= 1440) { if (n * 60 !== value) onSave(Math.round(n * 60)); } else setText(String(value / 60)); };
  return <span className="flex items-center gap-2 text-soft"><input aria-label={label} inputMode="decimal" disabled={disabled} value={text} onChange={(e) => setText(e.target.value)} onBlur={save} onKeyDown={(e) => { if (e.key === 'Enter') e.currentTarget.blur(); }} className="num h-8 w-16 rounded-lg bg-well px-2 text-right text-fg disabled:opacity-40" />minutes</span>;
}

function Updates() {
  const s = useUpdate();
  if (!desktop) return <Line label="Updates are in the Windows app" note="This page is open in a browser." />;
  const note = s.phase === 'checking' ? 'Checking…' : s.phase === 'current' ? 'You have the newest version' : s.phase === 'downloading' ? `Downloading ${s.version}, ${Math.round(s.percent)}%` : s.phase === 'ready' ? `Version ${s.version} is ready` : s.phase === 'error' ? <span className="text-bad">{s.message}</span> : 'Bot Studio checks by itself every few hours';
  return <Line label={`Version ${desktop.version}`} note={note}>{s.phase === 'ready' ? <Button variant="primary" onClick={() => void desktop!.installUpdate()}>Restart and update</Button> : <Button disabled={s.phase === 'checking' || s.phase === 'downloading'} onClick={() => void desktop!.checkForUpdate()}>Check for updates</Button>}</Line>;
}

const PHONE = {
  off: 'Works anywhere through Tailscale, only for devices signed in to your account',
  starting: 'Connecting to Tailscale…',
  sign_in: 'Sign in once to finish',
  ready: 'Your own Tailscale devices can connect from anywhere',
  error: 'Tailscale could not connect',
};

export function Settings({ run }: { run: (a: Promise<unknown>, done?: string) => Promise<boolean> }) {
  const [info, setInfo] = useState<SettingsInfo | null>(null);
  const [prefs, setPrefs] = useState<Prefs | null>(null);
  const [folder, setFolder] = useState('');
  const [removing, setRemoving] = useState<string | null>(null);
  const load = useCallback(() => void api<SettingsInfo>('/api/settings').then(setInfo).catch(() => {}), []);
  const waiting = info?.phone.state === 'starting' || info?.phone.state === 'sign_in';
  useEffect(() => { if (!waiting) return; const t = setInterval(load, 2000); return () => clearInterval(t); }, [waiting, load]);
  useEffect(() => { load(); if (desktop) void desktop.prefs().then(setPrefs); }, [load]);
  if (!info) return <p className="p-6 text-faint">Loading…</p>;
  const save = async (change: object) => { await run(api('/api/settings', change), 'Saved'); load(); };
  const add = async (path: string) => { if (path && (await run(api('/api/settings/projects', { path }), 'Project connected'))) setFolder(''); load(); };
  const off = !info.editable;
  return (
    <div className="mx-auto max-w-[760px] px-6 pb-12">
      {off && <p className="mt-4 text-soft">Settings can only be changed on the PC that runs Bot Studio</p>}
      <Group title="Projects">
        {info.projects.length === 0 && <p className="text-soft">Connect the folder of a game, mod or animation to start</p>}
        <ul className="grid grid-cols-[minmax(0,1fr)] gap-3 empty:hidden">{info.projects.map((p) => (
          <li key={p.id} className="flex items-center justify-between gap-4"><div className="min-w-0"><p className="truncate">{p.name}</p><p className="truncate text-[13px] text-faint" title={p.path}>{p.path}</p></div>
            {removing === p.id ? <span className="flex gap-1"><Button variant="quiet" onClick={() => setRemoving(null)}>Keep</Button><Button variant="danger" onClick={async () => { await run(api(`/api/settings/projects/${encodeURIComponent(p.id)}/remove`, {}), `${p.name} disconnected`); setRemoving(null); load(); }}>Disconnect</Button></span> : <Button variant="quiet" disabled={off} onClick={() => setRemoving(p.id)}>Disconnect</Button>}
          </li>
        ))}</ul>
        {removing && <p className="text-[13px] text-faint">The folder and everything in it stay where they are</p>}
        {desktop ? <div><Button disabled={off} onClick={async () => { const p = await desktop!.pickFolder(); if (p) void add(p); }}>Connect a folder</Button></div>
          : <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); void add(folder); }}><input aria-label="Project folder" placeholder="C:\Games\MyGame" disabled={off} value={folder} onChange={(e) => setFolder(e.target.value)} className="h-8 min-w-0 flex-1 rounded-lg bg-well px-3 placeholder:text-faint disabled:opacity-40" /><Button type="submit" disabled={off || !folder}>Connect</Button></form>}
      </Group>
      <Group title="Claude Code">
        <Line label="Show Claude sessions by themselves" note="Any Claude Code session that works on a connected project appears here"><Switch label="Show Claude sessions by themselves" disabled={off} on={info.claude.on} onChange={async (v) => { await run(api('/api/settings/claude', { on: v }), v ? 'Sessions report from now on' : 'Sessions no longer report'); load(); }} /></Line>
        <p className="text-[13px] text-faint">This adds hooks to <Code>{info.claude.file}</Code>. Your other hooks stay as they are</p>
      </Group>
      <Group title="Testing">
        <Line label="Record tests" note="Saves a clip of every QA and exploit run while the game window is open"><Switch label="Record tests" disabled={off} on={info.autoRecord} onChange={(v) => void save({ autoRecord: v })} /></Line>
        <Line label="Time limit for a run" note="You are told when a test or render takes longer"><Minutes label="Time limit for a run in minutes" value={info.watchdogSeconds} disabled={off} onSave={(v) => void save({ watchdogSeconds: v })} /></Line>
        <Line label="No signal after" note="How long a working bot may stay silent"><Minutes label="No signal after, in minutes" value={info.staleAfterSeconds} disabled={off} onSave={(v) => void save({ staleAfterSeconds: v })} /></Line>
      </Group>
      {desktop && prefs && <Group title="This PC">
        <Line label="Notifications" note="When a bot needs approval, stops, finds something critical or runs too long"><Switch label="Notifications" on={prefs.notify} onChange={(v) => void desktop!.setPrefs({ notify: v }).then(setPrefs)} /></Line>
        <Line label="Keep running when closed" note="Stays next to the clock, so tests are still recorded"><Switch label="Keep running when closed" on={prefs.background} onChange={(v) => void desktop!.setPrefs({ background: v }).then(setPrefs)} /></Line>
      </Group>}
      <Group title="Phone">
        <Line label="Open Bot Studio on my phone" note={PHONE[info.phone.state]}><Switch label="Open Bot Studio on my phone" disabled={off} on={info.phone.state !== 'off'} onChange={async (on) => { await run(api('/api/settings/phone', { on })); load(); }} /></Line>
        {info.phone.state === 'sign_in' && !off && <div><a href={info.phone.login} target="_blank" rel="noreferrer" className="inline-flex h-8 items-center rounded-lg bg-fg px-3 text-[13px] font-medium text-page">Sign in to Tailscale</a></div>}
        {info.phone.state === 'ready' && <p className="text-soft">Address: <Code>{info.phone.address}</Code></p>}
        {info.phone.state === 'error' && <p className="text-bad">{info.phone.error}</p>}
        {info.remoteAccess !== 'off' && <p className={info.pin ? 'text-soft' : 'text-bad'}>{info.remoteAccess === 'lan' ? 'Your home network can connect too' : 'Tailscale on this PC can connect too'}{info.pin ? ', with the PIN' : ', and no PIN is set'}</p>}
        <p className="text-[13px] text-faint">Settings file: <Code>{info.file}</Code></p>
      </Group>
      <Group title="Updates"><Updates /></Group>
    </div>
  );
}
