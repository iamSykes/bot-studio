import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { WebSocket } from 'ws';
import { Approval, Control, Finding, Heartbeat, ID_PATTERN, Review, Run, Test } from '@studio/shared/protocol';
import type { GitInfo, ProjectState, ServerMessage, SessionInfo, SettingsInfo, StudioAlert } from '@studio/shared/state';
import { timeLeft } from '../../web/src/eta.ts';
import { newer } from '../../desktop/updater.ts';
import { Account } from '../src/account.ts';
import { createStudio } from '../src/app.ts';
import { Chats } from '../src/chats.ts';
import { JpegSplitter, ownerOf } from '../src/capture.ts';
import { ROOT } from '../src/config.ts';
import { worktrees } from '../src/files.ts';
import { PhoneLink } from '../src/phone.ts';
import { remoteAllowed } from '../src/security.ts';
import { ChatTests, Results, isTest, outputs } from '../src/tests.ts';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-test-'));
const proj = path.join(tmp, 'game'), studioDir = path.join(proj, '.studio'), cfgFile = path.join(tmp, 'studio.config.json');
const baseCfg = { port: 0, watchdogSeconds: 2, staleAfterSeconds: 120, projects: [{ id: 'game', name: 'Game', path: './game' }] };
const alerts: StudioAlert[] = [];
let studio: Awaited<ReturnType<typeof createStudio>>, base = '';
const now = (s = 0) => new Date(Date.now() + s * 1000).toISOString();
const put = (rel: string, data: unknown) => fs.writeFileSync(path.join(studioDir, rel), typeof data === 'string' ? data : JSON.stringify(data));
const state = () => studio.projects.get('game')!.state();
async function until<T>(what: string, f: () => T | undefined | false | null, ms = 8000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) { const v = f(); if (v) return v; if (Date.now() > end) assert.fail(`timed out: ${what}`); await new Promise((r) => setTimeout(r, 30)); }
}
/** This device's sign-in, sent with everything below unless a test says otherwise. */
let cookie = '';
const fetch = (url: string, o: RequestInit = {}) => globalThis.fetch(url, { ...o, headers: { cookie, ...(o.headers as Record<string, string>) } });
const socket = (at: string, more: object = {}) => new WebSocket(base.replace('http', 'ws') + at, { headers: { cookie }, ...more });
const post = (p: string, body: unknown, headers = {}) => fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
/** fetch() will not send a forged Host header, so use http directly. */
const rawGet = (p: string, headers: Record<string, string>) => new Promise<number>((res, rej) => http.get(base + p, { headers: { cookie, ...headers } }, (r) => { r.resume(); res(r.statusCode!); }).on('error', rej));
const review = { protocol: 1, task_id: 'look', revision: 1, bot_id: 'art', kind: 'general', title: 'Look', submitted_at: now() };

