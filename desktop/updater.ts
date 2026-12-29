import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { UpdateState } from '../web/src/desktop.ts';

const run = promisify(execFile);
const INSTALLER = 'Bot-Studio-Setup.exe';
interface Asset { name: string; size: number; digest: string }

export function newer(a: string, b: string): boolean {
  const n = (v: string) => v.replace(/^v/, '').split('.').map(Number), x = n(a), y = n(b);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

async function sha256(file: string): Promise<string> {
  const h = createHash('sha256');
  for await (const part of fs.createReadStream(file)) h.update(part as Buffer);
  return `sha256:${h.digest('hex')}`;
}

function explain(e: unknown): string {
  const x = e as NodeJS.ErrnoException & { stderr?: string };
  if (x.code === 'ENOENT') return 'Updates need the GitHub CLI. Run winget install GitHub.cli, then gh auth login.';
  const text = x.stderr || x.message;
  if (/auth login|not logged|HTTP 401/i.test(text)) return 'Sign in to GitHub first. Run gh auth login in a terminal.';
  if (/HTTP 404|could not resolve to a repository/i.test(text)) return 'This GitHub account cannot see the update page.';
  if (/dial tcp|no such host|error connecting|timeout/i.test(text)) return 'GitHub could not be reached. Bot Studio tries again later.';
  return text.trim().split('\n')[0]!.slice(0, 200);
}

/** Gets releases with the GitHub CLI, so the repository can stay private and the app never handles a sign-in. */
export class Updater {
  state: UpdateState = { phase: 'idle' };
  private busy = false;
  private file = '';
  private digest = '';
  private opts: { repo: string; version: string; dir: string; onState: (s: UpdateState) => void };
  constructor(opts: { repo: string; version: string; dir: string; onState: (s: UpdateState) => void }) { this.opts = opts; }

  private set(s: UpdateState) { this.state = s; this.opts.onState(s); }

  async check(): Promise<void> {
    if (this.busy) return;
    const before = this.state;
    this.busy = true;
    if (before.phase !== 'ready') this.set({ phase: 'checking' });
    try {
      const { stdout } = await run('gh', ['release', 'view', '-R', this.opts.repo, '--json', 'tagName,assets'], { windowsHide: true, timeout: 30_000, maxBuffer: 4 << 20 });
      const { tagName, assets } = JSON.parse(stdout) as { tagName: string; assets: Asset[] };
      if (!/^v\d+\.\d+\.\d+$/.test(tagName)) throw new Error(`The newest release has an unexpected name: ${tagName}`);
      const version = tagName.slice(1);
      if (!newer(version, this.opts.version)) { fs.rmSync(this.opts.dir, { recursive: true, force: true }); this.set({ phase: 'current' }); return; }
      if (before.phase === 'ready' && before.version === version) return;
      const asset = assets.find((a) => a.name === INSTALLER);
      if (!asset || !/^sha256:[0-9a-f]{64}$/.test(asset.digest)) throw new Error(`Version ${version} has no installer that can be checked.`);
      await this.download(version, tagName, asset);
    } catch (e) {
      if (before.phase === 'ready') this.set(before);
      else if (/release not found/i.test((e as { stderr?: string }).stderr ?? '')) this.set({ phase: 'current' });
      else this.set({ phase: 'error', message: explain(e) });
    } finally { this.busy = false; }
  }

  private async download(version: string, tag: string, asset: Asset) {
    const dir = path.join(this.opts.dir, version), file = path.join(dir, INSTALLER);
    this.set({ phase: 'downloading', version, percent: 0 });
    if (!fs.existsSync(file) || (await sha256(file)) !== asset.digest) {
      fs.rmSync(this.opts.dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true });
      const tick = setInterval(() => { try { this.set({ phase: 'downloading', version, percent: Math.min(99, (fs.statSync(file).size / asset.size) * 100) }); } catch { /* not started */ } }, 500);
      try { await run('gh', ['release', 'download', tag, '-R', this.opts.repo, '-p', INSTALLER, '-D', dir], { windowsHide: true, timeout: 30 * 60_000 }); } finally { clearInterval(tick); }
      if ((await sha256(file)) !== asset.digest) { fs.rmSync(file, { force: true }); throw new Error('The download was damaged and has been removed. Check for updates again.'); }
    }
    this.file = file; this.digest = asset.digest;
    this.set({ phase: 'ready', version });
  }

  /** Starts the installer, which waits for the app to close, replaces it and opens it again. */
  async install(close: () => Promise<void>): Promise<void> {
    if (this.state.phase !== 'ready') return;
    if (!fs.existsSync(this.file) || (await sha256(this.file)) !== this.digest) { this.set({ phase: 'error', message: 'The downloaded update changed or is gone. Check for updates again.' }); return; }
    await close();
    await new Promise<void>((resolve, reject) => {
      const child = spawn(this.file, ['--updated', '/S', '--force-run'], { detached: true, stdio: 'ignore' });
      child.once('error', reject);
      child.once('spawn', () => { child.unref(); resolve(); });
    });
  }
}
