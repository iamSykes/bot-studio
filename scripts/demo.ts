// npm run demo: fills demo-workspaces/ with sample bots and keeps them moving until you press Ctrl+C.
// It only ever writes inside demo-workspaces/, never in your real projects.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import type { Approval, Clip, Control, Finding, Heartbeat, Review, Run } from '../shared/src/protocol.ts';
import { loadConfig, ROOT } from '../server/src/config.ts';
import { readText, writeJsonAtomic } from '../server/src/files.ts';

const ASSETS = path.join(import.meta.dirname, 'demo-assets');
const HOME = path.join(ROOT, 'demo-workspaces');
const iso = (offsetSeconds = 0) => new Date(Date.now() + offsetSeconds * 1000).toISOString();

class Workspace {
  root: string;
  studio: string;
  private lines = new Map<string, number>();
  constructor(name: string) { this.root = path.join(HOME, name); this.studio = path.join(this.root, '.studio'); }
  /** Clears earlier demo output. Recordings you made stay. */
  reset() {
    for (const d of ['heartbeats', 'logs', 'runs', 'findings', 'reviews', 'approvals', 'control', 'diffs', 'screenshots', 'playblasts']) {
      const dir = path.join(this.studio, d);
      fs.mkdirSync(dir, { recursive: true });
      for (const f of fs.readdirSync(dir)) fs.rmSync(path.join(dir, f), { recursive: true, force: true });
    }
    fs.mkdirSync(path.join(this.studio, 'recordings'), { recursive: true });
  }
  text(rel: string, body: string) { const f = path.join(this.root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); }
  copy(asset: string, rel: string) { const f = path.join(this.root, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.copyFileSync(path.join(ASSETS, asset), f); }
  heartbeat(h: Heartbeat) { writeJsonAtomic(path.join(this.studio, 'heartbeats', `${h.bot_id}.json`), h); }
  log(bot: string, ...msgs: string[]) {
    fs.appendFileSync(path.join(this.studio, 'logs', `${bot}.log`), msgs.map((m) => `${m}\n`).join(''));
    this.lines.set(bot, (this.lines.get(bot) ?? 0) + msgs.length);
    return this.lines.get(bot)!;
  }
  run(r: Run) { writeJsonAtomic(path.join(this.studio, 'runs', `${r.run_id}.json`), r); }
  finding(runId: string, f: Finding) { fs.appendFileSync(path.join(this.studio, 'findings', `${runId}.jsonl`), JSON.stringify(f) + '\n'); }
  review(r: Review) { writeJsonAtomic(path.join(this.studio, 'reviews', `${r.task_id}.json`), r); }
  clip(name: string, c: Omit<Clip, 'protocol' | 'file'>) { this.copy('clip.mp4', `.studio/recordings/${name}.mp4`); writeJsonAtomic(path.join(this.studio, 'recordings', `${name}.json`), { protocol: 1, file: `${name}.mp4`, ...c }); }
  read<T>(rel: string): T | null { try { return JSON.parse(readText(path.join(this.studio, rel))) as T; } catch { return null; } }
}

class DemoBot {
  hb: Heartbeat;
  private ws: Workspace;
  private seen: string | null = null;
  private lastBeat = 0;
  private chatter: string[];
  private n = 0;
  paused = false;
  constructor(ws: Workspace, hb: Omit<Heartbeat, 'protocol' | 'updated_at'>, chatter: string[]) { this.ws = ws; this.hb = { protocol: 1, ...hb, updated_at: iso() }; this.chatter = chatter; this.beat(); }
  beat(change: Partial<Heartbeat> = {}) { this.hb = { ...this.hb, ...change, updated_at: iso() }; this.lastBeat = Date.now(); this.ws.heartbeat(this.hb); }
  log(...m: string[]) { return this.ws.log(this.hb.bot_id, ...m.map((x) => `${new Date().toTimeString().slice(0, 8)} ${x}`)); }
  tick() {
    const c = this.ws.read<Control>(`control/${this.hb.bot_id}.json`);
    if (c && c.issued_at !== this.seen) {
      this.seen = c.issued_at;
      this.paused = c.action === 'pause';
      this.log(this.paused ? 'INFO  pause requested, stopping after this step' : 'INFO  resume received, carrying on');
      if (this.hb.status !== 'waiting_approval') this.beat({ status: this.paused ? 'idle' : 'running' });
    }
    if (!this.paused && this.hb.status === 'running' && this.chatter.length && Math.random() < 0.45) this.log(this.chatter[this.n++ % this.chatter.length]!);
    if (Date.now() - this.lastBeat > 5000) this.beat();
  }
}

const roblox = new Workspace('roblox-dungeon'), fabric = new Workspace('fabric-modpack'), blender = new Workspace('vertical-animation');
for (const w of [roblox, fabric, blender]) w.reset();

// ---------- Roblox: every role, a finished exploit run with a clip, two reviews ----------
roblox.text('brief.md', `# Dungeon Crawler: Torchlit Halls\n\nSecond world for the crawler. **Goal:** a tense, readable corridor run of about 90 seconds.\n\n## Must have\n\n- Warm torch light with dark gaps between pillars\n- One boss room with a locked gate\n- Coins only paid by the server\n\n## Limits\n\n- Under 60k triangles in view\n- Playable on a phone at 30 fps\n`);
roblox.text('script.json', JSON.stringify({ level: 'torchlit_halls', rooms: [{ id: 'entry', enemies: 0, length_studs: 60 }, { id: 'hall_a', enemies: 4, length_studs: 140 }, { id: 'boss', enemies: 1, gate: 'locked' }], target_seconds: 90 }, null, 2) + '\n');
roblox.text('asset_registry.json', JSON.stringify({ updated_by: 'asset-builder', assets: [{ id: 'pillar_stone_a', triangles: 412, status: 'approved' }, { id: 'torch_wall', triangles: 188, status: 'approved' }, { id: 'boss_gate', triangles: 1290, status: 'in_review' }] }, null, 2) + '\n');
roblox.text('.studio/diffs/latest.diff', `diff --git a/src/server/CoinService.luau b/src/server/CoinService.luau\n--- a/src/server/CoinService.luau\n+++ b/src/server/CoinService.luau\n@@ -18,6 +18,11 @@ function CoinService.collect(player, coin)\n-\tprofile.coins += coin:GetAttribute("Value")\n+\tif not isNear(player, coin, 12) then\n+\t\treturn false, "too far"\n+\tend\n+\tprofile.coins += CoinValues[coin.Name] or 0\n \tcoin:Destroy()\n \treturn true\n end\n`);
roblox.text('.studio/diffs/latest.md', `# Latest change\n\n- Coin pickup now checks distance on the server\n- Coin value comes from a server table, not an attribute\n`);
roblox.copy('before.png', '.studio/screenshots/halls_lighting_before.png');
roblox.copy('after.png', '.studio/screenshots/halls_lighting_after.png');
roblox.copy('playblast.mp4', '.studio/playblasts/hero_jump_v1.mp4');

const T0 = -600; // the finished exploit run started ten minutes ago
const EX = 'exploit-coin-remote';
const stamp = (s: number) => new Date(Date.now() + (T0 + s) * 1000).toTimeString().slice(0, 8);
const found = (id: string, at: number, severity: Finding['severity'], type: Finding['type'], title: string, detail: string, line: string) =>
  roblox.finding(EX, { id, ts: iso(T0 + at), severity, type, title, detail, bot_id: 'exploit-tester', log_line: roblox.log('exploit-tester', `${stamp(at)} ${line}`) });
roblox.log('exploit-tester', `${stamp(0)} INFO  run ${EX} started`, `${stamp(2)} INFO  joined test server as Player1`, `${stamp(5)} INFO  firing CollectCoin with normal arguments`);
found('f1', 8, 'info', 'test_result', 'Normal coin pickup works', 'Ten pickups, ten payouts.', 'PASS  10/10 normal pickups paid once');
found('f2', 14, 'warning', 'clipping', 'Player slides into a pillar when strafing', 'Push right against pillar 5 while running. The character sinks about half a stud into the stone.', 'WARN  overlap 0.48 studs with Pillar_05');
roblox.log('exploit-tester', `${stamp(17)} INFO  trying positions outside the map`);
found('f3', 21.5, 'critical', 'exploit', 'Player can walk through the left wall', 'Steps:\n1. Stand beside the wall after pillar 6\n2. Sprint and jump at 45 degrees\n3. The character passes through and can reach the boss room without the key', 'CRITICAL  left play area at (-3.5, 0, 34.4)');
found('f4', 27, 'critical', 'exploit', 'CollectCoin pays out from any distance', 'The remote accepted a coin 900 studs away. Check the distance on the server.', 'CRITICAL  CollectCoin accepted at 912 studs, balance +500');
roblox.log('exploit-tester', `${stamp(30)} INFO  run ${EX} finished, 2 critical, 1 warning`);
roblox.run({ protocol: 1, run_id: EX, bot_id: 'exploit-tester', kind: 'exploit', title: 'Coin remote and map escape', status: 'failed', started_at: iso(T0), ended_at: iso(T0 + 30), summary: 'Two ways to cheat found: walking through a wall, and collecting coins from any distance.' });
roblox.clip('demo_exploit-coin-remote', { run_id: EX, title: 'Coin remote and map escape', started_at: iso(T0), ended_at: iso(T0 + 30) });
roblox.run({ protocol: 1, run_id: 'balance-soak', bot_id: 'balance', kind: 'balance', title: 'Boss damage soak', status: 'running', started_at: iso(-280) });

const lighting: Review = { protocol: 1, task_id: 'halls-lighting', revision: 1, bot_id: 'art-reviewer', kind: 'before_after', pass: 'lighting', title: 'Torch lighting for the halls', notes: 'Replaced flat ambient light with warm torches and light fog. Pillars now read from the doorway.', submitted_at: iso(-95), pairs: [{ label: 'Hall A', before: '.studio/screenshots/halls_lighting_before.png', after: '.studio/screenshots/halls_lighting_after.png' }] };
const jump: Review = { protocol: 1, task_id: 'hero-jump', revision: 1, bot_id: 'animator', kind: 'playblast', title: 'Hero jump playblast', notes: 'Checkpoint before lighting and effects.', submitted_at: iso(-240), video: '.studio/playblasts/hero_jump_v1.mp4', fps: 24, shot: 'sh010' };
roblox.review(lighting);
roblox.review(jump);

const bot = (w: Workspace, id: string, role: Heartbeat['role'], name: string, status: Heartbeat['status'], task: string, ago: number, chatter: string[], extra: Partial<Heartbeat> = {}) =>
  new DemoBot(w, { bot_id: id, role, name, status, task, task_started_at: iso(-ago), ...extra }, chatter);
const H = 3600;
const qa = bot(roblox, 'qa-tester', 'qa', 'QA', 'running', 'Getting ready for the next hall run', 40, ['INFO  sync check: 214 scripts match', 'INFO  spawn point ok', 'INFO  frame time 7.9 ms', 'INFO  memory 612 MB']);
const exploit = bot(roblox, 'exploit-tester', 'exploit', 'Naughty', 'running', 'Trying the shop remotes with bad arguments', 210, ['INFO  PurchaseItem(nil) rejected', 'INFO  PurchaseItem("sword", -1) rejected', 'INFO  PurchaseItem("sword", 0/0) rejected', 'WARN  PurchaseItem took 340 ms to answer']);
const art = bot(roblox, 'art-reviewer', 'art_review', 'Art director', 'waiting_approval', 'Torch lighting for the halls', 95, ['INFO  comparing screenshot pairs', 'INFO  contrast check passed'], { waiting_task_id: 'halls-lighting' });
const anim = bot(roblox, 'animator', 'animation', 'Animator', 'waiting_approval', 'Hero jump playblast', 240, ['INFO  setting key poses', 'INFO  cleaning foot slide'], { waiting_task_id: 'hero-jump' });
const all: DemoBot[] = [qa, exploit, art, anim,
  bot(roblox, 'ideas', 'ideas', 'Ideas', 'running', 'Three hook ideas for the boss room', 75, ['INFO  idea 1: the gate opens only while torches are lit', 'INFO  idea 2: the boss steals your light', 'INFO  scoring ideas against the brief']),
  bot(roblox, 'balance', 'balance', 'Balance', 'running', 'Boss damage soak', 280, ['INFO  500 fights: win rate 61%', 'INFO  median fight 48 s', 'INFO  raising boss health to 1450']),
  bot(roblox, 'asset-builder', 'asset_builder', 'Asset builder', 'error', 'Exporting the boss gate', 130, []),
  bot(roblox, 'research', 'research', 'Research', 'rate_limited', 'Reading about readable dark levels', 900, [], { rate_limit: { window_started_at: iso(-4.2 * H), resets_at: iso(0.8 * H) } }),
  // ---------- Minecraft ----------
  bot(fabric, 'mod-qa', 'qa', 'Mod QA', 'running', 'Loading the pack with 84 mods', 150, ['[Render thread/INFO] Loaded 84 mods', '[Server thread/INFO] Preparing spawn area: 84%', '[Worker-Main-3/WARN] Missing texture: lantern_cold.png']),
  bot(fabric, 'mod-research', 'research', 'Mod scout', 'rate_limited', 'Checking which mods support 1.21', 400, [], { rate_limit: { window_started_at: iso(-3 * H), resets_at: iso(2 * H), resume_at: iso(2.1 * H) } }),
  bot(fabric, 'loot-balance', 'balance', 'Loot balance', 'idle', '', 0, []),
  // ---------- Blender ----------
  bot(blender, 'render', 'animation', 'Render', 'running', 'Rendering shot 030', 340, ['Fra:118 Mem:3120M | Rendering 214/256 samples', 'Fra:118 Mem:3120M | Denoising', 'WARN  frame 118 took 41 s']),
  bot(blender, 'story', 'ideas', 'Story', 'waiting_approval', 'Hero jump playblast', 60, [], { waiting_task_id: 'sh010-jump' }),
];
for (const b of all) b.log(`INFO  ${b.hb.name} ready`, `INFO  task: ${b.hb.task || 'none'}`);
all.find((b) => b.hb.bot_id === 'asset-builder')!.log('INFO  exporting boss_gate.fbx', 'ERROR  export failed: mesh "gate_chain" has 0 faces', 'ERROR  stopped after 3 tries');

fabric.text('brief.md', '# Fabric 1.21 pack\n\nCosy survival with a small set of dungeons. Keep load time under 60 seconds.\n');
fabric.run({ protocol: 1, run_id: 'boot-test', bot_id: 'mod-qa', kind: 'qa', title: 'Cold start with all mods', status: 'failed', started_at: iso(-420), ended_at: iso(-360), summary: 'Crashed while loading shaders.' });
fabric.log('mod-qa', '[main/ERROR] Crash report saved: java.lang.NullPointerException at ShaderLoader.compile');
fabric.finding('boot-test', { id: 'c1', ts: iso(-361), severity: 'critical', type: 'crash', title: 'Game crashes while loading shaders', detail: 'NullPointerException in ShaderLoader.compile. Starts normally without the shader mod.', bot_id: 'mod-qa', log_match: 'NullPointerException' });
blender.text('brief.md', '# Vertical short: The Jump\n\n9:16, 20 seconds. Bright, bouncy and easy to follow without sound.\n');
blender.text('script.json', JSON.stringify({ format: '1080x1920', fps: 24, shots: [{ id: 'sh010', action: 'Hero jumps', frames: 96 }, { id: 'sh030', action: 'Landing in dust', frames: 72 }] }, null, 2) + '\n');
blender.copy('playblast.mp4', '.studio/playblasts/sh010_v1.mp4');
blender.review({ ...jump, task_id: 'sh010-jump', bot_id: 'story', title: 'Shot 010 jump' } as Review);
blender.run({ protocol: 1, run_id: 'render-sh030', bot_id: 'render', kind: 'render_shot', title: 'Shot 030 final render', status: 'running', started_at: iso(-340) });

// ---------- Bots react to your decisions, the way real ones should ----------
const gates = [{ w: roblox, bot: art, review: lighting }, { w: roblox, bot: anim, review: jump }].map((g) => ({ ...g, handled: '' }));
function checkApprovals() {
  for (const g of gates) {
    const a = g.w.read<Approval>(`approvals/${g.review.task_id}.json`);
    if (!a || a.revision !== g.review.revision || a.decided_at === g.handled) continue;
    g.handled = a.decided_at;
    if (a.decision === 'approved') { g.bot.log(`INFO  approved${a.comment ? `: ${a.comment}` : ''}`, 'INFO  moving to the next step'); g.bot.beat({ status: 'running', task: 'Approved, moving to the next step', task_started_at: iso(), waiting_task_id: undefined }); }
    else if (a.decision === 'changes_requested') {
      g.bot.log(`INFO  changes requested: ${a.comment}`);
      g.bot.beat({ status: 'running', task: `Working on: ${a.comment}`.slice(0, 390), task_started_at: iso(), waiting_task_id: undefined });
      setTimeout(() => {
        g.review = { ...g.review, revision: g.review.revision + 1, notes: `You asked for: ${a.comment}\n(The demo sends the same files again.)`, submitted_at: iso() };
        g.w.review(g.review);
        g.bot.log(`INFO  sent revision ${g.review.revision} for approval`);
        g.bot.beat({ status: 'waiting_approval', task: g.review.title, task_started_at: iso(), waiting_task_id: g.review.task_id });
      }, 10_000);
    } else g.bot.log('INFO  paused by you, waiting for a new decision');
  }
}

// ---------- A 40 second QA run every 90 seconds. It is recorded if you picked a window. ----------
let qaCount = 0;
function qaRun() {
  if (qa.paused) return;
  const run_id = `qa-hall-${Date.now()}`, started_at = iso(), title = `Hall run ${++qaCount}`;
  const run: Run = { protocol: 1, run_id, bot_id: 'qa-tester', kind: 'qa', title, status: 'running', started_at };
  roblox.run(run);
  qa.log(`INFO  ${title} started`);
  qa.beat({ task: title, task_started_at: started_at });
  const step = (s: number, severity: Finding['severity'], type: Finding['type'], text: string, detail: string, line: string) => setTimeout(() => roblox.finding(run_id, { id: `s${s}`, ts: iso(), severity, type, title: text, detail, bot_id: 'qa-tester', log_line: qa.log(line) }), s * 1000);
  step(8, 'info', 'test_result', 'Entry room passes', 'Spawn, movement and camera are fine.', 'PASS  entry room');
  step(19, 'warning', 'performance', 'Frame rate dips in the hall', 'Drops to 41 fps when six torches are in view.', 'WARN  41 fps at pillar 6');
  step(31, 'info', 'test_result', 'Boss gate opens with the key', 'Gate opened in 1.2 s.', 'PASS  boss gate');
  setTimeout(() => { roblox.run({ ...run, status: 'passed', ended_at: iso(), summary: 'Passed with one frame rate warning.' }); qa.log(`INFO  ${title} passed`); qa.beat({ task: 'Getting ready for the next hall run', task_started_at: iso() }); }, 40_000);
}
setTimeout(qaRun, 12_000);
setInterval(qaRun, 90_000);
setInterval(() => { checkApprovals(); for (const b of all) b.tick(); }, 1000);

// ---------- Start the studio if it is not running ----------
const DEMO_CONFIG = path.join(ROOT, 'demo.config.json');
const cfg = loadConfig(DEMO_CONFIG);
const url = `http://localhost:${cfg.port}`;
const up = await fetch(`${url}/api/session`).then((r) => r.ok).catch(() => false);
if (up) console.log(`\n  Demo bots are running. Open ${url}\n  Press Ctrl+C to stop them.\n`);
else {
  if (!fs.existsSync(path.join(ROOT, 'web/dist/index.html'))) spawnSync('npm run build', { cwd: ROOT, stdio: 'inherit', shell: true });
  spawn(process.execPath, [path.join(ROOT, 'server/src/index.ts'), ...(process.argv.includes('--no-open') ? [] : ['--open'])], { stdio: 'inherit', env: { ...process.env, STUDIO_CONFIG: DEMO_CONFIG, STUDIO_DATA_DIR: path.join(HOME, '.data') } }).on('exit', (code) => process.exit(code ?? 0));
}
process.on('SIGINT', () => {
  for (const b of all) b.beat({ status: 'idle', task: 'Demo stopped' });
  if (up) process.exit(0); // otherwise wait for the server to finish its recording and exit
});
