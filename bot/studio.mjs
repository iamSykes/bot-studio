#!/usr/bin/env node
// Bot Studio helper for bots. Bot Studio copies this into each project as .studio/studio.mjs.
// No dependencies. Run it with no arguments for help. Never writes to approvals/ or control/.
import fs from 'node:fs';
import path from 'node:path';

const HERE = import.meta.dirname;
const now = () => new Date().toISOString();
const [cmd, ...rest] = process.argv.slice(2);
const flags = {}, args = [];
for (let i = 0; i < rest.length; i++) {
  if (rest[i].startsWith('--')) flags[rest[i].slice(2)] = rest[i + 1] === undefined || rest[i + 1].startsWith('--') ? 'true' : rest[++i];
  else args.push(rest[i]);
}
const fail = (m) => { console.error(m); process.exit(1); };
const id = (s, what) => (/^[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/.test(s ?? '') ? s : fail(`${what} must use letters, digits, dot, dash or underscore`));
const read = (rel) => { try { return JSON.parse(fs.readFileSync(path.join(HERE, rel), 'utf8').replace(/^\uFEFF/, '')); } catch { return null; } };
function write(rel, data) {
  const file = path.join(HERE, rel), tmp = path.join(path.dirname(file), `.tmp-${process.pid}-${path.basename(file)}`);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  for (let n = 0; ; n++) { try { return fs.renameSync(tmp, file); } catch (e) { if (n > 20) throw e; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); } }
}
const append = (rel, line) => { const f = path.join(HERE, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.appendFileSync(f, line + '\n'); };
const projectPath = (p) => {
  const root = path.dirname(HERE), full = path.resolve(p), rel = path.relative(root, full).split(path.sep).join('/');
  if (!fs.existsSync(full)) fail(`File not found: ${full}`);
  if (rel.startsWith('..') || path.isAbsolute(rel)) fail(`The file must be inside the project: ${root}`);
  return rel;
};
function beat(bot, change) {
  const old = read(`heartbeats/${bot}.json`) ?? { protocol: 1, bot_id: bot, role: 'other', name: bot, status: 'idle', task: '' };
  const next = { ...old, ...change, updated_at: now() };
  if (change.task !== undefined && change.task !== old.task) next.task_started_at = now();
  for (const k of Object.keys(next)) if (next[k] === undefined) delete next[k];
  write(`heartbeats/${bot}.json`, next);
}
const control = (bot) => { if (read(`control/${bot}.json`)?.action === 'pause') console.log('PAUSED: the person asked this bot to pause. Finish the current step, set your status to idle, then run: wait-resume'); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const HELP = `node .studio/studio.mjs <command>

  status <bot> <running|waiting_approval|rate_limited|error|idle> "<task>" [--role qa] [--name QA] [--window-start ISO] [--resets-at ISO]
  log <bot> "<text>"
  run-start <bot> <run_id> <qa|exploit|render_shot|balance> "<title>" [--total 34 | --tests "gate|vault|boss"]
  test <run_id> <running|passed|failed> "<name>" [--detail text] [--picture file]     one test of that run
  run-end <run_id> <passed|failed|cancelled> "<summary>"
  finding <run_id> <critical|warning|info> <test_result|crash|clipping|exploit|balance|performance> "<title>" [--detail text] [--match "log text"]
  review <bot> <task_id> "<title>" [--notes text] [--video file --fps 24] [--before file --after file --pass art|ui|level_theme|lighting|clipping]
  wait <task_id> [--minutes 9]      waits for the decision and prints it; exit code 2 means no decision yet, so run it again
  wait-resume <bot> [--minutes 9]   waits until the person presses Resume

Roles: ideas qa exploit balance art_review asset_builder animation research other. Full rules: .studio/BOT_PROTOCOL.md`;

switch (cmd) {
  case 'status': {
    const [bot, status, task = ''] = args; id(bot, 'bot');
    if (!['running', 'waiting_approval', 'rate_limited', 'error', 'idle'].includes(status)) fail(HELP);
    const limit = status === 'rate_limited' ? { window_started_at: flags['window-start'] ?? now(), ...(flags['resets-at'] ? { resets_at: flags['resets-at'] } : {}) } : undefined;
    beat(bot, { status, task, ...(flags.role ? { role: flags.role } : {}), ...(flags.name ? { name: flags.name } : {}), rate_limit: limit, waiting_task_id: undefined });
    control(bot); break;
  }
  case 'log': id(args[0], 'bot'); append(`logs/${args[0]}.log`, `${new Date().toTimeString().slice(0, 8)} ${args[1] ?? ''}`); break;
  case 'run-start': {
    const [bot, run, kind, title] = args; id(bot, 'bot'); id(run, 'run_id'); if (!title) fail(HELP);
    write(`runs/${run}.json`, { protocol: 1, run_id: run, bot_id: bot, kind, title, status: 'running', started_at: now(), ...(Number(flags.total) > 0 ? { total: Number(flags.total) } : {}) });
    if (flags.tests) append(`tests/${run}.jsonl`, flags.tests.split('|').map((n) => n.trim()).filter(Boolean).map((name) => JSON.stringify({ name, status: 'waiting', ts: now() })).join('\n'));
    beat(bot, { status: 'running', task: title }); control(bot); break;
  }
  case 'run-end': {
    const run = read(`runs/${id(args[0], 'run_id')}.json`) ?? fail(`No run called ${args[0]}`);
    if (!['passed', 'failed', 'cancelled'].includes(args[1])) fail(HELP);
    write(`runs/${args[0]}.json`, { ...run, status: args[1], ended_at: now(), ...(args[2] ? { summary: args[2] } : {}) }); break;
  }
  case 'test': {
    const [run, status, name] = args; if (!read(`runs/${id(run, 'run_id')}.json`)) fail(`No run called ${run}`);
    if (!name || !['waiting', 'running', 'passed', 'failed'].includes(status)) fail(HELP);
    append(`tests/${run}.jsonl`, JSON.stringify({ name, status, ts: now(), ...(flags.detail ? { detail: flags.detail } : {}), ...(flags.picture ? { picture: projectPath(flags.picture) } : {}) })); break;
  }
  case 'finding': {
    const [run, severity, type, title] = args; const r = read(`runs/${id(run, 'run_id')}.json`) ?? fail(`No run called ${run}`); if (!title) fail(HELP);
    append(`findings/${run}.jsonl`, JSON.stringify({ id: `f${Date.now()}-${process.pid}`, ts: now(), severity, type, title, bot_id: r.bot_id, ...(flags.detail ? { detail: flags.detail } : {}), ...(flags.match ? { log_match: flags.match } : {}) })); break;
  }
  case 'review': {
    const [bot, task, title] = args; id(bot, 'bot'); id(task, 'task_id'); if (!title) fail(HELP);
    const revision = (read(`reviews/${task}.json`)?.revision ?? 0) + 1;
    const base = { protocol: 1, task_id: task, revision, bot_id: bot, title, submitted_at: now(), ...(flags.notes ? { notes: flags.notes } : {}) };
    if (flags.video) write(`reviews/${task}.json`, { ...base, kind: 'playblast', video: projectPath(flags.video), fps: Number(flags.fps ?? 24) });
    else if (flags.before && flags.after) write(`reviews/${task}.json`, { ...base, kind: 'before_after', pass: flags.pass ?? 'art', pairs: [{ label: flags.label ?? 'Main', before: projectPath(flags.before), after: projectPath(flags.after) }] });
    else write(`reviews/${task}.json`, { ...base, kind: 'general' });
    beat(bot, { status: 'waiting_approval', task: title, waiting_task_id: task });
    console.log(`Sent revision ${revision}. Now run: wait ${task}`); break;
  }
  case 'wait': {
    const review = read(`reviews/${id(args[0], 'task_id')}.json`) ?? fail(`No review called ${args[0]}`);
    const end = Date.now() + Number(flags.minutes ?? 9) * 60_000;
    for (let n = 0; ; n++) {
      const a = read(`approvals/${args[0]}.json`);
      if (a && a.revision === review.revision && a.decision !== 'paused') { console.log(JSON.stringify(a, null, 2)); break; }
      if (Date.now() > end) { console.log('No decision yet. This is not approval. Run the same command again.'); process.exit(2); }
      if (n % 10 === 0) beat(review.bot_id, {});
      await sleep(3000);
    }
    break;
  }
  case 'wait-resume': {
    const end = Date.now() + Number(flags.minutes ?? 9) * 60_000; id(args[0], 'bot');
    while (read(`control/${args[0]}.json`)?.action === 'pause') { if (Date.now() > end) { console.log('Still paused. Run the same command again.'); process.exit(2); } await sleep(3000); }
    console.log('Resumed.'); break;
  }
  default: console.log(HELP); if (cmd) process.exit(1);
}
