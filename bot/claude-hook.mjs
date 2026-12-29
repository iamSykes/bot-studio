// Claude Code runs this on its own events, so every session that works on a connected project shows up in Bot Studio.
// It only writes files, in .studio/ and beside itself. It never prints, never blocks Claude, and works while Bot Studio is closed.
// Usage: node claude-hook.mjs <studio.config.json>, with the event as JSON on stdin.
import fs from 'node:fs';
import path from 'node:path';

const at = Date.now() - performance.now(); // when the event happened, not when this got its turn
const HOME = path.join(import.meta.dirname, 'claude-sessions');
const iso = () => new Date().toISOString();
const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const clip = (s, n = 160) => (typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, n) : '');
const read = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
function write(file, data) {
  const tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${path.basename(file)}`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  for (let n = 0; ; n++) { try { return fs.renameSync(tmp, file); } catch (e) { if (n > 20) { fs.rmSync(tmp, { force: true }); throw e; } sleep(25); } }
}

/** One spelling for a Windows path, also when Git Bash wrote it as /c/Users. */
const flat = (s) => s.replace(/(^|[\s"'=(;])\/([a-z])\//gi, '$1$2:/').replace(/[\\/]+/g, '/').toLowerCase();
const within = (file, dir) => file === dir || file.startsWith(`${dir}/`);
function mentions(text, dir) {
  for (let i = text.indexOf(dir); i >= 0; i = text.indexOf(dir, i + 1)) if (/^($|[\s/"'`;&|)])/.test(text.slice(i + dir.length)) && (i === 0 || /[\s"'`=(/;]/.test(text[i - 1]))) return true;
  return false;
}

/** The project folder and its git worktrees, which bots use as second copies of the same project. The server has the same list. */
function folders(full) {
  const list = [full], dir = path.join(full, '.git', 'worktrees');
  try { for (const n of fs.readdirSync(dir)) try { list.push(path.dirname(fs.readFileSync(path.join(dir, n, 'gitdir'), 'utf8').trim())); } catch { /* removed */ } } catch { /* no worktrees */ }
  return list.map((d) => flat(d).replace(/\/$/, ''));
}

/** Projects this event touches. A change counts at once; reading only counts after three times, so a quick look does not. */
function touched(e, input, projects) {
  const cwd = flat(e.cwd ?? ''), hits = [];
  const places = projects.flatMap((p) => p.dirs.map((dir) => ({ p, dir }))).sort((a, b) => b.dir.length - a.dir.length);
  const inside = (file) => places.filter((x) => within(file, x.dir))[0]?.p;
  const file = input.file_path ?? input.notebook_path;
  const mine = typeof file === 'string' && inside(flat(path.isAbsolute(file) ? file : `${e.cwd}/${file}`));
  if (mine) hits.push([mine, /^(Edit|Write|MultiEdit|NotebookEdit)$/.test(e.tool_name) ? 4 : 1]);
  if (typeof input.command === 'string') {
    const text = flat(input.command.replace(/\\ /g, ' ')); // Bash may write a space as "\\ "
    for (const p of projects) {
      const named = p.dirs.some((dir) => mentions(text, dir) || (dir.startsWith(`${cwd}/`) && mentions(text, dir.slice(cwd.length + 1))));
      if (named) hits.push([p, text.includes('studio.mjs') ? 4 : 1]);
    }
  }
  // The folder a chat was opened in says less than what it works on, so it only counts while nothing else does.
  const home = hits.length ? null : inside(cwd);
  return home ? [[home, 0]] : hits;
}

/** Claude's own words for a step, or a file name. Never the command itself, which can hold private details. */
function describe(tool, input) {
  if (tool === 'AskUserQuestion') return clip(input.questions?.[0]?.question) || 'Asking you a question';
  if (tool === 'ExitPlanMode') return 'A plan is ready for you';
  if (typeof input.description === 'string') return clip(input.description);
  const file = input.file_path ?? input.notebook_path;
  if (typeof file === 'string') return `${/^(Edit|Write|MultiEdit|NotebookEdit)$/.test(tool) ? 'Editing' : 'Reading'} ${clip(path.win32.basename(file))}`;
  return '';
}

/** Follows the step list Claude keeps, and returns the step it is on. */
function plan(s, tool, input) {
  const list = input.items ?? input.todos;
  if (Array.isArray(list)) {
    const old = s.items ?? [];
    s.items = list.slice(0, 30).map((i) => {
      const text = clip(i?.content), was = old.find((o) => o.text === text && (o.status !== 'completed' || i?.status === 'completed'));
      return { text, status: i?.status, ms: was?.ms, kept: was?.kept };
    });
  }
  const items = s.items ?? [], current = () => items.findIndex((i) => i.status === 'in_progress');
  for (const n of Array.isArray(input.done) ? input.done : []) if (items[n - 1]) items[n - 1].status = 'completed';
  if (input.advance === true) { const i = current(), next = items.findIndex((x) => x.status === 'pending'); if (next >= 0) { if (i >= 0) items[i].status = 'completed'; items[next].status = 'in_progress'; } }
  if (items[input.start - 1]) { for (const i of items) if (i.status === 'in_progress') i.status = 'completed'; items[input.start - 1].status = 'in_progress'; }
  s.step = items[current()]?.text ?? '';
}

function main(e) {
  const sid = String(e.session_id ?? '').toLowerCase().replace(/[^0-9a-f]/g, '').slice(0, 8);
  const configFile = path.resolve(process.argv[2]);
  const config = read(configFile);
  if (sid.length < 8 || !config) return;
  const projects = (config.projects ?? []).map((p) => { const full = path.resolve(path.dirname(configFile), p.path); return { id: p.id, full, dirs: folders(full) }; });
  const event = e.hook_event_name, tool = String(e.tool_name ?? ''), input = e.tool_input && typeof e.tool_input === 'object' ? e.tool_input : {};
  const file = path.join(HOME, `${sid}.json`);
  const planning = event === 'PreToolUse' && !e.agent_id && (/__update_plan$/.test(tool) || tool === 'TodoWrite');
  const hits = touched(e, input, projects);

  // Claude starts several tools at once, so several of these run at once. They take turns.
  fs.mkdirSync(HOME, { recursive: true });
  const lock = `${file}.lock`;
  for (let n = 0; ; n++) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch {
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 4000) fs.rmSync(lock, { force: true }); } catch { /* released */ }
      if (n > 120) return;
      sleep(15);
    }
  }
  try {
    const s = read(file) ?? { began: iso(), bots: [], score: {} };
    if (!projects.some((p) => p.id === s.project)) s.project = undefined;
    handle(s);
    if (event === 'SessionEnd') fs.rmSync(file, { force: true }); else write(file, s);
  } finally { fs.rmSync(lock, { force: true }); }

  function handle(s) {
    const auto = `claude-${sid}`;
    const studio = () => { const p = projects.find((x) => x.id === s.project); const dir = p && path.join(p.full, '.studio'); return dir && fs.existsSync(path.join(dir, 'heartbeats')) ? dir : null; };
    const beatFile = (bot) => path.join(studio(), 'heartbeats', `${bot}.json`);
    /** What the chat itself is doing, for Theater. Kept for every chat, in a connected project or not. */
    const note = (status, task) => {
      if (task && task !== s.recent?.at(-1)?.text && status !== 'idle') s.recent = [...(s.recent ?? []), { at: iso(), text: task }].slice(-12);
      s.status = status; s.updated = iso();
    };
    const beat = (bot, status, task) => {
      if (!studio()) return;
      const old = read(beatFile(bot));
      if (!old && bot !== auto) return;
      const words = task || old?.task || 'Working';
      const same = old && old.status === status && old.task === words;
      if (same && Date.now() - Date.parse(old.updated_at) < 30_000) return;
      const base = old ?? { protocol: 1, bot_id: bot, role: 'other', name: `Claude, ${new Date(s.began).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}` };
      const next = { ...base, status, task: words, task_started_at: old?.task === words && old.task_started_at && old.status !== 'idle' ? old.task_started_at : iso(), updated_at: iso() };
      if (status !== 'waiting_approval') delete next.waiting_task_id;
      if (status !== 'rate_limited') delete next.rate_limit;
      write(beatFile(bot), next);
      if (bot === auto && !same) fs.appendFileSync(path.join(studio(), 'logs', `${bot}.log`), `${new Date().toTimeString().slice(0, 8)} ${{ running: '', idle: 'Finished: ', waiting_approval: 'Waiting for you: ', rate_limited: '', error: 'ERROR ' }[status]}${words}\n`);
    };
    /** Bots that report for themselves keep their own words. This only keeps their signal alive and ends their work. */
    const settle = (status, task) => {
      for (const b of s.bots) if (studio() && read(beatFile(b))?.status === 'running') beat(b, status, task);
      if (!s.bots.length && (status !== 'idle' || fs.existsSync(studio() ? beatFile(auto) : ''))) beat(auto, status, task);
    };

    // Time counts for the current step while Claude works, not while it waits. A gap of an hour means the PC slept.
    const now = s.items?.find((i) => i.status === 'in_progress');
    if (now && s.status === 'running' && at > s.tick && at - s.tick < 3600_000) now.ms = Math.round((now.ms ?? 0) + at - s.tick);
    if (!(s.tick > at)) s.tick = Math.round(at);

    if (planning) plan(s, tool, input);
    // Claude closes its list with this instead of ticking the last step. While it waits for an answer, the step stays open.
    if (event === 'PreToolUse' && !e.agent_id && /__wrap_up$/.test(tool) && input.blocked !== true) { for (const i of s.items ?? []) if (i.status === 'in_progress') i.status = 'completed'; s.step = ''; }
    // Finished steps teach Bot Studio how long one usually takes. Only the number is kept.
    for (const i of s.items ?? []) if (i.status === 'completed' && i.ms > 0 && !i.kept) { i.kept = true; fs.appendFileSync(path.join(HOME, '../step-times.txt'), `${i.ms}\n`); }
    if (event === 'UserPromptSubmit') {
      if (s.quiet !== false) s.bots = [];
      // An unfinished list stays until Claude writes a new one: the message may be an answer, or a notice that background work ended.
      if (s.quiet !== false && !s.items?.some((i) => i.status !== 'completed')) { s.items = []; s.step = ''; }
      s.waiting = null; s.quiet = false; s.prompted = at;
    }

    s.cwd = e.cwd; s.transcript = e.transcript_path;
    // Recent work counts most, so a project fades from a chat that has moved on to something else.
    if (event === 'PreToolUse' && (input.file_path || input.notebook_path || input.command)) for (const k of Object.keys(s.score)) s.score[k] = Math.round(s.score[k] * 95) / 100;
    if (s.project && s.score[s.project] < 0.3 && s.score[s.project] > 0 && !hits.length) { settle('idle'); s.project = undefined; s.bots = []; }
    for (const [p, weight] of hits) {
      s.score[p.id] = (s.score[p.id] ?? 0) + weight;
      if (s.project === p.id) continue;
      // The folder it was opened in is a first guess. After that, the project with clearly more recent work wins.
      if (weight ? s.score[p.id] < 2.7 || s.score[p.id] <= (s.score[s.project] ?? 0) * 1.5 : s.project) continue;
      if (s.project) settle('idle');
      s.project = p.id; s.bots = [];
    }
    if (event === 'Stop' || event === 'Interrupt' || event === 'SessionEnd' || event === 'StopFailure') {
      if (s.prompted > at) return; // the next message is already being worked on
      s.waiting = null;
      if (event === 'Stop' && (e.background_tasks ?? []).some((t) => /subagent|workflow|teammate/i.test(t?.type))) return;
      s.quiet = true; s.quietAt = at;
      const limit = e.error === 'rate_limit' || e.error === 'billing_error';
      if (event !== 'StopFailure') { note('idle'); return settle('idle'); }
      s.task = limit ? 'Stopped at a usage limit' : `Stopped: ${clip(String(e.error ?? 'unknown').replaceAll('_', ' '))}`;
      note(limit ? 'rate_limited' : 'error', s.task);
      return settle(s.status, s.task);
    }
    if (s.quietAt > at || (s.quiet && e.agent_id)) return; // arrived late
    s.quiet = false;

    const own = /studio\.mjs["']?\s+(?:status|log|run-start|review)\s+["']?([A-Za-z0-9_][\w.-]{0,99})/.exec(typeof input.command === 'string' ? input.command : '')?.[1];
    if (own && event === 'PreToolUse') {
      s.bots = [...s.bots.filter((b) => b !== own), own];
      if (studio()) fs.rmSync(beatFile(auto), { force: true });
    }
    const text = describe(tool, input), key = `${tool}|${text}`;
    if (event === 'PermissionRequest' || (event === 'PreToolUse' && (tool === 'AskUserQuestion' || tool === 'ExitPlanMode'))) {
      s.waiting = { key, agent: e.agent_id ?? '', at };
      s.task = text || 'Claude needs your permission';
      note('waiting_approval', s.task);
      return beat(auto, 'waiting_approval', s.task);
    }
    if (s.waiting) {
      // Other tools of the same batch may still finish while the question is open.
      const answered = event === 'PreToolUse' ? (e.agent_id ?? '') === s.waiting.agent && at - s.waiting.at > 3000 : event !== 'UserPromptSubmit' && s.waiting.key === key;
      if (!answered && event !== 'UserPromptSubmit') return;
      s.waiting = null;
      if (s.bots.length && studio()) fs.rmSync(beatFile(auto), { force: true });
    }
    const starting = event === 'UserPromptSubmit' ? 'Starting on your message' : '';
    note('running', starting || (event === 'PreToolUse' ? text : ''));
    s.task = starting || s.step || (event === 'PreToolUse' ? text : '') || s.task || 'Working';
    if (s.bots.length) { const b = s.bots.at(-1); if (studio() && read(beatFile(b))?.status === 'running') beat(b, 'running'); return; }
    beat(auto, 'running', s.task);
  }
}

try { main(JSON.parse(fs.readFileSync(0, 'utf8'))); } catch { /* reporting must never get in Claude's way */ }
