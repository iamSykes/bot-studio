import { spawn, type ChildProcess } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { PhoneState } from '@studio/shared/state';
import { readText } from './files.ts';

/** Runs phone-link.exe, which makes Bot Studio reachable for the owner's own Tailscale devices and nobody else. */
export class PhoneLink {
  private exe: string;
  private dir: string;
  private config: string;
  private child: ChildProcess | null = null;
  private wanted = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  constructor(exe: string, dir: string, config: string) { this.exe = exe; this.dir = dir; this.config = config; }

  set(on: boolean) {
    this.wanted = on;
    if (on && !this.child) this.start();
    else if (!on) this.stop();
  }
  private start() {
    clearTimeout(this.retry);
    if (!fs.existsSync(this.exe)) return;
    const child = spawn(this.exe, [this.config, this.dir], { stdio: 'ignore', windowsHide: true });
    this.child = child;
    const ended = () => {
      if (this.child !== child) return;
      this.child = null;
      if (this.wanted) this.retry = setTimeout(() => this.start(), 5000);
    };
    child.on('error', ended);
    child.on('exit', ended);
  }
  private stop() { clearTimeout(this.retry); const c = this.child; this.child = null; c?.kill(); }
  close() { this.wanted = false; this.stop(); }

  state(): PhoneState {
    if (!this.wanted) return { state: 'off' };
    if (!fs.existsSync(this.exe)) return { state: 'error', error: 'phone-link.exe is missing. Install the newest version of Bot Studio.' };
    try {
      const s = JSON.parse(readText(path.join(this.dir, 'status.json'))) as { state: string; login?: string; address?: string; error?: string; at: string };
      if (Date.now() - Date.parse(s.at) > 20_000) return { state: 'starting' };
      if (s.state === 'ready' && s.address) return { state: 'ready', address: s.address };
      if (s.state === 'sign_in' && /^https:\/\/login\.tailscale\.com\//.test(s.login ?? '')) return { state: 'sign_in', login: s.login! };
      if (s.state === 'error') return { state: 'error', error: s.error ?? 'Tailscale did not start.' };
    } catch { /* not written yet */ }
    return { state: 'starting' };
  }
}
