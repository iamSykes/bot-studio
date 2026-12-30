import fs from 'node:fs';
import path from 'node:path';
import { watch, type FSWatcher } from 'chokidar';
import { Approval, Clip, Control, Finding, Heartbeat, isSession, Review, Run, Test, type Decision } from '@studio/shared/protocol';
import type { ChatRun, LaneStep, StudioAlert, ClipState, FileEntry, LogLine, ProjectState, ReviewState } from '@studio/shared/state';
import { Capture, type FfmpegInfo, type RawWindow } from './capture.ts';
import { describeError, ROOT, type Config, type ProjectConfig } from './config.ts';
import type { Store } from './db.ts';
import { readText, resolveInside, toPosix, writeJsonAtomic } from './files.ts';
import { LogTail } from './logs.ts';
import { Results } from './tests.ts';

const DIRS = ['heartbeats', 'logs', 'runs', 'tests', 'findings', 'reviews', 'approvals', 'control', 'screenshots', 'playblasts', 'recordings', 'diffs'];
const LANE_MS = 6 * 3600_000;
/** Folders that change without anyone working on the project. */
const NOISE = /(^|\/)(\.[^/]*|node_modules|build|out|bin|target|run|logs|dist|__pycache__)(\/|$)|\.(tmp|lock|log|blend\d+|pyc)$|~$/i;
export const IMAGE = /\.(png|jpe?g|webp|gif|svg)$/i;
export const VIDEO = /\.(mp4|webm)$/i;

export class DecisionError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

interface Hooks {
  config: () => Config;
  ffmpeg: () => FfmpegInfo;
  store: Store;
  changed: (p: Project) => void;
  log: (p: Project, bot: string, lines: LogLine[], reset: boolean) => void;
  alert: (a: StudioAlert) => void;
}

type JsonKind = 'heartbeats' | 'runs' | 'reviews' | 'approvals' | 'control';
const SCHEMAS = { heartbeats: Heartbeat, runs: Run, reviews: Review, approvals: Approval, control: Control } as const;

export class Project {
  readonly cfg: ProjectConfig;
  readonly studio: string;
  private windows = new Map<string, Capture>();
  private captureDeps: ConstructorParameters<typeof Capture>[2];
  readonly logs = new Map<string, LogTail>();
  private hooks: Hooks;
  private watcher: FSWatcher | null = null;
  private ready = false;
  private closed = false;
  private bots = new Map<string, Heartbeat>();
  private runs = new Map<string, Run>();
  private tests = new Map<string, Results>();
  private chatRuns: ChatRun[] = [];
  private findings = new Map<string, Finding[]>();
  private reviews = new Map<string, Review>();
  private approvals = new Map<string, Approval>();
  private controls = new Map<string, Control>();
  private clips = new Map<string, Clip>();
  private videos = new Map<string, FileEntry>();
  private shots = new Map<string, FileEntry>();
  private artifacts: FileEntry[] = [];
  private issues = new Map<string, string>();
  private retries = new Map<string, NodeJS.Timeout>();
  private notify: NodeJS.Timeout | null = null;
  private flags = '';
  private alerted = new Set<string>();
  private lanes = new Map<string, LaneStep[]>();
  private galleryDirs = new Map<string, { mtime: number; files: FileEntry[]; videos: string[] }>();
  private previews: FileEntry[] = [];
  private sizes = new Map<string, number>();
  private gallery: FileEntry[] = [];
  private ticks = 0;
  private hasRule = false;
  private tree: fs.FSWatcher | null = null;
  private touched = new Set<string>();
  private activity: { path: string; at: number }[] = [];

  constructor(cfg: ProjectConfig, hooks: Hooks) {
    this.cfg = cfg;
    this.hooks = hooks;
    this.studio = path.join(cfg.path, '.studio');
    this.captureDeps = {
      dir: path.join(this.studio, 'recordings'),
      ffmpeg: hooks.ffmpeg,
      maxClipSeconds: () => hooks.config().maxClipSeconds,
      changed: () => this.touch(),
      saved: (c) => this.event('recording', `Saved clip ${c.file}`),
      failed: (m) => this.event('recording_failed', m),
    };
  }

