import fs from 'node:fs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import http from 'node:http';
import path from 'node:path';
import { promisify } from 'node:util';
import { watch } from 'chokidar';
import express, { type NextFunction, type Request, type Response } from 'express';
import { WebSocketServer, type WebSocket } from 'ws';
import { z } from 'zod';
import { DECISIONS } from '@studio/shared/protocol';
import type { GitInfo, SessionInfo, SettingsInfo, StudioAlert, ServerMessage, StudioState } from '@studio/shared/state';
import { Account, STAY_MS } from './account.ts';
import { CaptureError, detectFfmpeg, ownerOf, WindowWatch } from './capture.ts';
import { Chats } from './chats.ts';
import { PhoneLink } from './phone.ts';
import { ClaudeReports } from './claude.ts';
import { configPath, describeError, detectKind, editConfig, loadConfig, ROOT, type Config } from './config.ts';
import { Store } from './db.ts';
import { readText, resolveInside, worktrees } from './files.ts';
import { logExcerpt } from './logs.ts';
import { DecisionError, IMAGE, Project, VIDEO } from './project.ts';
import { remoteAllowed, sameSite } from './security.ts';

const run = promisify(execFile);

class HttpError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

export async function createStudio(opts: { configFile?: string; dataDir?: string; claudeSettings?: string; onAlert?: (a: StudioAlert) => void } = {}) {
  const file = opts.configFile ?? configPath();
  let cfg: Config = loadConfig(file);
  let configError: string | null = null;
  const bound = { lan: cfg.ALLOW_LAN_BIND, port: cfg.port }; // changing these needs a restart
  const dataDir = opts.dataDir ?? process.env.STUDIO_DATA_DIR ?? path.join(ROOT, 'data');
  const store = new Store(path.join(dataDir, 'studio.db'));
  const claude = new ClaudeReports({ dataDir, config: file, settings: opts.claudeSettings });
  const chats = new Chats(claude.sessions);
  chats.update();
  const phone = new PhoneLink(path.join(ROOT, 'release/phone-link.exe'), path.join(dataDir, 'phone'), path.resolve(file));
  try { claude.refresh(); } catch (e) { console.error(`Claude Code reports: ${describeError(e)}`); }
  let ffmpeg = await detectFfmpeg(cfg.ffmpegPath);
  const account = new Account(path.join(dataDir, 'account.json'));
  const projects = new Map<string, Project>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: 64 * 1024 });
  const video = new WebSocketServer({ noServer: true, maxPayload: 1024 });
  const tokens = new WeakMap<WebSocket, string>();

  const globals = (): Omit<StudioState, 'projects' | 'chats'> => ({
    ffmpeg: { available: ffmpeg.available, version: ffmpeg.version, methods: ffmpeg.methods },
    auto_record: cfg.autoRecord,
    config_error: configError,
    lan: { enabled: bound.lan },
  });
  /** Which dashboard this server hands out. An open page that finds another one here loads it. */
  const page = () => { try { return createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'web/dist/index.html'))).digest('hex').slice(0, 16); } catch { return ''; } };
  const snapshot = (): ServerMessage => ({
    type: 'snapshot',
    page: page(),
    state: { ...globals(), chats: chats.list, projects: [...projects.values()].map((p) => p.state()) },
    logs: Object.fromEntries([...projects.values()].map((p) => [p.cfg.id, Object.fromEntries([...p.logs].map(([b, l]) => [b, l.lines.slice(-400)]))])),
  });
  const broadcast = (m: ServerMessage) => {
    if (!wss.clients.size) return;
    const text = JSON.stringify(m);
    for (const c of wss.clients) {
      if (c.bufferedAmount > 8 << 20) c.terminate(); // it reconnects and gets a fresh snapshot
      else if (c.readyState === c.OPEN) c.send(text);
    }
  };

  const hooks = {
    config: () => cfg, ffmpeg: () => ffmpeg, store,
    changed: (p: Project) => { if (projects.get(p.cfg.id) === p) broadcast({ type: 'project', project: p.state() }); },
    log: (p: Project, bot: string, lines: { n: number; text: string }[], reset: boolean) => broadcast({ type: 'log', project: p.cfg.id, bot, lines, reset }),
    alert: (a: StudioAlert) => opts.onAlert?.(a),
  };
  async function syncProjects() {
    const old = new Map(projects);
    projects.clear();
    const opening: Promise<void>[] = [];
    for (const pc of cfg.projects) {
      const same = old.get(pc.id);
      if (same && JSON.stringify(same.cfg) === JSON.stringify(pc)) { projects.set(pc.id, same); old.delete(pc.id); continue; }
      const p = new Project(pc, hooks);
      projects.set(pc.id, p);
      opening.push(p.open().catch((e) => console.error(`[${pc.id}] ${describeError(e)}`)));
    }
    await Promise.all([...opening, ...[...old.values()].map((p) => p.close())]);
  }
  await syncProjects();

  let reload: NodeJS.Timeout | null = null;
  const cfgWatch = watch(file, { ignoreInitial: true }).on('all', () => {
    if (reload) clearTimeout(reload);
    reload = setTimeout(() => void applyConfig(), 200);
  });
  let applying: Promise<void> = Promise.resolve();
  const applyConfig = () => (applying = applying.then(async () => {
      try {
        const next = loadConfig(file);
        const newFfmpeg = next.ffmpegPath !== cfg.ffmpegPath;
        cfg = next; configError = null;
        phone.set(cfg.phoneAccess);
        if (newFfmpeg) ffmpeg = await detectFfmpeg(cfg.ffmpegPath);
        await syncProjects();
      } catch (e) { configError = `studio.config.json was not applied: ${describeError(e)}`; }
      broadcast(snapshot());
  }));
  const windows = new WindowWatch((list) => {
    const places = cfg.projects.map((p) => ({ ...p, folders: worktrees(p.path).filter((d) => !cfg.projects.some((o) => o.path.toLowerCase() === d.toLowerCase())) }));
    const owned = list.flatMap((w) => { const o = ownerOf(w, places); return o ? [{ ...w, project: o.id, place: o.place }] : []; });
    for (const p of projects.values()) p.follow(owned.filter((w) => w.project === p.cfg.id));
  });
  const ticker = setInterval(() => { for (const p of projects.values()) p.tick(); const news = chats.update(); if (news) for (const p of projects.values()) p.chatTests(chats.list.filter((c) => c.project === p.cfg.id).flatMap((c) => c.runs)); if (news) broadcast({ type: 'chats', chats: chats.list }); }, 1000);

  const app = express();
  app.disable('x-powered-by');
  app.use((req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; img-src 'self' data: blob:; style-src 'self' 'unsafe-inline'; connect-src 'self' ws: wss:; frame-ancestors 'none'; base-uri 'none'");
    if (req.path.startsWith('/api') && !sameSite(req)) { res.status(403).json({ error: 'Requests from other sites are not allowed.' }); return; }
    next();
  });
  app.use(express.json({ limit: '64kb' }));

  /** A request from this PC itself, not one that a phone sent through phone-link. */
  const local = (req: Request) => !req.headers['x-forwarded-for'] && remoteAllowed(req.socket.remoteAddress, { ALLOW_LAN_BIND: false, remoteAccess: 'tailscale' }) && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.headers.host ?? '');
  const cookie = (res: Response, token: string) => { res.cookie('studio_session', token, { httpOnly: true, sameSite: 'strict', maxAge: STAY_MS }); res.json({ ok: true }); };
  // phone-link runs on this PC and names the device it speaks for. Nobody else is believed about that.
  const from = (req: Request) => (remoteAllowed(req.socket.remoteAddress, { ALLOW_LAN_BIND: false, remoteAccess: 'tailscale' }) && req.headers['x-forwarded-for']?.toString()) || (req.socket.remoteAddress ?? '');
  const Name = z.string().trim().min(1).max(60), Password = z.string().min(1).max(200), NewPassword = z.string().min(8, 'Use at least 8 characters for the password.').max(200);
  app.get('/api/session', (req, res) => {
    const info: SessionInfo = { app: 'bot-studio-control', locked: !account.signedIn(req), account: account.exists, local: local(req), page: page(), ...(local(req) && { file: path.join(dataDir, 'account.json') }) };
    res.json(info);
  });
  app.post('/api/account', async (req, res) => {
    if (!local(req)) throw new HttpError(403, 'Create the account on the PC that runs Bot Studio.');
    const b = z.object({ name: Name, password: NewPassword }).parse(req.body);
    const r = await account.create(b.name, b.password);
    if ('error' in r) throw new HttpError(409, r.error);
    cookie(res, r.token);
  });
  app.post('/api/login', async (req, res) => {
    if ('pin' in (req.body ?? {})) throw new HttpError(401, 'Bot Studio was updated. Close it and open it again to sign in.'); // a page from before 2.8
    const b = z.object({ name: Name, password: Password }).parse(req.body);
    const r = await account.signIn(b.name, b.password, from(req));
    if ('error' in r) throw new HttpError(401, r.error);
    cookie(res, r.token);
  });
  app.use('/api', (req, res, next) => { if (account.signedIn(req)) next(); else res.status(401).json({ error: 'Sign in first.' }); });
  /** Live connections end together with the sign-in they came from. */
  const dropSignedOut = () => { for (const c of [...wss.clients, ...video.clients]) if (!account.valid(tokens.get(c) ?? '')) c.terminate(); };
  app.post('/api/logout', (req, res) => {
    account.signOut(account.token(req));
    dropSignedOut();
    res.clearCookie('studio_session', { httpOnly: true, sameSite: 'strict' });
    res.json({ ok: true });
  });
  app.post('/api/account/password', async (req, res) => {
    const b = z.object({ current: Password, next: NewPassword }).parse(req.body);
    const r = await account.change(b.current, b.next, from(req));
    if ('error' in r) throw new HttpError(409, r.error);
    dropSignedOut();
    cookie(res, r.token);
  });

  const project = (req: Request<{ id: string }>) => {
    const p = projects.get(req.params.id);
    if (!p) throw new HttpError(404, 'No such project.');
    return p;
  };
  const windowId = z.string().regex(/^\d{1,20}$/);
  const win = (p: Project, id: string) => { const c = p.window(id); if (!c) throw new HttpError(404, 'That window is no longer open.'); return c; };
  const queryPath = (req: Request) => z.string().min(1).max(500).parse(req.query.path);

  app.get('/api/state', (_req, res) => { res.json(snapshot()); });
  app.post('/api/ffmpeg/recheck', async (_req, res) => {
    ffmpeg = await detectFfmpeg(cfg.ffmpegPath);
    broadcast({ type: 'studio', state: globals() });
    res.json({ available: ffmpeg.available });
  });
  app.post('/api/projects/:id/capture', (req, res) => {
    const { window: id, method } = z.object({ window: windowId, method: z.enum(['gfxcapture', 'ddagrab', 'gdigrab']) }).parse(req.body);
    win(project(req), id).setMethod(method);
    res.json({ ok: true });
  });
  app.post('/api/projects/:id/record', async (req, res) => {
    const { window: id, action } = z.object({ window: windowId, action: z.enum(['start', 'stop']) }).parse(req.body);
    const c = win(project(req), id);
    if (action === 'start') await c.startRecording({ run_id: null, title: 'Manual recording', auto: false });
    else await c.stopRecording();
    res.json({ ok: true });
  });
  app.post('/api/projects/:id/reviews/:task/decision', (req, res) => {
    const b = z.object({ decision: z.enum(DECISIONS), revision: z.number().int(), comment: z.string().trim().max(4000).default('') }).parse(req.body);
    res.json(project(req).decide(req.params.task, b.revision, b.decision, b.comment));
  });
  app.post('/api/projects/:id/bots/:bot/control', (req, res) => {
    const { action } = z.object({ action: z.enum(['pause', 'resume']) }).parse(req.body);
    const p = project(req);
    if (!p.hasBot(req.params.bot)) throw new HttpError(404, 'No such bot.');
    p.control(req.params.bot, action);
    res.json({ ok: true });
  });
  app.get('/api/projects/:id/logs/:bot', (req, res) => {
    const p = project(req);
    if (!p.logs.has(req.params.bot)) throw new HttpError(404, 'This bot has no log file yet.');
    const q = z.object({ line: z.coerce.number().int().positive().optional(), match: z.string().max(300).optional() }).parse(req.query);
    res.json(logExcerpt(path.join(p.studio, 'logs', `${req.params.bot}.log`), q));
  });
  app.get('/api/projects/:id/history', (req, res) => { res.json(store.history(project(req).cfg.id)); });
  app.get('/api/projects/:id/artifact', (req, res) => {
    const p = project(req), rel = queryPath(req);
    if (!p.state().artifacts.some((a) => a.path === rel)) throw new HttpError(404, 'That file is not in this project\'s artifact list.');
    const full = resolveInside(p.cfg.path, rel);
    if (!full) throw new HttpError(404, 'File not found.');
    if (fs.statSync(full).size > 2 << 20) throw new HttpError(413, 'This file is over 2 MB, too large to show here.');
    res.json({ text: readText(full) });
  });
  app.get('/api/projects/:id/git', async (req, res) => {
    const dir = project(req).cfg.path;
    // Read-only and without optional locks, so it never gets in the way of a bot using git here.
    const git = async (...a: string[]) => (await run('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.quotepath=false', '-C', dir, ...a], { windowsHide: true, timeout: 15000, maxBuffer: 32 << 20 })).stdout;
    try {
      if (path.relative(fs.realpathSync.native((await git('rev-parse', '--show-toplevel')).trim()), fs.realpathSync.native(dir))) { res.json(null); return; }
      const [branch, log, status, diff] = await Promise.all([
        git('branch', '--show-current'), git('log', '-20', '--format=%h%x09%cI%x09%s').catch(() => ''), git('status', '--short'),
        git('diff', 'HEAD', '--no-ext-diff', '--no-textconv', '--no-color').catch(() => ''),
      ]);
      const max = 300_000;
      const info: GitInfo = {
        branch: branch.trim(), changed: status.split('\n').filter(Boolean), diff: diff.slice(0, max), truncated: diff.length > max,
        commits: log.split('\n').filter(Boolean).map((l) => { const [hash = '', at = '', ...s] = l.split('\t'); return { hash, at, subject: s.join('\t') }; }),
      };
      res.json(info);
    } catch { res.json(null); }
  });

  // Settings can point the studio at any folder, so they change only from this PC.
  const mustBeLocal = (req: Request) => { if (!local(req)) throw new HttpError(403, 'Settings can only be changed on the PC running the studio.'); };
  app.get('/api/settings', (req, res) => {
    const info: SettingsInfo = { file, editable: local(req), phone: phone.state(), watchdogSeconds: cfg.watchdogSeconds, staleAfterSeconds: cfg.staleAfterSeconds, autoRecord: cfg.autoRecord, claude: { on: claude.on, file: claude.file }, remoteAccess: bound.lan ? cfg.remoteAccess : 'off', account: account.name, projects: cfg.projects.map(({ id, name, kind, path: p }) => ({ id, name, kind, path: p })) };
    res.json(info);
  });
  app.post('/api/settings', async (req, res) => {
    mustBeLocal(req);
    const b = z.object({ watchdogSeconds: z.number().min(10).max(86400), staleAfterSeconds: z.number().min(30).max(86400), autoRecord: z.boolean() }).partial().parse(req.body);
    editConfig(file, (raw) => Object.assign(raw, b));
    await applyConfig();
    res.json({ ok: true });
  });
  app.post('/api/settings/phone', async (req, res) => {
    mustBeLocal(req);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    editConfig(file, (raw) => { raw.phoneAccess = on; });
    await applyConfig();
    res.json({ ok: true });
  });
  app.post('/api/settings/claude', async (req, res) => {
    mustBeLocal(req);
    const { on } = z.object({ on: z.boolean() }).parse(req.body);
    try { await claude.set(on); } catch (e) { throw new HttpError(409, describeError(e)); }
    res.json({ ok: true });
  });
  app.post('/api/settings/projects', async (req, res) => {
    mustBeLocal(req);
    const b = z.object({ path: z.string().trim().min(1).max(500), name: z.string().trim().max(80).optional() }).parse(req.body);
    const dir = path.resolve(b.path);
    if (!path.isAbsolute(b.path) || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) throw new HttpError(400, 'That folder does not exist. Use its full path, like C:\\Games\\MyGame.');
    if (cfg.projects.some((p) => p.path.toLowerCase() === dir.toLowerCase())) throw new HttpError(409, 'That folder is already connected.');
    if (dir === path.parse(dir).root) throw new HttpError(400, 'Pick a project folder, not a whole drive.');
    const name = b.name || path.basename(dir), base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'project';
    let id = base;
    for (let n = 2; cfg.projects.some((p) => p.id.toLowerCase() === id); n++) id = `${base}-${n}`;
    editConfig(file, (raw) => { raw.projects.push({ id, name, kind: detectKind(dir), path: dir }); });
    await applyConfig();
    res.json({ id });
  });
  app.post('/api/settings/projects/:id/remove', async (req, res) => {
    mustBeLocal(req);
    editConfig(file, (raw) => { raw.projects = raw.projects.filter((p) => p.id !== req.params.id); });
    await applyConfig();
    res.json({ ok: true });
  });
  app.get('/api/projects/:id/media', (req, res, next) => {
    const rel = queryPath(req);
    const full = IMAGE.test(rel) || VIDEO.test(rel) ? resolveInside(project(req).cfg.path, rel) : null;
    if (!full || !(IMAGE.test(full) || VIDEO.test(full))) throw new HttpError(404, 'File not found.');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.sendFile(full, { dotfiles: 'allow', cacheControl: false, headers: { 'Cache-Control': 'no-cache' } }, (e) => { if (e && !res.headersSent) next(e); });
  });
  app.use('/api', (_req, res) => { res.status(404).json({ error: 'Not found.' }); });

  const dist = path.join(ROOT, 'web/dist');
  app.use(express.static(dist));
  app.get('/{*any}', (_req, res) => {
    if (fs.existsSync(path.join(dist, 'index.html'))) res.sendFile(path.join(dist, 'index.html'));
    else res.status(503).type('text').send('The dashboard is not built yet. Run: npm run build');
  });
  app.use((e: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) { res.end(); return; }
    const status = e instanceof HttpError || e instanceof DecisionError ? e.status : e instanceof z.ZodError ? 400 : e instanceof CaptureError ? 409 : ((e as { status?: number })?.status ?? 500);
    if (status >= 500) console.error(e);
    res.status(status).json({ error: describeError(e) });
  });

  const server = http.createServer(app);
  server.on('connection', (s) => { if (!remoteAllowed(s.remoteAddress, { ALLOW_LAN_BIND: bound.lan, remoteAccess: cfg.remoteAccess })) s.destroy(); });
  server.on('upgrade', (req, socket, head) => {
    const at = new URL(req.url ?? '/', 'http://x').pathname;
    // Video has its own sockets: a browser opens only 6 ordinary connections, which a few streams would use up.
    const want = /^\/live\/([\w.-]+)\/(\d+)$/.exec(at), live = want && projects.get(want[1]!)?.window(want[2]!);
    if ((at !== '/ws' && !live) || !sameSite(req) || !account.signedIn(req)) { socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n'); return; }
    if (live) { video.handleUpgrade(req, socket, head, (ws) => { tokens.set(ws, account.token(req)); ws.on('error', () => ws.terminate()); live.addViewer(ws); }); return; }
    wss.handleUpgrade(req, socket, head, (ws) => { tokens.set(ws, account.token(req)); wss.emit('connection', ws, req); });
  });
  const alive = new WeakSet<WebSocket>();
  wss.on('connection', (ws) => {
    alive.add(ws);
    ws.on('pong', () => alive.add(ws));
    ws.on('error', () => ws.terminate());
    ws.send(JSON.stringify(snapshot()));
  });
  const ping = setInterval(() => { for (const c of wss.clients) { if (!alive.has(c) || !account.valid(tokens.get(c) ?? '')) c.terminate(); else { alive.delete(c); c.ping(); } } }, 30_000);

  return {
    server, projects,
    signedIn: (token: string) => account.valid(token),
    get config() { return cfg; },
    listen: (port = bound.port) => new Promise<number>((resolve, reject) => {
      server.once('error', reject);
      server.listen(port, bound.lan ? '0.0.0.0' : '127.0.0.1', () => { const a = server.address(); phone.set(cfg.phoneAccess); resolve(typeof a === 'object' && a ? a.port : bound.port); });
    }),
    async close() {
      clearInterval(ticker); clearInterval(ping);
      windows.close();
      phone.close();
      if (reload) clearTimeout(reload);
      await cfgWatch.close();
      await Promise.all([...projects.values()].map((p) => p.close()));
      for (const c of [...wss.clients, ...video.clients]) c.terminate();
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
      store.close();
    },
  };
}
