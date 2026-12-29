import fs from 'node:fs';
import path from 'node:path';
import { app, BrowserWindow, dialog, ipcMain, Menu, Notification, shell, Tray, type IpcMainInvokeEvent } from 'electron';
import type { StudioAlert } from '../shared/src/state.ts';
import type { Prefs } from '../web/src/desktop.ts';
import { Updater } from './updater.ts';

declare const UPDATE_REPO: string; // filled in by scripts/package.mjs

const HERE = import.meta.dirname;
const HOME = process.env.BOT_STUDIO_HOME ?? path.join(app.getPath('appData'), 'Bot Studio');
fs.mkdirSync(HOME, { recursive: true });
app.setPath('userData', path.join(HOME, 'window'));
app.setAppUserModelId('com.iamsykes.botstudio');
// Set before the server is loaded, because it reads them once.
process.env.STUDIO_APP_DIR = app.isPackaged ? path.join(process.resourcesPath, 'studio') : path.join(HERE, 'studio');
process.env.STUDIO_CONFIG ??= path.join(HOME, 'studio.config.json');
process.env.STUDIO_DATA_DIR ??= path.join(HOME, 'data');

interface Saved extends Prefs { bounds?: Electron.Rectangle; maximized?: boolean; toldAboutTray?: boolean }
const prefsFile = path.join(HOME, 'preferences.json');
const saved: Saved = { notify: true, background: true };
try { Object.assign(saved, JSON.parse(fs.readFileSync(prefsFile, 'utf8'))); } catch { /* first start */ }
const save = () => { try { fs.writeFileSync(prefsFile, JSON.stringify(saved, null, 2)); } catch (e) { console.error(e); } };
const prefs = (): Prefs => ({ notify: saved.notify, background: saved.background });

let win: BrowserWindow | null = null;
let tray: Tray | null = null;
let origin = '';
let quitting = false;
let studio: Awaited<ReturnType<typeof import('../server/src/app.ts')['createStudio']>> | null = null;
const icon = path.join(HERE, 'icon.png');

const show = () => { if (!win) return; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };
const live = new Set<Notification>(); // kept here so a click still works after garbage collection
function notify(title: string, body: string, click?: () => void) {
  const n = new Notification({ title, body, icon });
  live.add(n);
  n.on('click', () => { show(); click?.(); });
  n.on('close', () => live.delete(n));
  n.show();
}
async function onAlert(a: StudioAlert) {
  if (!saved.notify || win?.isFocused()) return;
  // While this window is signed out, project names and tasks stay out of notifications too.
  const [cookie] = (await win?.webContents.session.cookies.get({ url: origin, name: 'studio_session' })) ?? [];
  if (!cookie || !studio?.signedIn(cookie.value)) return;
  const name = studio?.config.projects.find((p) => p.id === a.project)?.name ?? a.project;
  const view = a.kind === 'review' ? 'review' : a.kind === 'critical' ? 'theater' : 'overview';
  notify(a.title, a.body ? `${name}. ${a.body.slice(0, 160)}` : name, () => win?.webContents.send('go', { project: a.project, view }));
}

const updater = new Updater({
  repo: UPDATE_REPO, version: app.getVersion(), dir: path.join(HOME, 'updates'),
  onState: (s) => {
    win?.webContents.send('update', s);
    if (s.phase === 'ready' && saved.notify && !win?.isFocused()) notify(`Version ${s.version} is ready`, 'Restart Bot Studio to update.');
  },
});
const closeStudio = async () => { quitting = true; await studio?.close().catch(console.error); studio = null; };

/** Only the studio's own page may use these. */
function handle<T extends unknown[]>(name: string, fn: (...args: T) => unknown) {
  ipcMain.handle(name, (e: IpcMainInvokeEvent, ...args) => {
    if (e.senderFrame !== win?.webContents.mainFrame || new URL(e.senderFrame!.url).origin !== origin) throw new Error('Not allowed');
    return fn(...(args as T));
  });
}
handle('pickFolder', async () => (await dialog.showOpenDialog(win!, { title: 'Connect a project folder', properties: ['openDirectory'] })).filePaths[0] ?? null);
handle('prefs', prefs);
handle('setPrefs', (p: Partial<Prefs>) => {
  if (typeof p?.notify === 'boolean') saved.notify = p.notify;
  if (typeof p?.background === 'boolean') saved.background = p.background;
  save();
  return prefs();
});
handle('updateState', () => updater.state);
handle('checkForUpdate', () => updater.check());
handle('installUpdate', async () => {
  try { await updater.install(closeStudio); } catch (e) { dialog.showErrorBox('The update could not start', String(e)); app.relaunch(); }
  if (quitting) app.exit(0);
});

function createWindow() {
  win = new BrowserWindow({
    width: 1440, height: 900, ...saved.bounds, minWidth: 420, minHeight: 480, show: false, icon, title: 'Bot Studio', backgroundColor: '#151516',
    titleBarStyle: 'hidden', titleBarOverlay: { color: '#151516', symbolColor: '#ababb0', height: 51 },
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, additionalArguments: [`--studio-version=${app.getVersion()}`] },
  });
  win.setMenuBarVisibility(false);
  if (saved.maximized) win.maximize();
  win.once('ready-to-show', () => win?.show());
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:\/\//.test(url)) void shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e) => { if (new URL(e.url).origin !== origin) e.preventDefault(); });
  win.webContents.session.setPermissionRequestHandler((_w, what, done) => done(what === 'clipboard-sanitized-write'));
  win.on('close', (e) => {
    saved.maximized = win!.isMaximized(); saved.bounds = win!.getNormalBounds();
    if (!quitting && saved.background) {
      e.preventDefault();
      win!.hide();
      if (!saved.toldAboutTray) { saved.toldAboutTray = true; notify('Bot Studio is still running', 'Find it next to the clock. You can change this in Settings.'); }
    }
    save();
  });
  win.on('closed', () => { win = null; });
  void win.loadURL(origin);
}

app.on('second-instance', show);
app.on('window-all-closed', () => app.quit());
app.on('before-quit', (e) => {
  if (!studio) return;
  e.preventDefault();
  void closeStudio().finally(() => app.quit());
});

if (!app.requestSingleInstanceLock()) app.exit(0);
else void app.whenReady().then(async () => {
  // Never shown, but it keeps reload and zoom on the keyboard.
  Menu.setApplicationMenu(Menu.buildFromTemplate([{ label: 'View', submenu: [{ role: 'reload' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { role: 'togglefullscreen' }] }]));
  try {
    const { createStudio } = await import('../server/src/app.ts');
    studio = await createStudio({ onAlert: (a) => void onAlert(a).catch(console.error) });
    let port: number;
    try { port = await studio.listen(); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw e;
      port = await studio.listen(0); // another program has the usual port
    }
    origin = `http://localhost:${port}`;
  } catch (e) {
    dialog.showErrorBox('Bot Studio could not start', `${e instanceof Error ? e.message : e}\n\nSettings file: ${process.env.STUDIO_CONFIG}`);
    app.exit(1);
    return;
  }
  createWindow();
  tray = new Tray(icon);
  tray.setToolTip('Bot Studio');
  tray.setContextMenu(Menu.buildFromTemplate([{ label: 'Open Bot Studio', click: show }, { label: 'Check for updates', click: () => { show(); void updater.check(); } }, { type: 'separator' }, { label: 'Quit', click: () => app.quit() }]));
  tray.on('click', show);
  setTimeout(() => void updater.check(), 10_000);
  setInterval(() => void updater.check(), 4 * 3600_000);
});