  private event(type: string, message: string, bot: string | null = null) {
    if (!this.closed) this.hooks.store.event(this.cfg.id, type, message, bot);
  }

  private alert(kind: StudioAlert['kind'], title: string, body: string) { if (this.ready && !this.closed) this.hooks.alert({ kind, title, body, project: this.cfg.id }); }

  private step(bot: string, status: LaneStep['status'], at: number) {
    const lane = this.lanes.get(bot) ?? [], last = lane.at(-1);
    if (last?.status === status) return;
    const s = { status, at: Math.max(at, last?.at ?? 0) };
    this.lanes.set(bot, [...lane.filter((x, i) => i === lane.length - 1 || x.at > Date.now() - LANE_MS), s]);
    this.hooks.store.lane(this.cfg.id, bot, status, s.at);
  }

  /** Puts the current protocol and helper where bots can find them. */
  private installBotFiles() {
    for (const [from, to] of [['BOT_PROTOCOL.md', 'BOT_PROTOCOL.md'], ['bot/studio.mjs', 'studio.mjs']] as const) {
      const want = fs.readFileSync(path.join(ROOT, from)), target = path.join(this.studio, to);
      if (!fs.existsSync(target) || !fs.readFileSync(target).equals(want)) fs.writeFileSync(target, want);
    }
  }

  /** Starts watching once the project folder exists. The folder itself is never created. */
  async open() {
    if (this.watcher || this.closed || !fs.existsSync(this.cfg.path)) return;
    for (const d of DIRS) fs.mkdirSync(path.join(this.studio, d), { recursive: true });
    const ignore = path.join(this.studio, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '*\n');
    this.installBotFiles();
    for (const { bot_id, ...s } of this.hooks.store.lanes(this.cfg.id, Date.now() - LANE_MS)) this.lanes.set(bot_id, [...(this.lanes.get(bot_id) ?? []), s]);
    const w = watch(this.studio, {
      // chokidar passes forward slashes here, even on Windows.
      ignored: (p) => { const rel = toPosix(path.relative(this.studio, path.resolve(p))); return path.posix.basename(rel).startsWith('.') || rel.startsWith('playblasts/'); },
    });
    this.watcher = w;
    w.on('add', (f) => this.onFile(f)).on('change', (f) => this.onFile(f)).on('unlink', (f) => this.onRemove(f));
    w.on('error', (e) => { this.issues.set('.studio', `Folder watching failed: ${describeError(e)}`); this.touch(); });
    await new Promise<void>((r) => w.once('ready', () => r()));
    await Promise.all([...this.logs.values()].map((l) => l.update()));
    if (this.closed) return;
    this.tree = fs.watch(this.cfg.path, { recursive: true }, (_e, name) => { if (name && this.touched.size < 200 && !NOISE.test(toPosix(name))) this.touched.add(toPosix(name)); });
    this.tree.on('error', (e) => { this.tree?.close(); this.tree = null; console.error(`[${this.cfg.id}] ${describeError(e)}`); });
    this.ready = true;
    this.scanArtifacts();
    this.scanGallery();
    this.touch();
  }

  async close() {
    if (this.ready) for (const b of this.bots.keys()) this.step(b, 'off', Date.now());
    this.closed = true;
    for (const t of this.retries.values()) clearTimeout(t);
    if (this.notify) clearTimeout(this.notify);
    this.tree?.close();
    await Promise.all([...this.windows.values()].map((c) => c.close()));
    await this.watcher?.close();
  }