before(async () => {
  fs.mkdirSync(proj);
  fs.writeFileSync(path.join(proj, 'brief.md'), '# Brief');
  fs.writeFileSync(path.join(proj, 'secret.txt'), 'no');
  fs.writeFileSync(path.join(tmp, 'outside.png'), 'x');
  fs.writeFileSync(cfgFile, JSON.stringify(baseCfg));
  studio = await createStudio({ configFile: cfgFile, dataDir: path.join(tmp, 'data'), claudeSettings: path.join(tmp, 'claude/settings.json'), onAlert: (a) => alerts.push(a) });
  base = `http://127.0.0.1:${await studio.listen()}`;
  const far = { host: 'my-pc.tail1.ts.net' }, me = { name: 'Tester', password: 'correct horse' };
  assert.deepEqual([(await fetch(`${base}/api/state`)).status, (await post('/api/login', me)).status], [401, 401], 'nothing opens before there is an account');
  assert.equal((await post('/api/account', me, { 'X-Forwarded-For': '100.64.1.2' })).status, 403, 'only the PC can create it');
  assert.equal(await new Promise<number>((r) => { const q = http.request(`${base}/api/account`, { method: 'POST', headers: { ...far, 'content-type': 'application/json' } }, (x) => { x.resume(); r(x.statusCode!); }); q.end(JSON.stringify(me)); }), 403);
  assert.equal((await post('/api/account', { ...me, password: 'short' })).status, 400);
  const made = await post('/api/account', me);
  assert.match(made.headers.get('set-cookie')!, /HttpOnly.*SameSite=Strict/i);
  cookie = made.headers.get('set-cookie')!.split(';')[0]!;
});
after(async () => { await studio.close(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('every example in BOT_PROTOCOL.md matches the schemas', () => {
  const schemas = { heartbeat: Heartbeat, run: Run, finding: Finding, review: Review, approval: Approval, control: Control, test: Test };
  const seen = new Set<string>();
  for (const [, kind, body] of fs.readFileSync(path.join(ROOT, 'BOT_PROTOCOL.md'), 'utf8').matchAll(/```json (\w+)\r?\n([\s\S]*?)```/g)) {
    schemas[kind as keyof typeof schemas].parse(JSON.parse(body!)); seen.add(kind!);
  }
  assert.deepEqual([...seen].sort(), Object.keys(schemas).sort());
  for (const bad of ['../x', 'a/b', 'CON', 'nul.json', '.hidden', '']) assert.ok(!ID_PATTERN.test(bad), bad);
});

test('heartbeats and logs reach the dashboard live', async () => {
  const ws = socket('/ws');
  const got: ServerMessage[] = [];
  ws.on('message', (d) => got.push(JSON.parse(String(d))));
  await until('snapshot', () => got[0]?.type === 'snapshot');
  // PowerShell writes a byte order mark; it must not break anything.
  put('heartbeats/qa.json', '\ufeff' + JSON.stringify({ protocol: 1, bot_id: 'qa', role: 'qa', name: 'QA', status: 'running', task: 'x', updated_at: now(-500) }));
  const p = await until<ProjectState>('project message', () => got.flatMap((m) => (m.type === 'project' && m.project.bots.length ? [m.project] : []))[0]);
  assert.equal(p.bots[0]!.stale, true);
  put('logs/qa.log', 'one\ntwo\npart');
  await until('log', () => got.some((m) => m.type === 'log' && m.lines.length === 2));
  fs.appendFileSync(path.join(studioDir, 'logs/qa.log'), 'ial\n');
  const last = await until('partial line joined', () => got.flatMap((m) => (m.type === 'log' ? m.lines : [])).find((l) => l.n === 3));
  assert.equal(last.text, 'partial');
  const jump = await (await fetch(`${base}/api/projects/game/logs/qa?match=two`)).json() as { focus: number };
  assert.equal(jump.focus, 2);
  ws.close();
});

test('broken files are reported, then cleared when fixed', async () => {
  put('runs/bad.json', '{"protocol": 1');
  await until('issue shown', () => state().issues.some((i) => i.file === 'runs/bad.json'));
  put('runs/bad.json', { protocol: 1, run_id: 'bad', bot_id: 'qa', kind: 'balance', title: 'T', status: 'passed', started_at: now(-3), ended_at: now() });
  await until('issue cleared', () => !state().issues.length && state().runs.some((r) => r.run_id === 'bad'));
});

test('watchdog flags a run over the limit', async () => {
  put('runs/slow.json', { protocol: 1, run_id: 'slow', bot_id: 'qa', kind: 'render_shot', title: 'Slow', status: 'running', started_at: now() });
  await until('run seen', () => state().runs.some((r) => r.run_id === 'slow' && !r.overdue));
  await until('overdue', () => state().runs.some((r) => r.run_id === 'slow' && r.overdue));
  // The log entry comes from a once-a-second check, so it can trail the flag slightly.
  let logged = false;
  for (let i = 0; i < 30 && !logged; i++) {
    const h = await (await fetch(`${base}/api/projects/game/history`)).json() as { events: { type: string }[] };
    logged = h.events.some((e) => e.type === 'watchdog');
    if (!logged) await new Promise((r) => setTimeout(r, 100));
  }
  assert.ok(logged);
});

test('a decision writes the approval file, and an outdated one is refused', async () => {
  put('reviews/look.json', review);
  await until('review', () => state().reviews.length);
  const url = '/api/projects/game/reviews/look/decision';
  assert.equal((await post(url, { decision: 'changes_requested', revision: 1, comment: ' ' })).status, 400);
  assert.equal((await post(url, { decision: 'paused', revision: 1 })).status, 200);
  assert.equal(state().reviews[0]!.pending, true);
  assert.equal(Control.parse(JSON.parse(fs.readFileSync(path.join(studioDir, 'control/art.json'), 'utf8'))).action, 'pause');
  assert.equal((await post(url, { decision: 'approved', revision: 1, comment: 'good' })).status, 200);
  const a = Approval.parse(JSON.parse(fs.readFileSync(path.join(studioDir, 'approvals/look.json'), 'utf8')));
  assert.deepEqual([a.decision, a.revision, a.comment], ['approved', 1, 'good']);
  assert.equal(Control.parse(JSON.parse(fs.readFileSync(path.join(studioDir, 'control/art.json'), 'utf8'))).action, 'resume');
  assert.equal(state().reviews[0]!.pending, false);
  put('reviews/look.json', { ...review, revision: 2 });
  await until('revision 2 pending', () => state().reviews[0]!.revision === 2 && state().reviews[0]!.pending);
  assert.equal((await post(url, { decision: 'approved', revision: 1 })).status, 409);
  const h = await (await fetch(`${base}/api/projects/game/history`)).json() as { decisions: unknown[] };
  assert.equal(h.decisions.length, 2);
});

test('files outside the project and unlisted files are not served', async () => {
  const get = async (p: string) => (await fetch(`${base}/api/projects/game/${p}`)).status;
  assert.equal(await get('artifact?path=brief.md'), 200);
  assert.equal(await get('artifact?path=secret.txt'), 404);
  assert.equal(await get(`media?path=${encodeURIComponent('../outside.png')}`), 404);
  assert.equal(await get(`media?path=${encodeURIComponent(path.join(tmp, 'outside.png'))}`), 404);
  assert.equal(await get('media?path=secret.txt'), 404);
});

test('other websites cannot reach the studio', async () => {
  const url = '/api/projects/game/bots/qa/control';
  assert.equal((await post(url, { action: 'pause' }, { Origin: 'https://evil.example' })).status, 403);
  assert.equal(await rawGet('/api/state', { Host: 'evil.example' }), 403);
  assert.equal(await rawGet('/api/state', { 'Sec-Fetch-Site': 'cross-site' }), 403);
  assert.equal(await rawGet('/api/state', { Host: 'my-pc.tail1234.ts.net' }), 200);
  const ws = socket('/ws', { origin: 'https://evil.example' });
  await assert.rejects(new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); }));
});

test('remote addresses are limited to Tailscale unless LAN is chosen', () => {
  const off = { ALLOW_LAN_BIND: false, remoteAccess: 'tailscale' } as const, ts = { ...off, ALLOW_LAN_BIND: true }, lan = { ...ts, remoteAccess: 'lan' } as const;
  assert.ok(remoteAllowed('::ffff:127.0.0.1', off) && !remoteAllowed('100.100.1.1', off));
  assert.ok(remoteAllowed('::ffff:100.100.1.1', ts) && !remoteAllowed('192.168.1.5', ts));
  assert.ok(remoteAllowed('192.168.1.5', lan) && !remoteAllowed('8.8.8.8', lan));
});

