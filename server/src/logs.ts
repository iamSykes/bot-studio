import fs from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type { LogLine } from '@studio/shared/state';
import { readText } from './files.ts';

const KEEP = 2000;
// eslint-disable-next-line no-control-regex
const ANSI = /\x1b\[[0-9;?]*[ -/]*[@-~]|\x1b\][^\x07]*\x07/g;
const clean = (s: string) => s.replace(/\r$/, '').replace(ANSI, '').slice(0, 4000);

/** Follows a growing log file, counting lines and keeping the newest ones in memory. */
export class LogTail {
  lines: LogLine[] = [];
  private offset = 0;
  private n = 0;
  private partial = '';
  private decoder = new StringDecoder('utf8');
  private queue: Promise<void> = Promise.resolve();
  private file: string;
  private emit: (lines: LogLine[], reset: boolean) => void;
  constructor(file: string, emit: (lines: LogLine[], reset: boolean) => void) { this.file = file; this.emit = emit; }

  update(): Promise<void> {
    this.queue = this.queue.then(() => this.read()).catch(() => {});
    return this.queue;
  }

  private async read() {
    const fh = await fs.promises.open(this.file, 'r');
    try {
      const { size } = await fh.stat();
      const reset = size < this.offset;
      if (reset) { this.offset = 0; this.n = 0; this.partial = ''; this.lines = []; }
      const fresh: LogLine[] = [];
      const buf = Buffer.alloc(256 * 1024);
      for (;;) {
        const { bytesRead } = await fh.read(buf, 0, buf.length, this.offset);
        if (!bytesRead) break;
        let chunk = buf.subarray(0, bytesRead);
        if (this.offset === 0) {
          const utf16 = chunk[0] === 0xff && chunk[1] === 0xfe;
          this.decoder = new StringDecoder(utf16 ? 'utf16le' : 'utf8');
          if (utf16) chunk = chunk.subarray(2);
          else if (chunk[0] === 0xef && chunk[1] === 0xbb && chunk[2] === 0xbf) chunk = chunk.subarray(3);
        }
        this.offset += bytesRead;
        const parts = (this.partial + this.decoder.write(chunk)).split('\n');
        this.partial = parts.pop() ?? '';
        for (const p of parts) fresh.push({ n: ++this.n, text: clean(p) });
        if (fresh.length > KEEP * 2) fresh.splice(0, fresh.length - KEEP);
      }
      if (fresh.length || reset) {
        this.lines = [...this.lines, ...fresh].slice(-KEEP);
        this.emit(fresh.slice(-KEEP), reset);
      }
    } finally { await fh.close(); }
  }
}

/** Lines around a line number, or around the last line containing some text. */
export function logExcerpt(file: string, want: { line?: number; match?: string }, around = 150): { lines: LogLine[]; focus: number | null } {
  if (fs.statSync(file).size > 100 * 1024 * 1024) throw new Error('This log is over 100 MB, too large to search. Split or rotate it.');
  const all = readText(file).split('\n');
  if (all.at(-1) === '') all.pop();
  let focus = want.line && want.line <= all.length ? want.line : 0;
  if (!focus && want.match) focus = all.findLastIndex((l) => clean(l).includes(want.match!)) + 1;
  const from = focus ? Math.max(1, focus - around) : Math.max(1, all.length - around * 2);
  return { focus: focus || null, lines: all.slice(from - 1, focus ? focus + around : undefined).map((t, i) => ({ n: from + i, text: clean(t) })) };
}