  /** Called every 2 seconds with the open windows that belong to this project. Each one gets its own live view. */
  follow(mine: (RawWindow & { place: string })[]) {
    const method = this.hooks.ffmpeg().methods[0];
    if (!this.ready || this.closed || !method) return;
    const open = mine.filter((w) => !w.minimized);
    for (const c of this.windows.values()) if (!open.some((w) => w.hwnd === c.id) && !c.recording) { this.windows.delete(c.id); void c.close(); this.touch(); }
    let fresh: Capture | null = null;
    for (const w of open) {
      const known = this.windows.get(w.hwnd);
      if (known) { known.rename(w.title, w.place); continue; }
      fresh = new Capture(w, method, this.captureDeps);
      this.windows.set(w.hwnd, fresh);
      this.touch();
    }
    if (!fresh || this.recording) return;
    // Bots often start a test first and the game after it, so catch up on a test that is already running.
    const run = [...this.runs.values()].find((r) => this.isTest(r) && r.status === 'running' && !this.overdue(r) && ![...this.clips.values()].some((c) => c.run_id === r.run_id));
    // A window that opens while a chat runs tests was most likely opened by them. One that was open before says nothing.
    const chat = run ? undefined : this.chatRuns.find((r) => r.status === 'running'), by = run ? { run_id: run.run_id, title: run.title } : chat && { run_id: chat.id, title: chat.title };
    if (by && this.hooks.config().autoRecord) fresh.startRecording({ ...by, auto: true }).catch(() => {});
  }
  /** Tests that Claude chats run in this project. A clip of them stays only when something failed. */
  chatTests(runs: ChatRun[]) { this.chatRuns = runs; if (this.recording?.recording?.auto) this.syncRecording(); }
  private get recording() { return [...this.windows.values()].find((c) => c.recording); }
  window(id: string) { return this.windows.get(id); }

  /** Turns file events into a short list of what changed. Reading a file also raises events, so its times decide. */
  private readActivity() {
    if (!this.touched.size) return false;
    const fresh = [...this.touched].flatMap((p) => {
      try { const s = fs.statSync(path.join(this.cfg.path, p)), at = Math.max(s.mtimeMs, s.birthtimeMs); return s.isFile() && Date.now() - at < 60_000 ? [{ path: p, at }] : []; } catch { return []; }
    }).filter((f) => !this.activity.some((a) => a.path === f.path && a.at === f.at));
    this.touched.clear();
    if (!fresh.length) return false;
    this.activity = [...fresh, ...this.activity.filter((a) => !fresh.some((f) => f.path === a.path))].sort((a, b) => b.at - a.at).slice(0, 8);
    return true;
  }

  private touch() {
    if (this.notify || this.closed) return;
    this.notify = setTimeout(() => { this.notify = null; this.hooks.changed(this); }, 40);
  }

  private split(file: string): [string, string] | null {
    const parts = toPosix(path.relative(this.studio, file)).split('/');
    return parts.length === 2 ? [parts[0]!, parts[1]!] : null;
  }

  private onFile(file: string, attempt = 0) {
    const at = this.split(file);
    if (!at || this.closed) return;
    const [dir, name] = at;
    const rel = `${dir}/${name}`;
    const old = this.retries.get(rel);
    if (old) { clearTimeout(old); this.retries.delete(rel); }
    try {
      if (dir === 'logs') { if (name.endsWith('.log')) this.tail(name.slice(0, -4), file); return; }
      if (dir === 'findings') { if (name.endsWith('.jsonl')) this.readFindings(name.slice(0, -6), file, rel); }
      else if (dir === 'tests') { if (name.endsWith('.jsonl')) this.readTests(name.slice(0, -6), file, rel); }
      else if (dir === 'screenshots' || dir === 'recordings') this.readMedia(dir, name, file);
      else if (dir in SCHEMAS) { if (name.endsWith('.json')) this.readJson(dir as JsonKind, name.slice(0, -5), file); }
      else return;
      if (dir !== 'findings' && dir !== 'tests') this.issues.delete(rel);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return;
      // A bot may be halfway through writing: look again before calling the file broken.
      if (attempt < 4) { this.retries.set(rel, setTimeout(() => { this.retries.delete(rel); this.onFile(file, attempt + 1); }, 150)); return; }
      this.issues.set(rel, describeError(e));
    }
    this.touch();
  }

  private onRemove(file: string) {
    const at = this.split(file);
    if (!at) return;
    const [dir, name] = at;
    const base = name.replace(/\.[^.]+$/, '');
    this.issues.delete(`${dir}/${name}`);
    if (dir === 'heartbeats') this.bots.delete(base);
    else if (dir === 'runs') { this.runs.delete(base); this.syncRecording(); }
    else if (dir === 'findings') this.findings.delete(base);
    else if (dir === 'tests') this.tests.delete(base);
    else if (dir === 'reviews') this.reviews.delete(base);
    else if (dir === 'approvals') this.approvals.delete(base);
    else if (dir === 'control') this.controls.delete(base);
    else if (dir === 'logs') { this.logs.delete(base); this.hooks.log(this, base, [], true); }
    else if (dir === 'screenshots') this.shots.delete(name);
    else if (dir === 'recordings') { if (name.endsWith('.json')) this.clips.delete(base); else this.videos.delete(name); }
    this.touch();
  }