test('config edits apply live and mistakes are reported', async () => {
  const get = async () => (await (await fetch(`${base}/api/state`)).json() as { state: { config_error: string | null; projects: unknown[] } }).state;
  fs.writeFileSync(cfgFile, '{ nope');
  let s = await get();
  for (let n = 0; !s.config_error && n < 100; n++) { await new Promise((r) => setTimeout(r, 50)); s = await get(); }
  assert.ok(s.config_error); assert.equal(s.projects.length, 1);
  fs.writeFileSync(cfgFile, JSON.stringify({ ...baseCfg, pin: '4321', watchdogSeconds: 3 }));
  await until('new time limit', () => studio.config.watchdogSeconds === 3);
  fs.writeFileSync(cfgFile, JSON.stringify(baseCfg));
  await until('old time limit', () => studio.config.watchdogSeconds === 2);
});

test('nothing is reachable without signing in, and a sign-in can be taken back', async () => {
  const out = { cookie: '' }, me = { name: ' tester ', password: 'correct horse' }, as = (c: string) => ({ cookie: c });
  const status = async (p: string, headers: object) => (await fetch(base + p, { headers: headers as Record<string, string> })).status;
  for (const p of ['/api/state', '/api/settings', '/api/projects/game/history', '/api/projects/game/media?path=shots/a.png']) assert.equal(await status(p, out), 401, p);
  for (const at of ['/ws', '/live/game/1']) await new Promise<void>((r, no) => { const ws = socket(at, { headers: out }); ws.on('open', () => no(new Error(`${at} opened`))); ws.on('error', () => r()); });
  const seen = await (await fetch(`${base}/api/session`, { headers: { ...out, 'X-Forwarded-For': '100.64.1.2' } })).json() as SessionInfo;
  assert.deepEqual([seen.locked, seen.account, seen.local, seen.file], [true, true, false, undefined]);
  assert.equal((await post('/api/account', me)).status, 409, 'a second account cannot replace the first');

  const login = async (body: object) => { const r = await post('/api/login', body, out); return { status: r.status, cookie: r.headers.get('set-cookie')?.split(';')[0] ?? '' }; };
  assert.equal((await login({ ...me, name: 'other' })).status, 401);
  const phone = await login(me);
  assert.equal(await status('/api/state', as(phone.cookie)), 200);
  const file = path.join(tmp, 'data/account.json'), text = fs.readFileSync(file, 'utf8');
  assert.ok(!text.includes(me.password) && !text.includes(phone.cookie.split('=')[1]!), 'the file gives neither password nor session away');
  assert.ok(new Account(file).valid(phone.cookie.split('=')[1]!), 'a restart keeps devices signed in');
  const ws = socket('/ws', { headers: as(phone.cookie) }), closed = new Promise((r) => ws.on('close', r));
  await new Promise((r) => ws.once('message', r));
  assert.equal((await post('/api/logout', {}, as(phone.cookie))).status, 200);
  await closed;
  assert.equal(await status('/api/state', as(phone.cookie)), 401);

  const tv = await login(me);
  assert.equal((await post('/api/account/password', { current: 'wrong one', next: 'battery staple' })).status, 409);
  const changed = await post('/api/account/password', { current: me.password, next: 'battery staple' });
  cookie = changed.headers.get('set-cookie')!.split(';')[0]!;
  assert.deepEqual([await status('/api/state', as(tv.cookie)), await status('/api/state', {}), (await login(me)).status], [401, 200, 401], 'a new password signs the others out');
  const misses = await Promise.all(Array.from({ length: 6 }, () => post('/api/login', { ...me, password: 'guess' }, { ...out, 'X-Forwarded-For': '100.64.9.9' })));
  assert.ok(misses.every((r) => r.status === 401));
  const wait = await post('/api/login', { ...me, password: 'battery staple' }, { ...out, 'X-Forwarded-For': '100.64.9.9' });
  assert.match((await wait.json() as { error: string }).error, /Too many tries/);
  assert.equal((await login({ ...me, password: 'battery staple' })).status, 200, 'another device is not held up by it');
  const bad = path.join(tmp, 'bad.json'); fs.writeFileSync(bad, '{');
  assert.ok('error' in await new Account(bad).create('x', 'long enough') && 'error' in await new Account(bad).signIn('x', 'long enough', 'a'), 'a damaged file lets nobody in');
});

test('phone access is switched on this PC only, and shows the sign-in link', async () => {
  const dir = path.join(tmp, 'phone'), link = new PhoneLink(process.execPath, dir, cfgFile);
  const write = (s: object) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'status.json'), JSON.stringify({ at: now(), ...s })); };
  assert.equal(link.state().state, 'off');
  link.set(true);
  try {
    assert.equal(link.state().state, 'starting');
    write({ state: 'sign_in', login: 'https://login.tailscale.com/a/x' });
    assert.deepEqual(link.state(), { state: 'sign_in', login: 'https://login.tailscale.com/a/x' });
    write({ state: 'sign_in', login: 'https://evil.example/' });
    assert.equal(link.state().state, 'starting', 'only Tailscale links are offered');
    write({ state: 'ready', address: 'bot-studio.x.ts.net' });
    assert.deepEqual(link.state(), { state: 'ready', address: 'bot-studio.x.ts.net' });
    write({ state: 'ready', address: 'a', at: new Date(Date.now() - 60_000).toISOString() });
    assert.equal(link.state().state, 'starting', 'an old status is not trusted');
  } finally { link.close(); }
  const far = await fetch(`${base}/api/settings/phone`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Forwarded-For': '100.64.1.2' }, body: '{"on":true}' });
  assert.equal(far.status, 403);
});

