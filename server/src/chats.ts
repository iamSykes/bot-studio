import fs from 'node:fs';
import path from 'node:path';
import type { ChatState } from '@studio/shared/state';
import { readText } from './files.ts';

const KEEP_MS = 24 * 3600_000;
const FIRST = 2 << 20; // how far back to look in a chat when first seeing it
const STATUSES = ['running', 'waiting_approval', 'rate_limited', 'error', 'idle'];

interface Saved { project?: string; cwd?: string; transcript?: string; began: string; updated?: string; status?: ChatState['status']; task?: string; tick?: number; items?: { text: string; status?: string; ms?: number }[]; recent?: { at: string; text: string }[] }
interface Line { type?: string; isSidechain?: boolean; customTitle?: string; aiTitle?: string; message?: { content?: unknown } }

/** Follows one chat file for its title and Claude's newest words. They stay in memory and are never saved again. */
class Transcript {
  private offset = -1;
  private custom = '';
  private made = '';
  said = '';
  get title() { return this.custom || this.made; }
  update(file: string) {
    let fd: number;
    try { fd = fs.openSync(file, 'r'); } catch { return; }
    try {
      const { size } = fs.fstatSync(fd);
      if (this.offset < 0 || this.offset > size || size - this.offset > 8 * FIRST) { this.offset = Math.max(0, size - FIRST); }
      if (size === this.offset) return;
      const buf = Buffer.alloc(size - this.offset);
      const n = fs.readSync(fd, buf, 0, buf.length, this.offset);
      // Stop at the last whole line, so no character is cut in half.
      const end = buf.subarray(0, n).lastIndexOf(10) + 1;
      if (!end) return;
      this.offset += end;
      for (const line of buf.toString('utf8', 0, end).split('\n')) this.line(line);
    } finally { fs.closeSync(fd); }
  }
  private line(text: string) {
    if (!/"type":"(assistant|custom-title|ai-title)"/.test(text)) return;
    let o: Line;
    try { o = JSON.parse(text) as Line; } catch { return; }
    if (o.type === 'custom-title' && o.customTitle) this.custom = o.customTitle;
    else if (o.type === 'ai-title' && o.aiTitle) this.made = o.aiTitle;
    else if (o.type === 'assistant' && !o.isSidechain && Array.isArray(o.message?.content)) {
      const words = (o.message.content as { type?: string; text?: string }[]).filter((c) => c.type === 'text' && c.text?.trim()).map((c) => c.text).join('\n').trim();
      if (words) this.said = words.replace(/```[\s\S]*?(```|$)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#+\s*/gm, '').replace(/\*\*|`/g, '').replace(/\n{2,}/g, '\n').trim().slice(0, 1200);
    }
  }
}

/** Working time of a step in the user's own chats: 827 steps up to 2026-12-29, half under 2 minutes, one in ten over 13. */
const PACE = 4 * 60_000;
/** The usual length of a step, from the last ones the hook wrote down. A few very long ones must not decide it. */
export function usualPace(file: string) {
  let past: number[] = [];
  try { past = fs.readFileSync(file, 'utf8').split('\n').map(Number).filter((n) => n > 0).slice(-200); } catch { /* none yet */ }
  return Math.round((10 * PACE + past.reduce((n, ms) => n + Math.min(ms, 15 * 60_000), 0)) / (10 + past.length));
}

/** Every Claude Code chat the hook has reported lately, in a connected project or not. */
export class Chats {
  list: ChatState[] = [];
  private dir: string;
  private files = new Map<string, Transcript>();
  private last = '';
  constructor(dir: string) { this.dir = dir; }

  /** Returns true when something changed. */
  update(): boolean {
    let names: string[] = [];
    try { names = fs.readdirSync(this.dir).filter((f) => /^[0-9a-f]{8}\.json$/.test(f)); } catch { /* reporting is off */ }
    const list: ChatState[] = [], pace = usualPace(path.join(this.dir, '../step-times.txt'));
    for (const name of names) {
      const id = name.slice(0, 8);
      try {
        const s = JSON.parse(readText(path.join(this.dir, name))) as Saved;
        if (!s.status || !STATUSES.includes(s.status) || !s.updated || Date.now() - Date.parse(s.updated) > KEEP_MS) continue;
        let t = this.files.get(id);
        if (!t) this.files.set(id, (t = new Transcript()));
        // The path comes from Claude Code itself. Only its own chat files are ever opened.
        if (s.transcript && /[\\/]projects[\\/].*\.jsonl$/.test(s.transcript)) t.update(s.transcript);
        list.push({ id, title: t.title, project: s.project ?? null, status: s.status, task: s.task ?? '', steps: (s.items ?? []).map((i) => ({ text: i.text, status: i.status ?? 'pending', ms: i.ms })), since: s.status === 'running' && s.tick ? s.tick : null, pace, recent: s.recent ?? [], said: t.said, began: s.began, updated_at: s.updated });
      } catch { /* being written: next time */ const old = this.list.find((c) => c.id === id); if (old) list.push(old); }
    }
    for (const id of this.files.keys()) if (!names.includes(`${id}.json`)) this.files.delete(id);
    list.sort((a, b) => Date.parse(a.began) - Date.parse(b.began));
    const text = JSON.stringify(list), changed = text !== this.last;
    this.last = text; this.list = list;
    return changed;
  }
}