  private tail(bot: string, file: string) {
    let t = this.logs.get(bot);
    if (!t) { t = new LogTail(file, (lines, reset) => this.hooks.log(this, bot, lines, reset)); this.logs.set(bot, t); }
    void t.update();
  }

  private readJson(dir: JsonKind, base: string, file: string) {
    const data = SCHEMAS[dir].parse(JSON.parse(readText(file)));
    const id = dir === 'runs' ? (data as Run).run_id : dir === 'reviews' || dir === 'approvals' ? (data as Review).task_id : (data as Heartbeat).bot_id;
    if (id !== base) throw new Error(`the file name must match the id inside it ("${id}")`);
    if (dir === 'heartbeats') {
      const hb = data as Heartbeat, prev = this.bots.get(id);
      this.bots.set(id, hb);
      const known = this.lanes.get(id)?.at(-1);
      this.step(id, hb.status, known ? Date.parse(this.ready || known.status !== 'off' ? hb.updated_at : new Date().toISOString()) : Date.parse(hb.task_started_at ?? hb.updated_at));
      if (hb.status === 'error' && prev?.status !== 'error') this.alert('error', `${hb.name} stopped with an error`, hb.task);
      if (this.ready && prev?.status !== hb.status) this.event('status', `${hb.name}: ${prev ? `${prev.status} to ` : ''}${hb.status}`.replaceAll('_', ' '), id);
    } else if (dir === 'runs') {
      const r = data as Run, prev = this.runs.get(id);
      this.runs.set(id, r);
      this.saveRun(r);
      if (this.ready && prev?.status !== r.status) this.event('run', `${r.title}: ${r.status}`, r.bot_id);
      this.syncRecording(this.ready && r.status === 'running' && prev?.status !== 'running' ? r : undefined);
    } else if (dir === 'reviews') {
      const r = data as Review, prev = this.reviews.get(id);
      this.reviews.set(id, r);
      if (prev?.revision !== r.revision) this.alert('review', `${r.title} needs your approval`, r.notes ?? '');
      if (this.ready && prev?.revision !== r.revision) this.event('review', `Review requested: ${r.title} (revision ${r.revision})`, r.bot_id);
    } else if (dir === 'approvals') this.approvals.set(id, data as Approval);
    else this.controls.set(id, data as Control);
  }

  private saveRun(r: Run) {
    const c = { critical: 0, warning: 0, info: 0 };
    for (const f of this.findings.get(r.run_id) ?? []) c[f.severity]++;
    this.hooks.store.saveRun(this.cfg.id, r, c);
  }

