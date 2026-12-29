import { execFile, spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { createInterface } from 'node:readline';
import { promisify } from 'node:util';
import type { WebSocket } from 'ws';
import type { Clip } from '@studio/shared/protocol';
import type { CaptureMethod, CaptureState, StudioState, WindowInfo } from '@studio/shared/state';
import { ROOT } from './config.ts';
import { writeJsonAtomic } from './files.ts';

const run = promisify(execFile);
const PREVIEW_FPS = 24;
const RECORD_FPS = 30;

export type RawWindow = Omit<WindowInfo, 'suggested'> & { monitorWidth: number; monitorHeight: number; command: string };
export type FfmpegInfo = StudioState['ffmpeg'] & { bin: string };

export async function detectFfmpeg(configured: string): Promise<FfmpegInfo> {
  const bin = process.env.STUDIO_FFMPEG || configured || 'ffmpeg';
  const none: FfmpegInfo = { bin, available: false, version: null, methods: [] };
  if (bin === 'none') return none;
  try {
    const opts = { windowsHide: true, timeout: 15000, maxBuffer: 4 << 20 };
    const [v, f, d] = await Promise.all([run(bin, ['-version'], opts), run(bin, ['-hide_banner', '-filters'], opts), run(bin, ['-hide_banner', '-devices'], opts)]);
    const methods: CaptureMethod[] = [];
    if (/\bgfxcapture\b/.test(f.stdout)) methods.push('gfxcapture');
    if (/\bddagrab\b/.test(f.stdout)) methods.push('ddagrab');
    if (/\bgdigrab\b/.test(d.stdout)) methods.push('gdigrab');
    return { bin, available: true, version: /ffmpeg version (\S+)/.exec(v.stdout)?.[1] ?? 'unknown', methods };
  } catch { return none; }
}

const SUGGESTED = /^(RobloxStudio|RobloxPlayer|javaw?$|Minecraft|blender)/i;

async function rawWindows(): Promise<RawWindow[]> {
  if (process.platform !== 'win32') return [];
  const script = path.join(ROOT, 'server/scripts/list-windows.ps1');
  const { stdout } = await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script], { windowsHide: true, timeout: 20000, maxBuffer: 4 << 20 });
  return JSON.parse(stdout) as RawWindow[];
}

export async function listWindows(): Promise<WindowInfo[]> {
  const all = (await rawWindows()).map(({ monitorWidth: _w, monitorHeight: _h, command: _c, ...w }) => ({ ...w, suggested: SUGGESTED.test(w.process) || /\bminecraft\b/i.test(w.title) }));
  return all.sort((a, b) => Number(b.suggested) - Number(a.suggested) || a.title.localeCompare(b.title));
}