test('the bot helper reports work, asks for approval and reads the decision', async () => {
  const bot = (...a: string[]) => spawnSync(process.execPath, [path.join(studioDir, 'studio.mjs'), ...a], { cwd: proj, encoding: 'utf8' });
  const ok = (...a: string[]) => { const r = bot(...a); assert.equal(r.status, 0, r.stderr + r.stdout); return r.stdout; };
  ok('status', 'helper', 'running', 'Checking the gate', '--role', 'qa', '--name', 'Helper');
  await until('first status', () => state().bots.some((b) => b.bot_id === 'helper' && b.status === 'running'));
  ok('log', 'helper', 'INFO started');
  ok('run-start', 'helper', 'h-1', 'balance', 'Gate test');
  ok('finding', 'h-1', 'critical', 'exploit', 'Gate opens without a key', '--detail', 'Jump twice');
  ok('run-end', 'h-1', 'failed', 'Gate is broken');
  ok('review', 'helper', 'gate', 'New gate');
  const r = await until('review', () => state().reviews.find((x) => x.task_id === 'gate'));
  const f = await until('finding', () => state().findings.find((x) => x.run_id === 'h-1'));
  assert.equal(f.title, 'Gate opens without a key');
  assert.equal(state().issues.length, 0);
  await until('alerts', () => alerts.some((a) => a.kind === 'review' && /New gate/.test(a.title)) && alerts.some((a) => a.kind === 'critical'));
  assert.equal(bot('wait', 'gate', '--minutes', '0').status, 2, 'no decision must never look like a yes');
  assert.equal((await post('/api/projects/game/reviews/gate/decision', { decision: 'approved', revision: r.revision, comment: '' })).status, 200);
  assert.equal(JSON.parse(ok('wait', 'gate')).decision, 'approved');
  assert.notEqual(bot('review', 'helper', 'x', 'X', '--video', '../outside.png').status, 0);
  assert.notEqual(bot('status', '../evil', 'running', 'x').status, 0);
  const lane = (await until('lane', () => state().bots.find((b) => b.bot_id === 'helper' && b.lane.length > 1))).lane.map((s) => s.status);
  assert.equal(lane.at(-1), 'waiting_approval');
});

