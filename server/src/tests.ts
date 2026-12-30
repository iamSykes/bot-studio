import fs from 'node:fs';
import path from 'node:path';
import type { ChatRun, Tests } from '@studio/shared/state';

type Status = 'waiting' | 'running' | 'passed' | 'failed';
interface One { status: Status; at: string | null; detail?: string; picture?: string }
const MARK = { waiting: 'w', running: 'r', passed: 'p', failed: 'x' } as const;
const MAX = 600;

/** The name without the count and the time that test programs print behind it. */
const tidy = (s: string) => s.split(/\s{2,}(?=\d)/)[0]!.replace(/\s+[([]\d[\d.,:]*\s*(ms|s|m|%)?[)\]]?\s*$/i, '').replace(/\s+/g, ' ').trim().slice(0, 160);
const LINES: [RegExp, (m: RegExpExecArray) => [string, boolean]][] = [
  [/^(PASS|FAIL)(?:ED)?:?\s+([\w"'./[(].*)$/, (m) => [m[2]!, m[1] === 'PASS']],
  [/^\s*([✔✓√]|[✖✕✗×])\s+(?!failing tests:)(\S.*)$/, (m) => [m[2]!, '✔✓√'.includes(m[1]!)]],
  [/^\s*(ok|not ok) \d+ - (\S.*)$/, (m) => [m[2]!, m[1] === 'ok']],
  [/^(\S+::\S.*?) (PASSED|FAILED)\b/, (m) => [m[1]!, m[2] === 'PASSED']],
  [/^\s*--- (PASS|FAIL): (\S+)/, (m) => [m[2]!, m[1] === 'PASS']],
];

/** The results of one test run, put together from what bots report or from what a test program prints. */
export class Results {
  private all = new Map<string, One>();
  private sum = { passed: 0, failed: 0, total: 0 };
  private last = '';
  get size() { return this.all.size + this.sum.passed + this.sum.failed; }
  get broken() { return this.sum.failed > 0 || [...this.all.values()].some((t) => t.status === 'failed'); }
  plan(total: number) { this.sum.total = total; }

  set(name: string, status: Status, at: string | null, more: { detail?: string; picture?: string } = {}) {
    const old = this.all.get(name);
    if (!old && this.all.size >= MAX) return;
    // Test programs often list the failures again at the end. The first time is when it happened.
    this.all.set(name, old?.status === status ? { ...old, ...more } : { status, at, ...more });
  }

  read(line: string, at: string | null) {
    const text = line.replace(/\x1b\[[\d;]*m/g, '').trimEnd();
    if (!text || text.length > 400) return;
    for (const [shape, get] of LINES) {
      const m = shape.exec(text);
      if (!m) continue;
      const [raw, good] = get(m), name = tidy(raw);
      if (name) { this.set(name, good ? 'passed' : 'failed', at); this.last = good ? '' : name; }
      return;
    }
    const why = /^\s+(?:FAIL:?\s+|(?=\w*(?:Error|Exception)\b))(\S.*)$/.exec(text)?.[1], failed = this.all.get(this.last);
    if (why && failed && !failed.detail) { failed.detail = why.slice(0, 300); return; }
    const n = (r: RegExp) => { const m = r.exec(text); return m && m.slice(1).map(Number); };
    let m: number[] | null;
    if ((m = n(/^(\d+) of (\d+) passed\b/))) { this.add(m[0]!, m[1]! - m[0]!); }
    else if ((m = n(/\bAll (\d+) required tests passed\b/))) this.add(m[0]!, 0);
    else if ((m = n(/\b(\d+) required tests failed\b/))) this.add(0, m[0]!);
    else if ((m = n(/^(\d+) tests completed, (\d+) failed/))) this.add(m[0]! - m[1]!, m[1]!);
    else if ((m = n(/^ℹ pass (\d+)$/))) this.add(m[0]!, 0);
    else if ((m = n(/^ℹ fail (\d+)$/))) this.add(0, m[0]!);
    else if ((m = n(/^1\.\.(\d+)$/))) this.sum.total += m[0]!;
  }
  private add(passed: number, failed: number) { this.sum.passed += passed; this.sum.failed += failed; }

  state(running: boolean): Tests {
    const tests = [...this.all.entries()], count = (s: Status) => tests.filter(([, t]) => t.status === s).length;
    const extra = (n: number, c: string) => c.repeat(Math.min(MAX, Math.max(0, n)));
    let marks = tests.map(([, t]) => MARK[!running && t.status === 'running' ? 'waiting' : t.status]).join('') + extra(this.sum.passed - count('passed'), 'p') + extra(this.sum.failed - count('failed'), 'x');
    if (running) marks += extra(this.sum.total - marks.length, 'w');
    return {
      marks: marks.slice(0, MAX),
      now: running ? tests.filter(([, t]) => t.status === 'running').map(([name]) => name).slice(0, 20) : [],
      failed: tests.filter(([, t]) => t.status === 'failed').slice(-20).map(([name, t]) => ({ name, at: t.at, detail: t.detail, picture: t.picture })),
    };
  }
}

const PROGRAM = [
  /\b(npm|pnpm|yarn|bun)\s+(run\s+)?test\b/, /\bnode\b[^;|&\n]*\s--test\b/, /\b(pytest|vitest|jest)\b/, /\b(cargo|go|dotnet|flutter|dart|mvn|ctest)\s+test\b/,
  /\bgradlew?\b[^;|&\n]*\s(\w*test|check)\b/i, /\b(python3?|py|node|sh|bash|lune|luau|deno|bun|npx)\s+(-\S+\s+)*[^\s;|&]*(test|suite|rules)[^\s;|&]*\.(py|m?[jt]s|sh|luau?)\b/i,
];
/** Whether a command starts a test program. Looking at a test file or an old result does not count. */
export const isTest = (command: string) => { const c = command.replace(/(-x|--exclude-task)\s+\w*test\w*/gi, ''); return !/studio\.mjs["']?\s+run-start/.test(c) && PROGRAM.some((p) => p.test(c)); };

/** Text files that a command writes its output to. A part only the shell knows, such as $i, becomes a star. */
export function outputs(command: string, cwd: string): string[] {
  const known = new Map([...command.matchAll(/(?:^|[;&\s])(\w+)=("[^"$`]*"|'[^']*'|[^\s;&"'$`()]+)/g)].map((m) => [m[1]!, m[2]!.replace(/^["']|["']$/g, '')]));
  const fill = (s: string) => s.replace(/["']/g, '').replace(/\$\{?(\w+)\}?/g, (_, k: string) => known.get(k) ?? '*').replace(/^\/([a-z])\//i, '$1:/');
  const found = new Set<string>();
  let dir = cwd;
  for (const m of command.matchAll(/(?:^|[;&\n(]\s*)cd\s+("[^"]*"|'[^']*'|[^\s;&)]+)|>{1,2}\s*("[^"]*"|[^\s;&|)]+)/g)) {
    if (m[1]) dir = path.resolve(dir, fill(m[1]));
    else if (/\.(txt|log|out)$/i.test(fill(m[2]!))) found.add(path.resolve(dir, fill(m[2]!)));
  }
  return [...found].filter((f) => !path.dirname(f).includes('*')).slice(0, 6);
}
const expand = (file: string): string[] => {
  if (!file.includes('*')) return [file];
  const dir = path.dirname(file), shape = new RegExp(`^${path.basename(file).split('*').map((s) => s.replace(/[.+?^${}()|[\]\\]/g, '\\$&')).join('.*')}$`);
  try { return fs.readdirSync(dir).filter((n) => shape.test(n)).slice(0, 20).map((n) => path.join(dir, n)); } catch { return []; }
};

interface Run extends Omit<ChatRun, 'tests'> { results: Results; use: string; task: string; files: string[]; read: Map<string, number>; rereads: boolean }
interface Use { id: string; command: string; title: string; cwd: string; at: string }
const LIMIT = 4 << 20, KEEP_MS = 12 * 3600_000;

/** Finds the tests that a Claude chat runs, from its own chat file and the output files of its commands. */
export class ChatTests {
  private runs: Run[] = [];
  /** Which of them are test programs for sure, also when they printed no names. */
  private sure = new Set<string>();
  private seen = new Set<string>();
  private chat: string;
  constructor(chat: string) { this.chat = chat; }
  get waiting() { return this.runs.filter((r) => r.status === 'running'); }

  start(u: Use) {
    if (!isTest(u.command)) return;
    if (PROGRAM.slice(0, 5).some((p) => p.test(u.command))) this.sure.add(u.id);
    this.runs.push({ id: `chat-${this.chat}-${u.id.slice(-10)}`, title: u.title.slice(0, 200) || 'Tests', status: 'running', started_at: u.at, ended_at: null, results: new Results(), use: u.id, task: u.id, files: outputs(u.command, u.cwd), read: new Map(), rereads: /\b(cat|tail|head|grep|type|Get-Content)\b/.test(u.command) });
    this.runs = this.runs.slice(-8);
  }
  /** The answer to a command: its whole output, or the file that a command in the background writes to. */
  answer(id: string, text: string, bad: boolean, at: string) {
    const r = this.waiting.find((x) => x.task === id);
    if (!r) return;
    const back = /running in background with ID: (\w+)\. Output is being written to: (\S.*?[\\/]tasks[\\/]\w+\.output)\b/.exec(text);
    if (back) { r.task = back[1]!; r.files.push(back[2]!); return; }
    this.follow(r, at);
    this.take(r, text.split('\n'), null);
    this.end(r, /interrupted by user|user doesn't want/i.test(text) ? 'cancelled' : bad ? 'failed' : 'passed', at);
  }
  /** Claude Code tells a chat when a background command has ended. */
  notice(text: string, at: string) {
    for (const r of this.waiting) {
      const i = text.indexOf(`<task-id>${r.task}</task-id>`);
      if (i < 0) continue;
      const part = text.slice(i, i + 2000), status = /<status>(\w+)<\/status>/.exec(part)?.[1];
      if (!status) continue;
      this.follow(r, at);
      this.end(r, status === 'killed' || status === 'stopped' ? 'cancelled' : status === 'completed' && !/exit code [1-9]/.test(part) ? 'passed' : 'failed', at);
    }
  }
  /** Claude stopped the command itself. No notice follows. */
  stop(task: string, at: string) { const r = this.waiting.find((x) => x.task === task); if (r) { this.follow(r, at); this.end(r, 'cancelled', at); } }
  private end(r: Run, status: 'passed' | 'failed' | 'cancelled', at: string) { r.status = r.results.broken ? 'failed' : status; r.ended_at = at; }
  private take(r: Run, lines: string[], at: string | null) {
    for (const raw of lines) {
      const line = raw.replace(/\r$/, '');
      if (r.rereads && line.trim() && this.seen.has(line)) continue; // an old result that is being read again
      const before = r.results.size;
      r.results.read(line, at);
      if (r.results.size > before) this.seen.add(line);
    }
    if (this.seen.size > 5000) this.seen = new Set([...this.seen].slice(-2500));
  }
  /** Reads what the output files of a run gained. */
  private follow(r: Run, ended?: string) {
    const from = Date.parse(r.started_at), at = ended && Date.now() - Date.parse(ended) > 5000 ? null : new Date().toISOString();
    for (const file of r.files.flatMap(expand)) {
      let fd: number | undefined;
      try {
        const st = fs.statSync(file), offset = r.read.get(file) ?? 0;
        // A file from before this run, or one that a later run wrote again, says nothing about it.
        if (st.mtimeMs < from - 2000 || (ended && !offset && st.mtimeMs > Date.parse(ended) + 10_000) || st.size <= offset || offset > LIMIT) continue;
        fd = fs.openSync(file, 'r');
        const buf = Buffer.alloc(Math.min(st.size - offset, LIMIT)), n = fs.readSync(fd, buf, 0, buf.length, offset);
        const end = ended ? n : buf.subarray(0, n).lastIndexOf(10) + 1;
        if (!end) continue;
        r.read.set(file, offset + end);
        this.take(r, buf.toString('utf8', 0, end).split('\n'), at);
      } catch { /* not there yet */ } finally { if (fd !== undefined) fs.closeSync(fd); }
    }
  }
  /** Once a second. `quiet` means the chat has stopped, so a command that it was waiting for has too. */
  state(quiet: boolean): ChatRun[] {
    for (const r of this.waiting) {
      this.follow(r);
      const background = r.files.some((f) => f.endsWith('.output'));
      if ((quiet && !background) || Date.now() - Date.parse(r.started_at) > KEEP_MS) this.end(r, 'cancelled', new Date().toISOString());
    }
    return this.runs.filter((r) => (r.status === 'running' || r.results.size > 0 || this.sure.has(r.use)) && Date.now() - Date.parse(r.started_at) < KEEP_MS).map((r) => ({ id: r.id, title: r.title, status: r.status, started_at: r.started_at, ended_at: r.ended_at, tests: r.results.state(r.status === 'running') }));
  }
}
