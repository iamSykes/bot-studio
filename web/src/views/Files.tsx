import { useEffect, useMemo, useState } from 'react';
import hljs from 'highlight.js/lib/core';
import diff from 'highlight.js/lib/languages/diff';
import json from 'highlight.js/lib/languages/json';
import lua from 'highlight.js/lib/languages/lua';
import markdown from 'highlight.js/lib/languages/markdown';
import type { FileEntry, GitInfo } from '@studio/shared/state';
import { clockTime, dateTime } from '../lib';
import { api, mediaUrl, projectUrl, useNow, useShell } from '../store';
import { Code, Empty, Select } from '../ui';
import { useProjectData } from './Overview';

hljs.registerLanguage('json', json); hljs.registerLanguage('markdown', markdown); hljs.registerLanguage('diff', diff); hljs.registerLanguage('lua', lua);
const LANG: Record<string, string> = { json: 'json', md: 'markdown', diff: 'diff', patch: 'diff', lua: 'lua', luau: 'lua' };
const GIT = 'git:changes';
const base = (p: string) => p.split('/').pop()!;

function Pane({ label, path, onPath, git, className = '' }: { label: string; path: string; onPath: (p: string) => void; git: GitInfo | null; className?: string }) {
  const { project } = useShell();
  const now = useNow();
  const [loaded, setLoaded] = useState<string | null>(null);
  const [error, setError] = useState('');
  const shot = project.screenshots.find((s) => s.path === path);
  const file: FileEntry | undefined = shot ?? project.artifacts.find((a) => a.path === path);
  useEffect(() => { setLoaded(null); setError(''); }, [path, project.id]);
  useEffect(() => {
    if (!file || shot) return;
    let gone = false;
    api<{ text: string }>(projectUrl(project, `artifact?path=${encodeURIComponent(path)}`)).then((r) => { if (!gone) { setLoaded(r.text); setError(''); } }).catch((e: Error) => { if (!gone) setError(e.message); });
    return () => { gone = true; };
  }, [project.id, path, file?.mtime, !!shot]);
  const text = path === GIT ? (git ? `${git.changed.join('\n')}\n\n${git.diff}${git.truncated ? '\n(cut off, the change is very large)' : ''}` : '') : loaded;
  const lang = path === GIT ? 'diff' : LANG[path.split('.').pop()!.toLowerCase()];
  const html = useMemo(() => (text !== null && lang && text.length < 400_000 ? hljs.highlight(text, { language: lang }).value : null), [text, lang]);
  const fresh = file && now - file.mtime < 6000;
  const diffs = project.artifacts.filter((a) => a.path.startsWith('.studio/diffs/')), files = project.artifacts.filter((a) => !diffs.includes(a));
  const pre = 'p-4 font-mono text-[12.5px] leading-5 whitespace-pre-wrap [overflow-wrap:anywhere] text-soft';
  return (
    <section className={`flex min-h-0 min-w-0 flex-col max-lg:h-[70dvh] ${className}`}>
      <header className="flex h-11 shrink-0 items-center gap-3 pr-4 pl-2">
        <Select aria-label={label} value={path} onChange={(e) => onPath(e.target.value)} className="flex-1">
          {files.length > 0 && <optgroup label="Project files">{files.map((f) => <option key={f.path} value={f.path}>{f.path}</option>)}</optgroup>}
          {(git || diffs.length > 0) && <optgroup label="Changes">{git && <option value={GIT}>Uncommitted changes ({git.changed.length})</option>}{diffs.map((f) => <option key={f.path} value={f.path}>{base(f.path)}</option>)}</optgroup>}
          {project.screenshots.length > 0 && <optgroup label="Pictures">{project.screenshots.map((f) => <option key={f.path} value={f.path}>{f.path.replace('.studio/screenshots/', '')}</option>)}</optgroup>}
        </Select>
        {file && <p className={`text-[13px] whitespace-nowrap ${fresh ? 'text-fg' : 'text-faint'}`}>{fresh ? 'Changed just now' : new Date(file.mtime).toDateString() === new Date(now).toDateString() ? clockTime(file.mtime) : dateTime(new Date(file.mtime).toISOString())}</p>}
      </header>
      <div tabIndex={0} className="min-h-0 flex-1 overflow-auto bg-well">
        {shot ? <img src={mediaUrl(project, shot.path, shot.mtime)} alt={base(shot.path)} className="mx-auto max-h-full max-w-full object-contain" />
          : path === GIT && !git?.changed.length ? <Empty title="Everything is committed" />
            : error ? <Empty title="This file could not be opened">{error}</Empty>
              : text === null ? <p className="p-4 text-faint">Loading…</p>
                : html !== null ? <pre className={pre} dangerouslySetInnerHTML={{ __html: html }} /> : <pre className={pre}>{text}</pre>}
      </div>
    </section>
  );
}

export function Files() {
  const { project, target } = useShell();
  const git = useProjectData<GitInfo>('git', '', 10_000);
  const all = [...project.artifacts, ...project.screenshots].map((f) => f.path);
  if (git) all.push(GIT);
  const [left, setLeft] = useState('');
  const [right, setRight] = useState(target?.file ?? '');
  useEffect(() => { if (target?.file) setRight(target.file); }, [target]);
  if (!all.length) return <Empty title="No files to show">Bot Studio looks for files such as <Code>brief.md</Code>, <Code>script.json</Code> and <Code>BUILD_STATE.md</Code>. Set <Code>artifacts</Code> for this project in studio.config.json to choose others.</Empty>;
  const l = all.includes(left) ? left : all[0]!;
  const r = all.includes(right) ? right : git?.changed.length ? GIT : (all.find((p) => p !== l) ?? l);
  return (
    <div className="flex min-h-0 flex-col lg:h-full">
      <div className="grid min-h-0 flex-1 lg:grid-cols-2"><Pane label="Left file" path={l} onPath={setLeft} git={git} className="lg:border-r" /><Pane label="Right file" path={r} onPath={setRight} git={git} className="max-lg:border-t" /></div>
      {project.screenshots.length > 0 && <div className="flex shrink-0 gap-2 overflow-x-auto border-t p-2">{project.screenshots.slice(0, 30).map((s) => <button key={s.path} type="button" onClick={() => setRight(s.path)} aria-pressed={r === s.path} aria-label={`Open ${s.path}`} title={s.path} className={`h-16 shrink-0 overflow-hidden rounded-md bg-well transition-opacity duration-150 ${r === s.path ? '' : 'opacity-60 hover:opacity-100'}`}><img loading="lazy" src={mediaUrl(project, s.path, s.mtime)} alt="" className="h-full w-auto" /></button>)}</div>}
    </div>
  );
}