test('a bot reports single tests, and new animations are found by themselves', async () => {
  const ok = (...a: string[]) => { const r = spawnSync(process.execPath, [path.join(studioDir, 'studio.mjs'), ...a], { cwd: proj, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr + r.stdout); };
  const run = () => state().runs.find((r) => r.run_id === 't-1');
  ok('run-start', 'helper', 't-1', 'qa', 'Vault', '--tests', 'gate|door|loot');
  ok('test', 't-1', 'passed', 'gate');
  ok('test', 't-1', 'running', 'door');
  await until('one passed, one running, one to go', () => run()?.tests.marks === 'prw' && run()!.tests.now[0] === 'door');
  ok('test', 't-1', 'failed', 'door', '--detail', 'Still open');
  ok('run-end', 't-1', 'failed', 'Door');
  const t = await until('the failed one', () => run()?.status === 'failed' && run()!.tests);
  assert.deepEqual([t.marks, t.now, t.failed.map((f) => [f.name, f.detail])], ['pxw', [], [['door', 'Still open']]]);
  assert.ok(t.failed[0]!.at);
  put('playblasts/run_cycle.mp4', 'not a real film');
  await until('the animation', () => state().previews.some((f) => f.path.endsWith('run_cycle.mp4')), 20000);
});

test('test results are read from what test programs print', () => {
  const read = (...lines: string[]) => { const r = new Results(); for (const l of lines) r.read(l, null); return r.state(false); };
  const suite = read('PASS gate opens   3 checks  4 s', 'FAIL chest   3 checks  4 s', '       FAIL the second chest is empty', '1 of 2 passed');
  assert.deepEqual([suite.marks, suite.failed.map((f) => [f.name, f.detail])], ['px', [['chest', 'the second chest is empty']]]);
  assert.equal(read('✔ one (12.3ms)', '✖ two (3ms)', 'ℹ pass 1', 'ℹ fail 1', '✖ failing tests:', '✖ two (3ms)').marks, 'px', 'a failure that is listed again counts once');
  assert.equal(read('tests/a.py::test_x PASSED [ 50%]', 'tests/a.py::test_y FAILED [100%]').marks, 'px');
  assert.equal(read('All 5 required tests passed :)').marks, 'ppppp');
  assert.equal(read('Compiling things', 'done').marks, '');
  assert.ok(['npm test', 'sh ./gradlew test', 'python tools/suite.py --all'].every(isTest));
  assert.ok(!['cat tests/a.test.ts', './gradlew build -x test', 'git log'].some(isTest));
  assert.deepEqual(outputs('cd /c/game && L="out.log"; python suite.py > "$L" 2>&1', 'C:/x'), [path.resolve('c:/game/out.log')]);
});

test('tests that a Claude chat runs are followed to the end', () => {
  const tests = new ChatTests('abc'), file = path.join(tmp, 'tasks', 'b1.output'), all = () => tests.state(false).map((r) => [r.status, r.tests.marks]);
  const start = (id: string, command = 'npm test') => tests.start({ id, command, title: 'Suite', cwd: proj, at: now() });
  const back = (id: string, task: string, out: string) => tests.answer(id, `Command running in background with ID: ${task}. Output is being written to: ${out}. You will be notified`, false, now());
  start('front'); tests.answer('front', '✔ a (1ms)\n✖ b (1ms)', false, now());
  assert.deepEqual(all(), [['failed', 'px']], 'a failed test counts even when the command ended well');
  fs.mkdirSync(path.dirname(file)); fs.writeFileSync(file, '1..3\nok 1 - a\nok 2');
  start('back'); back('back', 'b1', file);
  assert.deepEqual(all()[1], ['running', 'pww'], 'a line that is still being written waits');
  fs.appendFileSync(file, ' - b\nok 3 - c\n');
  tests.notice('<task-notification><task-id>b1</task-id><status>completed</status><summary>done (exit code 0)</summary>', now());
  assert.deepEqual(all()[1], ['passed', 'ppp']);
  start('gone'); back('gone', 'b2', path.join(tmp, 'tasks', 'b2.output')); tests.stop('b2', now());
  assert.equal(all()[2]![0], 'cancelled');
  start('quiet', 'python my_test.py'); tests.answer('quiet', 'hello', false, now());
  assert.equal(all().length, 3, 'a script without any result is not a test run');
});

test('settings connect and disconnect a folder without touching it, only from this PC', async () => {
  const dir = path.join(tmp, 'My Mod');
  fs.mkdirSync(path.join(dir, 'shots/day'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'gradle.properties'), '');
  fs.writeFileSync(path.join(dir, 'shots/day/a.png'), 'x');
  const get = async () => (await fetch(`${base}/api/settings`)).json() as Promise<SettingsInfo>;
  assert.equal((await post('/api/settings/projects', { path: dir })).status, 200);
  assert.equal((await post('/api/settings/projects', { path: dir })).status, 409);
  assert.equal((await post('/api/settings/projects', { path: path.join(tmp, 'nope') })).status, 400);
  const p = (await get()).projects.find((x) => x.name === 'My Mod')!;
  assert.deepEqual([p.id, p.kind], ['my-mod', 'minecraft']);
  await until('pictures', () => studio.projects.get('my-mod')?.state().screenshots.some((s) => s.path === 'shots/day/a.png'));
  assert.equal(await (await fetch(`${base}/api/projects/my-mod/git`)).json(), null);
  const viaName = await new Promise<number>((res) => { const r = http.request(`${base}/api/settings`, { method: 'POST', headers: { cookie, host: 'my-pc.tail1.ts.net', 'content-type': 'application/json' } }, (x) => { x.resume(); res(x.statusCode!); }); r.end('{"autoRecord":false}'); });
  assert.equal(viaName, 403);
  assert.equal((await post('/api/settings', { autoRecord: false })).status, 200);
  assert.equal((await get()).autoRecord, false);
  assert.equal((await post('/api/settings/projects/my-mod/remove', {})).status, 200);
  assert.ok(!studio.projects.has('my-mod'));
  assert.ok(fs.existsSync(path.join(dir, 'gradle.properties')));
  await post('/api/settings', { autoRecord: true });
});

test('Claude Code sessions report by themselves', async () => {
  const home = path.join(tmp, 'hook'), parent = tmp, config = cfgFile;
  fs.mkdirSync(home);
  fs.copyFileSync(path.join(ROOT, 'bot/claude-hook.mjs'), path.join(home, 'claude-hook.mjs'));
  const send = (sid: string, hook_event_name: string, more: object = {}) => {
    const r = spawnSync(process.execPath, [path.join(home, 'claude-hook.mjs'), config], { input: JSON.stringify({ session_id: `${sid}-0000-4000-8000-000000000000`, cwd: parent, hook_event_name, ...more }), encoding: 'utf8' });
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, '', '']);
  };
  const hb = (id: string) => { try { return Heartbeat.parse(JSON.parse(fs.readFileSync(path.join(studioDir, 'heartbeats', `${id}.json`), 'utf8'))); } catch { return null; } };
  const edit = { tool_name: 'Edit', tool_input: { file_path: path.join(proj, 'brief.md') } };
  const id = 'claude-aaaaaaaa';

  send('aaaaaaaa', 'UserPromptSubmit', { prompt: 'secret words' });
  send('aaaaaaaa', 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: path.join(proj, 'brief.md') } });
  send('aaaaaaaa', 'PreToolUse', { tool_name: 'mcp__x__update_plan', tool_input: { items: [{ content: 'Fix the gate', status: 'in_progress' }, { content: 'Test the gate', status: 'pending' }] } });
  assert.equal(hb(id), null, 'one look is not work');
  send('aaaaaaaa', 'PreToolUse', edit);
  assert.deepEqual([hb(id)?.status, hb(id)?.task], ['running', 'Fix the gate']);
  send('aaaaaaaa', 'PreToolUse', { tool_name: 'mcp__x__update_plan', tool_input: { advance: true } });
  assert.equal(hb(id)?.task, 'Test the gate');
  const marks = () => (JSON.parse(fs.readFileSync(path.join(home, 'claude-sessions/aaaaaaaa.json'), 'utf8')) as { items: { status: string }[] }).items.map((i) => i.status);
  send('aaaaaaaa', 'PreToolUse', { tool_name: 'mcp__x__wrap_up', tool_input: { recap: 'Which one?', blocked: true } });
  assert.deepEqual(marks(), ['completed', 'in_progress'], 'a step that waits for an answer stays open');
  send('aaaaaaaa', 'Stop');
  send('aaaaaaaa', 'UserPromptSubmit');
  assert.deepEqual(marks(), ['completed', 'in_progress'], 'an unfinished list survives the next message');
  send('aaaaaaaa', 'PreToolUse', edit);
  assert.equal(hb(id)?.task, 'Test the gate');
  const bash = { tool_name: 'Bash', tool_input: { command: 'curl -H "token: hunter2"', description: 'Check the server' } };
  send('aaaaaaaa', 'PermissionRequest', bash);
  assert.deepEqual([hb(id)?.status, hb(id)?.task], ['waiting_approval', 'Check the server']);
  send('aaaaaaaa', 'PostToolUse', edit);
  assert.equal(hb(id)?.status, 'waiting_approval', 'another tool does not answer the question');
  send('aaaaaaaa', 'PostToolUse', bash);
  assert.equal(hb(id)?.status, 'running');
  await until('session on the dashboard', () => state().bots.some((b) => b.bot_id === id));
  send('aaaaaaaa', 'PreToolUse', { tool_name: 'mcp__x__wrap_up', tool_input: { recap: 'Done' } });
  assert.deepEqual(marks(), ['completed', 'completed'], 'the last step is ticked when the work is wrapped up');
  const spent = (JSON.parse(fs.readFileSync(path.join(home, 'claude-sessions/aaaaaaaa.json'), 'utf8')) as { items: { ms: number }[] }).items.map((i) => i.ms);
  assert.ok(spent.length === 2 && spent.every((n) => n > 0 && n < 60_000), `each step is timed: ${spent}`);
  send('aaaaaaaa', 'Stop');
  assert.equal(hb(id)?.status, 'idle');
  send('aaaaaaaa', 'UserPromptSubmit');
  assert.deepEqual(marks(), [], 'a finished list makes room for the next one');
  send('aaaaaaaa', 'StopFailure', { error: 'rate_limit' });
  assert.equal(hb(id)?.status, 'rate_limited');
  assert.ok(!/hunter2|secret words/.test(fs.readFileSync(path.join(studioDir, 'logs', `${id}.log`), 'utf8') + JSON.stringify(hb(id))));

  // Reading three times counts, also through commands written the Git Bash way or relative to the folder above.
  const unix = proj.replace(/^([A-Z]):/i, (_m, d: string) => `/${d.toLowerCase()}`).replaceAll('\\', '/');
  for (const command of [`ls "${unix}"`, 'cat game/brief.md', `type ${proj}\\brief.md`]) { assert.equal(hb('claude-bbbbbbbb'), null); send('bbbbbbbb', 'PreToolUse', { tool_name: 'Bash', tool_input: { command, description: 'Look around' } }); }
  assert.equal(hb('claude-bbbbbbbb')?.task, 'Look around');
  // A bot that reports for itself takes over, and is closed when the session forgets to.
  spawnSync(process.execPath, [path.join(studioDir, 'studio.mjs'), 'status', 'builder', 'running', 'Own words']);
  send('bbbbbbbb', 'PreToolUse', { tool_name: 'Bash', tool_input: { command: 'node game/.studio/studio.mjs status builder running "Own words"' } });
  assert.equal(hb('claude-bbbbbbbb'), null);
  send('bbbbbbbb', 'SessionEnd');
  assert.deepEqual([hb('builder')?.status, hb('builder')?.task], ['idle', 'Own words']);

  // Several tools start at once: none of them may lose what another wrote.
  await Promise.all(['Read', 'Read', 'Read', 'Read'].map((tool_name) => new Promise<void>((done) => { const p = spawn(process.execPath, [path.join(home, 'claude-hook.mjs'), config], { stdio: ['pipe', 'ignore', 'ignore'] }); p.on('close', () => done()); p.stdin.end(JSON.stringify({ session_id: 'cccccccc-1', cwd: parent, hook_event_name: 'PreToolUse', tool_name, tool_input: { file_path: path.join(proj, 'brief.md') } })); })));
  assert.equal((JSON.parse(fs.readFileSync(path.join(home, 'claude-sessions/cccccccc.json'), 'utf8')) as { score: { game: number } }).score.game, 3.71);
  send('dddddddd', 'PreToolUse', { tool_name: 'Edit', tool_input: { file_path: path.join(tmp, 'gamer/x.txt') } });
  assert.equal(hb('claude-dddddddd'), null, 'a folder with a similar name is not the project');

  // A chat opened in one project but working on another belongs to the other one. Its git worktrees count too.
  const other = path.join(tmp, 'other'), copy = path.join(tmp, 'game-copy'), two = path.join(tmp, 'two.json');
  fs.mkdirSync(path.join(other, '.studio/heartbeats'), { recursive: true }); fs.mkdirSync(path.join(other, '.studio/logs'));
  fs.mkdirSync(path.join(proj, '.git/worktrees/copy'), { recursive: true });
  fs.writeFileSync(path.join(proj, '.git/worktrees/copy/gitdir'), `${copy}/.git\n`);
  assert.deepEqual(worktrees(proj), [copy]);
  fs.writeFileSync(two, JSON.stringify({ projects: [...baseCfg.projects, { id: 'other', name: 'Other', path: './other' }] }));
  const transcript = path.join(tmp, 'projects/x/chat.jsonl');
  fs.mkdirSync(path.dirname(transcript), { recursive: true });
  const say = (text: string, more = {}) => JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text }] }, ...more }) + '\n';
  fs.writeFileSync(transcript, `${JSON.stringify({ type: 'custom-title', customTitle: 'Rift chat' })}\n${say('The **gate** works now.')}${say('from a helper', { isSidechain: true })}`);
  const send2 = (sid: string, file: string, tool_name = 'Edit') => spawnSync(process.execPath, [path.join(home, 'claude-hook.mjs'), two], { input: JSON.stringify({ session_id: `${sid}-1`, transcript_path: transcript, cwd: other, hook_event_name: 'PreToolUse', tool_name, tool_input: file ? { file_path: file } : {} }) });
  const chats = new Chats(path.join(home, 'claude-sessions')), chat = (sid: string) => { chats.update(); return chats.list.find((c) => c.id === sid); };
  send2('eeeeeeee', '');
  assert.equal(chat('eeeeeeee')?.project, 'other');
  send2('eeeeeeee', path.join(copy, 'a.txt'));
  assert.deepEqual([chat('eeeeeeee')?.project, chat('eeeeeeee')?.title, chat('eeeeeeee')?.said, chat('eeeeeeee')?.task], ['game', 'Rift chat', 'The gate works now.', 'Editing a.txt']);
  fs.appendFileSync(transcript, say('Next: the boss.'));
  assert.equal(chat('eeeeeeee')?.said, 'Next: the boss.');
  for (let i = 0; i < 3; i++) send('ffffffff', 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: path.join(proj, 'brief.md') } });
  assert.equal(chat('ffffffff')?.project, 'game');
  for (let i = 0; i < 45; i++) send('ffffffff', 'PreToolUse', { tool_name: 'Read', tool_input: { file_path: path.join(tmp, 'elsewhere.txt') } });
  assert.equal(chat('ffffffff')?.project, null, 'a project fades from a chat that moved on');
  assert.deepEqual([chat('dddddddd')?.project, chat('dddddddd')?.status], [null, 'running'], 'chats outside every project are listed too');

  put(`heartbeats/${id}.json`, { ...hb(id), status: 'idle', updated_at: now(-7 * 3600) });
  await until('old session loaded', () => state().bots.some((b) => b.bot_id === id && b.status === 'idle'));
  (studio.projects.get('game') as unknown as { dropOldSessions(): void }).dropOldSessions();
  await until('old session gone', () => !state().bots.some((b) => b.bot_id === id));
  assert.ok(hb('builder'), 'other bots stay');
});