/** Which project a game window belongs to, or null when that is not certain. */
export function ownerOf(w: Pick<RawWindow, 'process' | 'title' | 'command'>, projects: { id: string; kind: string; path: string }[]): string | null {
  if (!/^(RobloxStudio|javaw?$|blender)/i.test(w.process)) return null;
  // Gradle writes a space as @@0020 and file links write it as %20.
  const flat = (s: string) => s.replace(/@@0020|%20/g, ' ').replace(/[\\/]+/g, '\\').toLowerCase();
  const text = flat(`${w.command}"${w.title}"`);
  const inside = projects.filter((p) => { const dir = flat(p.path); for (let i = text.indexOf(dir); i >= 0; i = text.indexOf(dir, i + 1)) if (/^[\\"';]/.test(text.slice(i + dir.length))) return true; return false; });
  if (inside.length) return inside.sort((a, b) => b.path.length - a.path.length)[0]!.id;
  // Studio and Blender often do not say which file is open. With one such project there is nothing to mix up.
  const kind = /^roblox/i.test(w.process) ? 'roblox' : /^blender/i.test(w.process) ? 'blender' : null;
  if (!kind || /[a-z]:\\[^"]*\.(rbxlx?|blend)\b/.test(text)) return null;
  const same = projects.filter((p) => p.kind === kind);
  return same.length === 1 ? same[0]!.id : null;
}

/** Keeps one helper process running that reports the open windows every 2 seconds. */
export class WindowWatch {
  private proc: ChildProcess | null = null;
  private closed = false;
  private onList: (list: RawWindow[]) => void;
  constructor(onList: (list: RawWindow[]) => void) { this.onList = onList; if (process.platform === 'win32') this.start(); }
  private start() {
    const proc = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(ROOT, 'server/scripts/list-windows.ps1'), '-Watch', String(process.pid)], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    this.proc = proc;
    createInterface({ input: proc.stdout }).on('line', (line) => { if (this.closed) return; try { this.onList(JSON.parse(line) as RawWindow[]); } catch (e) { console.error(`Window list: ${(e as Error).message}`); } });
    let ended = false;
    const again = () => { if (ended) return; ended = true; if (!this.closed) setTimeout(() => { if (!this.closed) this.start(); }, 5000).unref(); };
    proc.on('error', again).on('close', again);
  }
  close() { this.closed = true; this.proc?.kill(); }
}

export class CaptureError extends Error {}

async function inputArgs(method: CaptureMethod, hwnd: string, fps: number): Promise<string[]> {
  if (method === 'gfxcapture') return ['-f', 'lavfi', '-i', `gfxcapture=hwnd=${hwnd}:max_framerate=${fps}:resize_mode=scale_aspect,hwdownload,format=bgra`];
  if (method === 'gdigrab') return ['-f', 'gdigrab', '-framerate', String(fps), '-i', `hwnd=${hwnd}`];
  // ddagrab copies a rectangle of the desktop, so it needs the window's current place on its monitor.
  const w = (await rawWindows()).find((x) => x.hwnd === hwnd);
  if (!w) throw new CaptureError('That window is no longer open. Pick another one.');
  if (w.minimized) throw new CaptureError('That window is minimized. Restore it, then try again.');
  const x = Math.max(0, w.x), y = Math.max(0, w.y);
  const width = (Math.min(w.monitorWidth, w.x + w.width) - x) & ~1, height = (Math.min(w.monitorHeight, w.y + w.height) - y) & ~1;
  if (width < 16 || height < 16) throw new CaptureError('That window is off screen. Move it into view, then try again.');
  return ['-f', 'lavfi', '-i', `ddagrab=output_idx=${w.monitor}:offset_x=${x}:offset_y=${y}:video_size=${width}x${height}:framerate=${fps},hwdownload,format=bgra`];
}

/** Splits an MJPEG byte stream into whole JPEG images. */
export class JpegSplitter {
  private buf: Buffer = Buffer.alloc(0);
  push(chunk: Buffer): Buffer[] {
    this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
    const out: Buffer[] = [];
    for (;;) {
      const start = this.buf.indexOf('ffd8ff', 0, 'hex');
      if (start < 0) { this.buf = this.buf.subarray(Math.max(0, this.buf.length - 2)); break; }
      const end = this.buf.indexOf('ffd9', start + 3, 'hex');
      if (end < 0) { this.buf = this.buf.subarray(start); break; }
      out.push(this.buf.subarray(start, end + 2));
      this.buf = this.buf.subarray(end + 2);
    }
    return out;
  }
}

interface Recorder { proc: ChildProcess | null; stopping: boolean; done: Promise<void>; info: NonNullable<CaptureState['recording']> }
interface Deps {
  dir: string;
  ffmpeg: () => FfmpegInfo;
  maxClipSeconds: () => number;
  changed: () => void;
  saved: (clip: Clip) => void;
  failed: (message: string) => void;
}

/** Live preview and MP4 recording of one window for one project. */
export class Capture {
  private target: CaptureState['target'] = null;
  private method: CaptureMethod | null = null;
  private manual = false;
  private viewers = new Set<WebSocket>();
  private preview: ChildProcess | null = null;
  private generation = 0;
  private idle: NodeJS.Timeout | null = null;
  private meter: NodeJS.Timeout | null = null;
  private frames = 0;
  private fps = 0;
  private live = false;
  private error: string | null = null;
  private recorder: Recorder | null = null;
  private finishing = new Set<Promise<void>>();
  private deps: Deps;
  constructor(deps: Deps) { this.deps = deps; }

  state(): CaptureState {
    return { target: this.target, manual: this.manual, method: this.method, live: this.live, fps: this.fps, recording: this.recorder?.info ?? null, error: this.error };
  }
  get recording() { return this.recorder?.info ?? null; }
  get ready() { return this.deps.ffmpeg().available && !!this.target && !!this.method; }

  /** Follows the project's own window as it opens and closes. A window a person picked stays until it closes. Returns true for a new window. */
  follow(all: RawWindow[], mine: RawWindow[]): boolean {
    const method = this.deps.ffmpeg().methods[0];
    if (this.recorder || !method) return false;
    const open = all.find((w) => w.hwnd === this.target?.hwnd);
    if (this.manual && !open) this.manual = false;
    const usable = mine.filter((w) => !w.minimized).sort((a, b) => b.width * b.height - a.width * a.height);
    const next = this.manual ? open! : (usable.find((w) => w.hwnd === this.target?.hwnd) ?? usable[0]);
    if (next?.hwnd === this.target?.hwnd) {
      if (next && this.target && next.title !== this.target.title) { this.target.title = next.title; this.deps.changed(); }
      return false;
    }
    this.target = next ? { hwnd: next.hwnd, title: next.title, process: next.process } : null;
    this.method = next ? method : null;
    this.error = null;
    this.stopPreview();
    this.deps.changed();
    return !!next;
  }

  /** null goes back to following the project's own window. */
  async setTarget(hwnd: string | null, method?: CaptureMethod) {
    if (this.recorder) throw new CaptureError('Stop the recording before changing the window.');
    if (hwnd === null) { this.target = null; this.method = null; this.manual = false; }
    else {
      const { methods, available } = this.deps.ffmpeg();
      const chosen = method ?? methods[0];
      if (!available || !chosen) throw new CaptureError('ffmpeg is not available, so windows cannot be captured.');
      if (!methods.includes(chosen)) throw new CaptureError(`This ffmpeg build has no ${chosen}.`);
      const win = (await rawWindows()).find((w) => w.hwnd === hwnd);
      if (!win) throw new CaptureError('That window is no longer open. Refresh the list and pick again.');
      this.target = { hwnd, title: win.title, process: win.process };
      this.method = chosen;
      this.manual = true;
    }
    this.error = null;
    this.stopPreview();
    this.deps.changed();
  }

  /** Sends every frame as one binary message. */
  addViewer(ws: WebSocket) {
    if (!this.ready) { ws.close(); return; }
    this.viewers.add(ws);
    if (this.idle) { clearTimeout(this.idle); this.idle = null; }
    ws.on('error', () => ws.terminate());
    ws.on('close', () => {
      this.viewers.delete(ws);
      if (!this.viewers.size && !this.idle) this.idle = setTimeout(() => { this.idle = null; if (!this.viewers.size) this.stopPreview(); }, 3000);
    });
    if (!this.preview) void this.startPreview();
  }

  private async startPreview() {
    if (!this.target || !this.method) return this.stopPreview();
    const gen = ++this.generation;
    this.error = null;
    let input: string[];
    try { input = await inputArgs(this.method, this.target.hwnd, PREVIEW_FPS); } catch (e) {
      if (gen === this.generation) { this.error = (e as Error).message; this.stopPreview(); this.deps.changed(); }
      return;
    }
    if (gen !== this.generation) return;
    const proc = spawn(this.deps.ffmpeg().bin, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...input,
      '-an', '-vf', "scale='trunc(min(1280,iw)/2)*2':-2", '-c:v', 'mjpeg', '-q:v', '5', '-pix_fmt', 'yuvj420p', '-f', 'image2pipe', '-flush_packets', '1', 'pipe:1'],
    { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    this.preview = proc;
    const split = new JpegSplitter();
    let err = '';
    proc.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    proc.stdout.on('data', (chunk: Buffer) => {
      for (const jpg of split.push(chunk)) {
        this.frames++;
        if (!this.live) { this.live = true; this.deps.changed(); }
        for (const v of this.viewers) {
          if (v.bufferedAmount < 1 << 20) v.send(jpg); // a slow viewer skips frames instead of falling behind
        }
      }
    });
    this.meter = setInterval(() => {
      const fps = this.frames; this.frames = 0;
      if (fps !== this.fps) { this.fps = fps; this.deps.changed(); }
    }, 1000);
    const ended = (message: string) => {
      if (this.preview !== proc) return;
      this.error = message;
      this.stopPreview();
      this.deps.changed();
    };
    proc.on('error', (e) => ended(`ffmpeg could not start: ${e.message}`));
    proc.on('close', () => ended(err.trim().split('\n').pop() || 'The preview stopped. The window may have been closed.'));
  }

  private stopPreview() {
    this.generation++;
    const p = this.preview;
    this.preview = null;
    if (this.meter) clearInterval(this.meter);
    this.meter = null; this.frames = 0; this.fps = 0;
    const was = this.live; this.live = false;
    p?.kill();
    for (const v of this.viewers) v.close();
    this.viewers.clear();
    if (was) this.deps.changed();
  }

  async startRecording(opts: { run_id: string | null; title: string; auto: boolean }) {
    if (this.recorder) throw new CaptureError('A recording is already running.');
    if (!this.target || !this.method || !this.deps.ffmpeg().available) throw new CaptureError('Pick a window to record first.');
    const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\..*/, '');
    const file = `${stamp}_${opts.run_id ?? 'manual'}.mp4`;
    let finish!: () => void;
    const rec: Recorder = { proc: null, stopping: false, done: new Promise<void>((r) => { finish = r; }), info: { file, run_id: opts.run_id, started_at: new Date().toISOString(), auto: opts.auto } };
    this.recorder = rec;
    this.finishing.add(rec.done);
    void rec.done.then(() => this.finishing.delete(rec.done));
    this.deps.changed();

    const release = () => { if (this.recorder === rec) this.recorder = null; };
    let input: string[];
    try { input = await inputArgs(this.method, this.target.hwnd, RECORD_FPS); } catch (e) {
      release(); finish(); this.deps.failed((e as Error).message); this.deps.changed();
      throw e;
    }
    if (rec.stopping) { finish(); return; }
    const tmp = path.join(this.deps.dir, `.${file}`);
    // stdin stays open: sending "q" is how ffmpeg closes an MP4 cleanly.
    const proc = spawn(this.deps.ffmpeg().bin, ['-hide_banner', '-loglevel', 'error', '-y', ...input, '-an', '-t', String(this.deps.maxClipSeconds()),
      '-vf', 'crop=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '23', '-g', '60', '-pix_fmt', 'yuv420p', '-movflags', '+faststart',
      '-progress', 'pipe:1', '-stats_period', '0.25', tmp], { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    rec.proc = proc;
    proc.stdin.on('error', () => {});
    let err = '', startedAt = 0, seconds = 0;
    proc.stderr.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    proc.stdout.on('data', (d: Buffer) => {
      for (const m of d.toString().matchAll(/out_time_us=(\d+)/g)) seconds = Math.max(seconds, Number(m[1]) / 1e6);
      // Earliest estimate wins: later ones include encoder delay.
      if (seconds > 0) { const guess = Date.now() - seconds * 1000; if (!startedAt || guess < startedAt) startedAt = guess; }
    });
    let settled = false;
    const settle = (spawnError?: string) => {
      if (settled) return;
      settled = true;
      release();
      const ok = !spawnError && seconds > 0 && fs.existsSync(tmp) && fs.statSync(tmp).size > 0;
      try {
        if (ok) {
          const clip: Clip = { protocol: 1, file, run_id: opts.run_id, title: opts.title, started_at: new Date(startedAt).toISOString(), ended_at: new Date(startedAt + seconds * 1000).toISOString() };
          fs.renameSync(tmp, path.join(this.deps.dir, file));
          writeJsonAtomic(path.join(this.deps.dir, file.replace(/\.mp4$/, '.json')), clip);
          this.deps.saved(clip);
        } else {
          fs.rmSync(tmp, { force: true });
          throw new Error(spawnError ?? (err.trim().split('\n').pop() || 'No frames were captured.'));
        }
      } catch (e) {
        this.error = `Recording failed: ${(e as Error).message}`;
        this.deps.failed(this.error);
      }
      this.deps.changed();
      finish();
    };
    proc.on('error', (e) => settle(e.message));
    proc.on('close', () => settle());
  }

  async stopRecording() {
    const rec = this.recorder;
    if (!rec) return;
    rec.stopping = true;
    this.recorder = null;
    this.deps.changed();
    if (rec.proc) {
      rec.proc.stdin?.write('q');
      const kill = setTimeout(() => rec.proc?.kill(), 15000);
      await rec.done;
      clearTimeout(kill);
    }
  }

  async close() {
    if (this.idle) clearTimeout(this.idle);
    this.stopPreview();
    await this.stopRecording();
    await Promise.all(this.finishing);
  }
}
