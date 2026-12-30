import fs from 'node:fs';
import path from 'node:path';
import type { ChatState } from '@studio/shared/state';
import { readText } from './files.ts';
import { ChatTests } from './tests.ts';

const KEEP_MS = 24 * 3600_000;
const FIRST = 2 << 20; // how far back to look in a chat when first seeing it
const STATUSES = ['running', 'waiting_approval', 'rate_limited', 'error', 'idle'];

interface Saved { project?: string; cwd?: string; transcript?: string; began: string; updated?: string; status?: ChatState['status']; task?: string; tick?: number; items?: { text: string; status?: string; ms?: number }[]; recent?: { at: string; text: string }[] }
interface Part { type?: string; text?: string; id?: string; name?: string; input?: { command?: unknown; description?: unknown; task_id?: unknown }; tool_use_id?: string; is_error?: boolean; content?: unknown }
interface Line { type?: string; timestamp?: string; cwd?: string; content?: unknown; isSidechain?: boolean; customTitle?: string; aiTitle?: string; message?: { content?: unknown } }

/** Follows one chat file for its title, its tests and Claude's newest words. They stay in memory and are never saved again. */
class Transcript {
  private offset = -1;
  private custom = '';
  private made = '';
  said = '';
  readonly tests: ChatTests;
  constructor(id: string) { this.tests = new ChatTests(id); }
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
  private result(o: Line, at: string) {
    const c = o.message?.content, words = (x: unknown) => (typeof x === 'string' ? x : Array.isArray(x) ? (x as Part[]).map((p) => p.text ?? '').join('\n') : '');
    if (o.type === 'user' && Array.isArray(c)) for (const p of c as Part[]) if (p.type === 'tool_result' && p.tool_use_id) this.tests.answer(p.tool_use_id, words(p.content), !!p.is_error, at);
    // Only the notice itself counts, not a chat or a summary that quotes one.
    const note = o.type === 'user' ? words(c) : o.type === 'queue-operation' ? words(o.content) : '';
    if (/^\s*<task-notification>/.test(note)) this.tests.notice(note, at);
  }
  private line(text: string) {
    // Answers can be very long, so they are only read while a test is running.
    const open = this.tests.waiting, about = open.length > 0 && open.some((r) => text.includes(r.task));
    if (!about && !/"type":"(assistant|custom-title|ai-title)"/.test(text)) return;
    let o: Line;
    try { o = JSON.parse(text) as Line; } catch { return; }
    if (about && !o.isSidechain && o.timestamp) this.result(o, o.timestamp);
    if (o.type === 'custom-title' && o.customTitle) this.custom = o.customTitle;
    else if (o.type === 'ai-title' && o.aiTitle) this.made = o.aiTitle;
    else if (o.type === 'assistant' && !o.isSidechain && Array.isArray(o.message?.content)) {
      for (const c of o.message.content as Part[]) if (c.type === 'tool_use' && c.id && typeof c.input?.command === 'string' && o.timestamp) this.tests.start({ id: c.id, command: c.input.command, title: typeof c.input.description === 'string' ? c.input.description : '', cwd: o.cwd ?? '', at: o.timestamp });
      for (const c of o.message.content as Part[]) if (c.type === 'tool_use' && c.name === 'TaskStop' && typeof c.input?.task_id === 'string' && o.timestamp) this.tests.stop(c.input.task_id, o.timestamp);
      const words = (o.message.content as Part[]).filter((c) => c.type === 'text' && c.text?.trim()).map((c) => c.text).join('\n').trim();
      if (words) this.said = words.replace(/```[\s\S]*?(```|$)/g, '').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/^#+\s*/gm, '').replace(/\*\*|`/g, '').replace(/\n{2,}/g, '\n').trim().slice(0, 1200);
    }
  }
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
    const list: ChatState[] = [];
    for (const name of names) {
      const id = name.slice(0, 8);
      try {
        const s = JSON.parse(readText(path.join(this.dir, name))) as Saved;
        if (!s.status || !STATUSES.includes(s.status) || !s.updated || Date.now() - Date.parse(s.updated) > KEEP_MS) continue;
        let t = this.files.get(id);
        if (!t) this.files.set(id, (t = new Transcript(id)));
        // The path comes from Claude Code itself. Only its own chat files are ever opened.
        if (s.transcript && /[\\/]projects[\\/].*\.jsonl$/.test(s.transcript)) t.update(s.transcript);
        list.push({ id, title: t.title, project: s.project ?? null, status: s.status, task: s.task ?? '', steps: (s.items ?? []).map((i) => ({ text: i.text, status: i.status ?? 'pending', ms: i.ms })), since: s.status === 'running' && s.tick ? s.tick : null, recent: s.recent ?? [], runs: t.tests.state(s.status !== 'running'), said: t.said, began: s.began, updated_at: s.updated });
      } catch { /* being written: next time */ const old = this.list.find((c) => c.id === id); if (old) list.push(old); }
    }
    for (const id of this.files.keys()) if (!names.includes(`${id}.json`)) this.files.delete(id);
    list.sort((a, b) => Date.parse(a.began) - Date.parse(b.began));
    const text = JSON.stringify(list), changed = text !== this.last;
    this.last = text; this.list = list;
    return changed;
  }
}