  private readFindings(runId: string, file: string, rel: string) {
    const good: Finding[] = [], bad: string[] = [];
    const lines = readText(file).split('\n');
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try { good.push(Finding.parse(JSON.parse(line))); } catch (e) {
        if (i < lines.length - 1) bad.push(`line ${i + 1}: ${describeError(e)}`); // the last line may still be being written
      }
    });
    const seen = new Set((this.findings.get(runId) ?? []).map((f) => f.id));
    this.findings.set(runId, good);
    if (bad.length) this.issues.set(rel, bad.slice(0, 3).join(' | ')); else this.issues.delete(rel);
    if (this.ready) for (const f of good) if (f.severity === 'critical' && !seen.has(f.id)) { this.event('finding', `Critical: ${f.title}`, f.bot_id); this.alert('critical', f.title, f.detail ?? ''); }
    const run = this.runs.get(runId);
    if (run) this.saveRun(run);
  }

  private readTests(runId: string, file: string, rel: string) {
    const all = new Results(), bad: string[] = [], lines = readText(file).split('\n');
    lines.forEach((line, i) => {
      if (!line.trim()) return;
      try { const { name, status, ts, detail, picture } = Test.parse(JSON.parse(line)); all.set(name, status, ts, { ...(detail && { detail }), ...(picture && { picture }) }); } catch (e) { if (i < lines.length - 1) bad.push(`line ${i + 1}: ${describeError(e)}`); }
    });
    this.tests.set(runId, all);
    if (bad.length) this.issues.set(rel, bad.slice(0, 3).join(' | ')); else this.issues.delete(rel);
  }
  private testsOf(r: Run) { const all = this.tests.get(r.run_id) ?? new Results(); all.plan(r.total ?? 0); return all.state(r.status === 'running'); }

  private readMedia(dir: string, name: string, file: string) {
    if (dir === 'recordings' && name.endsWith('.json')) { this.clips.set(name.slice(0, -5), Clip.parse(JSON.parse(readText(file)))); return; }
    const st = fs.statSync(file);
    const entry = { path: `.studio/${dir}/${name}`, mtime: st.mtimeMs, size: st.size };
    if (dir === 'screenshots' && IMAGE.test(name)) this.shots.set(name, entry);
    if (dir === 'recordings' && VIDEO.test(name)) this.videos.set(name, entry);
  }

  /** Record while any QA or exploit run is active; stop when the last one ends. */
  private isTest = (r: Run) => r.kind === 'qa' || r.kind === 'exploit';
  private syncRecording(started?: Run) {
    if (started && this.isTest(started) && this.hooks.config().autoRecord && !this.recording) {
      const newest = [...this.windows.values()].at(-1); // most likely the one this test opened
      if (newest) newest.startRecording({ run_id: started.run_id, title: started.title, auto: true }).catch(() => {});
      else this.event('recording_skipped', `No game window is open yet: ${started.title}`, started.bot_id);
    } else if (this.recording?.recording?.auto && !this.chatRuns.some((r) => r.status === 'running' && r.id === this.recording?.recording?.run_id) && ![...this.runs.values()].some((r) => this.isTest(r) && r.status === 'running')) {
      const { file, run_id, started_at } = this.recording.recording, chat = this.chatRuns.find((r) => r.id === run_id);
      const boring = chat && chat.status !== 'failed' && ![...this.runs.values()].some((r) => this.isTest(r) && (r.ended_at ?? '') > started_at);
      void this.recording.stopRecording().then(() => { if (boring) for (const f of [file, file.replace(/\.mp4$/, '.json')]) fs.rmSync(path.join(this.studio, 'recordings', f), { force: true }); }).catch(() => {});
    }
  }

  private scanArtifacts() {
    const names = [...this.cfg.artifacts];
    try { for (const f of fs.readdirSync(path.join(this.studio, 'diffs')).sort()) if (!f.startsWith('.')) names.push(`.studio/diffs/${f}`); } catch { /* folder removed */ }
    const next: FileEntry[] = [];
    for (const n of new Set(names)) {
      const full = resolveInside(this.cfg.path, n);
      try { const st = full && fs.statSync(full); if (st && st.isFile()) next.push({ path: toPosix(n), mtime: st.mtimeMs, size: st.size }); } catch { /* vanished */ }
    }
    const changed = JSON.stringify(next) !== JSON.stringify(this.artifacts);
    this.artifacts = next;
    return changed;
  }

  /** Newest pictures and videos from the project's own screenshot folders and one level below. Reads a folder only when it changed. */
  private scanGallery() {
    const rule = ['CLAUDE.local.md', 'CLAUDE.md', 'AGENTS.md'].some((f) => { try { return fs.readFileSync(path.join(this.cfg.path, f), 'utf8').includes('.studio/BOT_PROTOCOL.md'); } catch { return false; } });
    let changed = rule !== this.hasRule;
    this.hasRule = rule;
    const seen = new Set<string>();
    const visit = (rel: string, deeper: boolean) => {
      const full = resolveInside(this.cfg.path, rel);
      if (!full) return;
      try {
        const mtime = fs.statSync(full).mtimeMs;
        seen.add(rel);
        const entries = fs.readdirSync(full, { withFileTypes: true });
        if (this.galleryDirs.get(rel)?.mtime !== mtime) {
          changed = true;
          const files = entries.filter((e) => e.isFile() && IMAGE.test(e.name)).flatMap((e) => { try { const s = fs.statSync(path.join(full, e.name)); return [{ path: `${toPosix(rel)}/${e.name}`, mtime: s.mtimeMs, size: s.size }]; } catch { return []; } });
          this.galleryDirs.set(rel, { mtime, files: files.sort((a, b) => b.mtime - a.mtime).slice(0, 60), videos: entries.filter((e) => e.isFile() && VIDEO.test(e.name) && !e.name.startsWith('.')).map((e) => `${toPosix(rel)}/${e.name}`) });
        }
        if (deeper) for (const e of entries) if (e.isDirectory() && !e.name.startsWith('.')) visit(`${rel}/${e.name}`, false);
      } catch { /* folder removed while reading */ }
    };
    for (const d of [...this.cfg.screenshots, '.studio/playblasts']) visit(d, true);
    for (const k of [...this.galleryDirs.keys()]) if (!seen.has(k)) { this.galleryDirs.delete(k); changed = true; }
    if (changed) this.gallery = [...this.galleryDirs.values()].flatMap((d) => d.files).sort((a, b) => b.mtime - a.mtime).slice(0, 60);
    // A video that is still being written cannot be played, so it waits until it has stopped growing.
    const sizes = new Map<string, number>(), videos: FileEntry[] = [];
    for (const v of new Set([...this.galleryDirs.values()].flatMap((d) => d.videos))) try {
      const s = fs.statSync(path.join(this.cfg.path, v));
      sizes.set(v, s.size);
      if (s.size > 0 && (this.sizes.get(v) === s.size || Date.now() - s.mtimeMs > 60_000)) videos.push({ path: v, mtime: s.mtimeMs, size: s.size });
    } catch { /* removed */ }
    this.sizes = sizes;
    const next = videos.sort((a, b) => b.mtime - a.mtime).slice(0, 6);
    if (JSON.stringify(next) !== JSON.stringify(this.previews)) { this.previews = next; changed = true; }
    return changed;
  }

  get watchdog() { return this.cfg.watchdogSeconds ?? this.hooks.config().watchdogSeconds; }
  private overdue = (r: Run) => r.status === 'running' && Date.now() - Date.parse(r.started_at) > this.watchdog * 1000;
  private stale = (b: Heartbeat) => b.status !== 'idle' && b.status !== 'rate_limited' && !(isSession(b.bot_id) && b.status === 'waiting_approval') && Date.now() - Date.parse(b.updated_at) > this.hooks.config().staleAfterSeconds * 1000;

  /** Claude Code sessions report under a new id each time, so old ones make room. Files of other bots are never removed. */
  private dropOldSessions() {
    for (const b of this.bots.values()) {
      if (!isSession(b.bot_id) || Date.now() - Date.parse(b.updated_at) < (b.status === 'running' ? 3600_000 : LANE_MS)) continue;
      for (const f of [`heartbeats/${b.bot_id}.json`, `logs/${b.bot_id}.log`]) try { fs.rmSync(path.join(this.studio, f), { force: true }); } catch { /* in use: next time */ }
    }
  }

  /** Once a second: time-based flags and project files outside .studio. */
  tick() {
    if (!this.watcher) { void this.open().catch((e) => { this.issues.set('.studio', describeError(e)); this.touch(); }); return; }
    if (!this.ready) return;
    const late = [...this.runs.values()].filter(this.overdue);
    for (const r of late) if (!this.alerted.has(r.run_id)) { this.alerted.add(r.run_id); this.alert('watchdog', `${r.title} passed its time limit`, `Running for more than ${Math.round(this.watchdog / 60)} minutes`); this.event('watchdog', `Over ${this.watchdog}s: ${r.title}`, r.bot_id); }
    const flags = [...late.map((r) => r.run_id), '|', ...[...this.bots.values()].filter(this.stale).map((b) => b.bot_id)].join();
    if (this.ticks % 60 === 0) this.dropOldSessions();
    const shots = this.ticks++ % 5 === 0 && this.scanGallery();
    const files = this.scanArtifacts(), work = this.readActivity();
    if (work || files || shots || flags !== this.flags) { this.flags = flags; this.touch(); }
  }

  decide(taskId: string, revision: number, decision: Decision, comment: string): Approval {
    const review = this.reviews.get(taskId);
    if (!review) throw new DecisionError(404, 'That review is no longer in the queue.');
    if (review.revision !== revision) throw new DecisionError(409, `The bot sent revision ${review.revision} while you were looking. Check it before deciding.`);
    if (decision === 'changes_requested' && !comment) throw new DecisionError(400, 'Say what should change, so the bot has something to act on.');
    const approval: Approval = { protocol: 1, task_id: taskId, revision, bot_id: review.bot_id, decision, comment, decided_at: new Date().toISOString(), decided_by: 'human' };
    writeJsonAtomic(path.join(this.studio, 'approvals', `${taskId}.json`), approval);
    this.approvals.set(taskId, approval);
    this.hooks.store.saveApproval(this.cfg.id, review.title, approval);
    this.event('decision', `${review.title}: ${decision.replaceAll('_', ' ')}`, review.bot_id);
    if (decision === 'paused') this.control(review.bot_id, 'pause');
    else if (this.controls.get(review.bot_id)?.action === 'pause') this.control(review.bot_id, 'resume');
    this.touch();
    return approval;
  }

  control(bot: string, action: Control['action']) {
    const c: Control = { protocol: 1, bot_id: bot, action, issued_at: new Date().toISOString() };
    writeJsonAtomic(path.join(this.studio, 'control', `${bot}.json`), c);
    this.controls.set(bot, c);
    this.event('control', `${action === 'pause' ? 'Pause' : 'Resume'} sent to ${this.bots.get(bot)?.name ?? bot}`, bot);
    this.touch();
  }
  hasBot(bot: string) { return this.bots.has(bot); }

  state(): ProjectState {
    const byTime = (a: string, b: string) => Date.parse(b) - Date.parse(a);
    const clips: ClipState[] = [...this.videos.entries()].map(([name, v]) => {
      const c = this.clips.get(name.replace(/\.[^.]+$/, ''));
      if (c && c.file === name) return { ...c, path: v.path, has_times: true };
      const t = new Date(v.mtime).toISOString();
      return { protocol: 1, file: name, run_id: null, title: name, started_at: t, ended_at: t, path: v.path, has_times: false };
    });
    return {
      id: this.cfg.id, name: this.cfg.name, kind: this.cfg.kind, path: this.cfg.path,
      available: !!this.watcher,
      watchdog_seconds: this.watchdog,
      bots: [...this.bots.values()].sort((a, b) => a.name.localeCompare(b.name)).map((b) => ({ ...b, lane: this.lanes.get(b.bot_id) ?? [], stale: this.stale(b), paused: this.controls.get(b.bot_id)?.action === 'pause' })),
      runs: [...this.runs.values()].sort((a, b) => byTime(a.started_at, b.started_at)).slice(0, 60).map((r) => ({ ...r, overdue: this.overdue(r), tests: this.testsOf(r) })),
      findings: [...this.findings.entries()].flatMap(([run_id, fs]) => fs.map((f) => ({ ...f, run_id }))).sort((a, b) => byTime(a.ts, b.ts)).slice(0, 300),
      reviews: [...this.reviews.values()].map((r): ReviewState => {
        const a = this.approvals.get(r.task_id);
        const current = a && a.revision === r.revision ? a : null;
        return { ...r, approval: current, pending: !current || current.decision === 'paused' };
      }).sort((a, b) => Number(b.pending) - Number(a.pending) || byTime(a.submitted_at, b.submitted_at)),
      clips: clips.sort((a, b) => byTime(a.started_at, b.started_at)),
      has_rule: this.hasRule,
      activity: this.activity,
      screenshots: [...this.shots.values(), ...this.gallery].sort((a, b) => b.mtime - a.mtime).slice(0, 60),
      previews: this.previews,
      artifacts: this.artifacts,
      issues: [...this.issues].map(([file, message]) => ({ file, message })),
      windows: [...this.windows.values()].map((c) => c.state()),
    };
  }
}
