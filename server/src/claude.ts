import { execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { ROOT } from './config.ts';
import { readText, writeJsonAtomic } from './files.ts';

/** Turns reporting on by adding hooks to the person's own Claude Code settings. Every other hook and setting stays as it is. */
const EVENTS = ['UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PostToolUseFailure', 'PermissionRequest', 'Stop', 'StopFailure', 'Interrupt', 'SessionEnd'];
/** Claude may be closing during these, so it waits for them. */
const WAIT = new Set(['Interrupt', 'SessionEnd']);
const SCRIPT = 'claude-hook.mjs';
const DAY = 24 * 3600_000;

interface Hook { args?: unknown }
interface Group { hooks?: Hook[] }
type ClaudeSettings = { hooks?: Record<string, Group[]> };

const isOurs = (h: Hook) => Array.isArray(h.args) && h.args.some((a) => typeof a === 'string' && path.win32.basename(a) === SCRIPT);
const slashes = (p: string) => p.replaceAll('\\', '/');

export class ClaudeReports {
  readonly file: string;
  private dir: string;
  private config: string;
  constructor(opts: { dataDir: string; config: string; settings?: string }) {
    this.file = opts.settings ?? path.join(process.env.CLAUDE_CONFIG_DIR ?? path.join(os.homedir(), '.claude'), 'settings.json');
    this.dir = path.resolve(opts.dataDir);
    this.config = path.resolve(opts.config);
  }

  private read(): ClaudeSettings {
    if (!fs.existsSync(this.file)) return {};
    const raw = JSON.parse(readText(this.file)) as ClaudeSettings;
    const object = (v: unknown) => !!v && typeof v === 'object' && !Array.isArray(v);
    if (!object(raw) || (raw.hooks !== undefined && (!object(raw.hooks) || !Object.values(raw.hooks).every(Array.isArray)))) throw new Error('unexpected contents');
    return raw;
  }

  /** Where the hook keeps a small file per chat. */
  get sessions() { return path.join(this.dir, 'claude-sessions'); }

  get on() { try { return Object.values(this.read().hooks ?? {}).some((groups) => groups.some((g) => g.hooks?.some(isOurs))); } catch { return false; } }

  /** After an app update, sessions should run the script that came with it. */
  refresh() {
    if (!this.on) return;
    this.install();
    const { sessions } = this;
    try { for (const f of fs.readdirSync(sessions)) if (Date.now() - fs.statSync(path.join(sessions, f)).mtimeMs > 2 * DAY) fs.rmSync(path.join(sessions, f), { force: true }); } catch { /* none yet */ }
  }
  private install() { fs.mkdirSync(this.dir, { recursive: true }); fs.copyFileSync(path.join(ROOT, 'bot', SCRIPT), path.join(this.dir, SCRIPT)); }

  async set(on: boolean) {
    if (on) {
      if (!fs.existsSync(path.dirname(this.file))) throw new Error('Claude Code is not set up on this PC yet. Start it once, then try again.');
      try { await promisify(execFile)('node', ['--version'], { windowsHide: true, timeout: 10_000 }); } catch { throw new Error('This needs Node.js. Install it from nodejs.org, then try again.'); }
      this.install();
    }
    let raw: ClaudeSettings;
    try { raw = this.read(); } catch (e) { throw new Error(`Your Claude Code settings file could not be read, so it was left alone: ${(e as Error).message}`); }
    const hooks: Record<string, Group[]> = {};
    for (const [event, groups] of Object.entries(raw.hooks ?? {})) {
      const kept = groups.flatMap((g) => { if (!g.hooks?.some(isOurs)) return [g]; const rest = g.hooks.filter((h) => !isOurs(h)); return rest.length ? [{ ...g, hooks: rest }] : []; });
      if (kept.length || !groups.length) hooks[event] = kept;
    }
    if (on) for (const event of EVENTS) {
      const entry = { type: 'command', command: 'node', args: [slashes(path.join(this.dir, SCRIPT)), slashes(this.config)], timeout: 5, ...(WAIT.has(event) ? {} : { async: true }) };
      hooks[event] = [...(hooks[event] ?? []), { hooks: [entry] }];
    }
    if (Object.keys(hooks).length || raw.hooks) raw.hooks = hooks;
    if (!on && !Object.keys(hooks).length) delete raw.hooks;
    if (fs.existsSync(this.file)) { fs.mkdirSync(this.dir, { recursive: true }); fs.copyFileSync(this.file, path.join(this.dir, 'claude-settings-backup.json')); }
    // Some people link this file from another folder. Write to the real one, so the link survives.
    writeJsonAtomic(fs.existsSync(this.file) ? fs.realpathSync(this.file) : this.file, raw);
    if (!on) fs.rmSync(this.sessions, { recursive: true, force: true });
  }
}