test('time left follows the steps to do and the time worked, and stands still while Claude waits', () => {
  const min = 60_000, step = (status: string, ms?: number) => ({ text: status, status, ms });
  const chat = (steps: ReturnType<typeof step>[], since: number | null = 0) => ({ steps, since });
  const c = chat([step('completed', 2 * min), step('in_progress', 0), step('pending'), step('pending')]);
  // 1.3 x 2.4^1.15 x (2 + 1.8)^0.55 minutes
  const first = timeLeft(c, 0)!;
  assert.deepEqual([first.rough, (first.ms / min).toFixed(2)], [false, '7.41']);
  assert.equal(Math.round(first.ms - timeLeft(c, min)!.ms), min, 'it counts down with the clock');
  assert.equal(timeLeft({ ...c, since: null }, 9 * min)!.ms, first.ms, 'it stands still while Claude waits');
  const over = timeLeft(c, 20 * min)!;
  assert.ok(over.rough && over.ms > min, 'a step that runs over never leaves zero');
  assert.ok(timeLeft(chat([step('completed', 20 * min), step('in_progress'), step('pending'), step('pending')]), 0)!.ms > first.ms, 'slow work so far means a longer rest');
  assert.equal(timeLeft(chat([step('completed', min)]), 0), null);
});

test('an open page learns which dashboard the PC hands out', async () => {
  const ws = socket('/ws');
  const first = await new Promise<ServerMessage>((r) => ws.once('message', (d) => r(JSON.parse(String(d)) as ServerMessage)));
  ws.close();
  assert.ok(first.type === 'snapshot' && typeof first.page === 'string');
});

