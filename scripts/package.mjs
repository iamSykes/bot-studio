// Builds release/Bot-Studio-Setup.exe. Works in a short temp folder, because Windows tools fail on very long paths.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { rolldown } from 'rolldown';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const STAGE = path.join(os.tmpdir(), 'bot-studio-build');
const at = (...p) => path.join(STAGE, ...p);
const copy = (from, to) => fs.cpSync(path.join(ROOT, from), at(to), { recursive: true });
const sh = (cmd) => { if (spawnSync(cmd, { cwd: ROOT, stdio: 'inherit', shell: true }).status) process.exit(1); };

sh('npm run build');
if (!fs.existsSync(path.join(ROOT, 'release/phone-link.exe'))) { console.error('Build release/phone-link.exe first: npm run phone-link'); process.exit(1); }
fs.rmSync(STAGE, { recursive: true, force: true });
fs.mkdirSync(STAGE, { recursive: true });
const bundle = await rolldown({ input: { main: path.join(ROOT, 'desktop/main.ts') }, platform: 'node', external: ['electron', 'better-sqlite3'], transform: { define: { UPDATE_REPO: JSON.stringify(pkg.updates) } } });
await bundle.write({ dir: STAGE, format: 'esm', entryFileNames: '[name].js', chunkFileNames: '[name].js' });
await bundle.close();
copy('desktop/preload.cjs', 'preload.cjs');
copy('desktop/icon.png', 'icon.png');
for (const f of ['web/dist', 'BOT_PROTOCOL.md', 'bot/studio.mjs', 'bot/claude-hook.mjs', 'server/scripts/list-windows.ps1', 'release/phone-link.exe']) copy(f, path.join('studio', f));
const sqlite = 'node_modules/better-sqlite3';
for (const f of ['lib', 'LICENSE', 'prebuilds/win32-x64.node']) copy(`${sqlite}/${f}`, `${sqlite}/${f}`);
const { name, version, main, license } = JSON.parse(fs.readFileSync(path.join(ROOT, sqlite, 'package.json'), 'utf8'));
fs.writeFileSync(at(sqlite, 'package.json'), JSON.stringify({ name, version, main, license }));
fs.writeFileSync(at('package.json'), JSON.stringify({
  // The install folder takes this name. Do not make it "Bot Studio": the installer closes every program whose
  // path starts with its own folder, which would include "Bot Studio Control".
  name: 'bot-studio', productName: 'Bot Studio', version: pkg.version, description: 'Bot Studio', author: 'iamSykes', type: 'module', main: 'main.js', dependencies: { 'better-sqlite3': version },
  build: {
    appId: 'com.iamsykes.botstudio', electronVersion: pkg.devDependencies.electron.replace('^', ''), npmRebuild: false, publish: null, electronLanguages: ['en-US'],
    files: ['*.js', 'preload.cjs', 'icon.png', 'node_modules/**'], extraResources: [{ from: 'studio', to: 'studio' }], asarUnpack: ['**/*.node'], directories: { output: 'out' },
    electronFuses: { runAsNode: false, enableNodeOptionsEnvironmentVariable: false, enableNodeCliInspectArguments: false, onlyLoadAppFromAsar: true },
    win: { target: 'nsis', icon: 'icon.png' }, nsis: { oneClick: true, perMachine: false, deleteAppDataOnUninstall: false, artifactName: 'Bot-Studio-Setup.${ext}', shortcutName: 'Bot Studio' },
  },
}, null, 2));
// The installer tool cannot open files behind very long paths either, so it reaches node_modules through a short link.
const LINK = path.join(os.tmpdir(), 'bot-studio-tools', 'node_modules');
const unlink = () => { if (fs.lstatSync(LINK, { throwIfNoEntry: false })?.isSymbolicLink()) fs.unlinkSync(LINK); };
unlink();
fs.mkdirSync(path.dirname(LINK), { recursive: true });
fs.symlinkSync(path.join(ROOT, 'node_modules'), LINK, 'junction');
const built = spawnSync(process.execPath, ['--preserve-symlinks', '--preserve-symlinks-main', path.join(LINK, 'electron-builder/cli.js'), '--projectDir', STAGE, '--win', '--x64', '--publish', 'never'], { cwd: STAGE, stdio: 'inherit' });
unlink();
if (built.status) process.exit(1);
fs.mkdirSync(path.join(ROOT, 'release'), { recursive: true });
fs.copyFileSync(at('out/Bot-Studio-Setup.exe'), path.join(ROOT, 'release/Bot-Studio-Setup.exe'));
console.log(`Built release/Bot-Studio-Setup.exe, version ${pkg.version}`);