test('the Claude Code switch adds and removes only its own hooks', async () => {
  const file = path.join(tmp, 'claude/settings.json');
  const mine = { model: 'opus', hooks: { Stop: [{ hooks: [{ type: 'command', command: 'node', args: ['C:/other/forward.js'], timeout: 5 }] }], SessionStart: [{ matcher: 'x', hooks: [{ type: 'command', command: 'a.bat' }] }] }, autoUpdatesChannel: 'latest' };
  const text = JSON.stringify(mine, null, 2) + '\n', on = (v: boolean) => post('/api/settings/claude', { on: v });
  const shown = async () => ((await (await fetch(`${base}/api/settings`)).json()) as SettingsInfo).claude.on;
  assert.equal((await on(true)).status, 409, 'Claude Code is not set up');
  fs.mkdirSync(path.dirname(file));
  fs.writeFileSync(file, '{ broken');
  assert.equal((await on(true)).status, 409);
  assert.equal(fs.readFileSync(file, 'utf8'), '{ broken');
  fs.writeFileSync(file, text);
  assert.equal(await shown(), false);
  for (let i = 0; i < 2; i++) assert.equal((await on(true)).status, 200);
  assert.equal(await shown(), true);
  const got = JSON.parse(fs.readFileSync(file, 'utf8')) as { hooks: Record<string, { hooks: { args?: string[] }[] }[]> };
  assert.deepEqual([got.hooks.Stop!.length, got.hooks.PreToolUse!.length, got.hooks.Stop![0]], [2, 1, mine.hooks.Stop[0]]);
  assert.ok(fs.existsSync(got.hooks.PreToolUse![0]!.hooks[0]!.args![0]!));
  assert.equal((await on(false)).status, 200);
  assert.equal(fs.readFileSync(file, 'utf8'), text, 'exactly as before');
});

test('git shows commits and changes', async () => {
  const git = (...a: string[]) => assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', proj, ...a]).status, 0, a.join(' '));
  git('init', '-q'); git('add', 'brief.md'); git('commit', '-qm', 'First');
  fs.writeFileSync(path.join(proj, 'brief.md'), '# Changed');
  const info = await (await fetch(`${base}/api/projects/game/git`)).json() as GitInfo;
  assert.equal(info.commits[0]!.subject, 'First');
  assert.match(info.diff, /\+# Changed/);
  assert.ok(!info.changed.some((c) => c.includes('.studio')), '.studio stays out of git');
});

test('a game window is matched to its project, and never guessed between two', () => {
  const ps = [{ id: 'rift', kind: 'minecraft', path: 'C:\\My Code\\Rift' }, { id: 'rift2', kind: 'minecraft', path: 'C:\\My Code\\Rift-2' }, { id: 'rb', kind: 'roblox', path: 'C:\\Rb' }];
  const at = (process: string, command: string, title = 'x') => ownerOf({ process, command, title }, ps)?.id ?? null;
  assert.equal(at('java', '"java.exe" -Dcfg=C:\\My@@0020Code\\Rift\\.gradle\\x.cfg Main'), 'rift');
  assert.equal(at('java', 'java -cp "c:/my code/rift-2/build/classes"'), 'rift2');
  assert.equal(at('java', 'java -jar C:\\Other\\launcher.jar'), null);
  assert.equal(at('RobloxStudioBeta', 'RobloxStudioBeta.exe', 'Place1 - Roblox Studio'), 'rb');
  assert.equal(at('RobloxStudioBeta', 'RobloxStudioBeta.exe "D:\\Other\\a.rbxl"'), null);
  assert.equal(at('RobloxPlayerBeta', 'RobloxPlayerBeta.exe'), null, 'playing a game is not working on one');
  assert.equal(at('WindowsTerminal', 'wt.exe -d "C:\\Rb\\"'), null);
  // A git worktree is another copy of the same project, and the run folder tells its windows apart.
  const copy = ownerOf({ process: 'java', title: 'x', command: 'java -cp "C:\\libs\\a.jar" Main --gameDir "C:\\My Code\\rift-copy\\run-boss" --x' }, [{ ...ps[0]!, folders: ['C:/My Code/rift-copy'] }, ps[1]!]);
  assert.deepEqual(copy, { id: 'rift', place: 'rift-copy, run-boss' });
});

test('changed project files count as activity, build output does not', async () => {
  fs.mkdirSync(path.join(proj, 'build'), { recursive: true });
  fs.writeFileSync(path.join(proj, 'build/out.txt'), 'x');
  fs.writeFileSync(path.join(proj, 'Boss.java'), 'x');
  await until('activity', () => state().activity.some((a) => a.path === 'Boss.java'));
  assert.ok(!state().activity.some((a) => /^(build|\.studio)/.test(a.path)));
});

test('only a higher version counts as an update', () => {
  assert.deepEqual([newer('2.0.1', '2.0.0'), newer('2.0.10', '2.0.9'), newer('3.0.0', '2.9.9'), newer('2.0.0', '2.0.0'), newer('1.9.9', '2.0.0')], [true, true, true, false, false]);
});

test('JPEG frames are rebuilt from any chunk boundary', () => {
  const jpg = (n: number) => Buffer.from([0xff, 0xd8, 0xff, n, n, 0xff, 0xd9]);
  const all = Buffer.concat([jpg(1), jpg(2), jpg(3)]);
  for (let size = 1; size <= all.length; size++) {
    const s = new JpegSplitter(), out: Buffer[] = [];
    for (let i = 0; i < all.length; i += size) out.push(...s.push(all.subarray(i, i + size)));
    assert.deepEqual(out, [jpg(1), jpg(2), jpg(3)]);
  }
});

const hasPlayer = process.platform === 'win32' && spawnSync('ffplay', ['-version']).status === 0;
test('every window is streamed, and a test run records a clip by itself', { skip: !hasPlayer && 'needs Windows with ffplay' }, async () => {
  // A window counts only when its program was started from the project, so this one pretends to be Blender with a file from there.
  const title = `StudioTest${process.pid} ${path.join(proj, 'scene')}`, exe = path.join(tmp, 'blender-test.exe');
  const real = fs.realpathSync(spawnSync('where', ['ffplay'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0]!);
  try { fs.linkSync(real, exe); } catch { fs.copyFileSync(real, exe); }
  const play = (name: string) => spawn(exe, ['-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=30', '-window_title', name, '-t', '60', '-autoexit'], { stdio: 'ignore' });
  const player = play(title), second = play(`${title}2`);
  try {
    const windows = await until('both windows are found', () => state().windows.length === 2 && state().windows, 15000);
    assert.equal((await post('/api/projects/game/capture', { window: '1', method: 'gdigrab' })).status, 404, 'other windows cannot be chosen');
    await Promise.all(windows.map(async (w) => {
      const live = socket(`/live/game/${w.id}`);
      let frames = 0;
      live.on('message', (d: Buffer) => { if (d[0] === 0xff && d[1] === 0xd8) frames++; });
      await until(`10 frames of ${w.title}`, () => frames >= 10);
      live.close();
    }));
    const run = { protocol: 1, run_id: 'auto', bot_id: 'qa', kind: 'qa', title: 'Auto', status: 'running', started_at: now() };
    put('runs/auto.json', run);
    await until('recording', () => state().windows.filter((w) => w.recording?.auto).length === 1);
    await new Promise((r) => setTimeout(r, 3000));
    put('runs/auto.json', { ...run, status: 'passed', ended_at: now() });
    const clip = await until('clip saved', () => state().clips.find((c) => c.run_id === 'auto' && c.has_times), 15000);
    const secs = (Date.parse(clip.ended_at) - Date.parse(clip.started_at)) / 1000;
    assert.ok(secs > 1.5 && secs < 6, `clip is ${secs}s`);
    const part = await fetch(`${base}/api/projects/game/media?path=${encodeURIComponent(clip.path)}`, { headers: { Range: 'bytes=0-99' } });
    assert.equal(part.status, 206);
    player.kill();
    await until('one window left', () => state().windows.length === 1, 12000);
    second.kill();
    await until('closed windows let go', () => state().windows.length === 0, 12000);
  } finally { player.kill(); second.kill(); }
});
