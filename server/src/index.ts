import { spawn } from 'node:child_process';
import { createStudio } from './app.ts';
import { configPath, describeError } from './config.ts';

const openBrowser = (url: string) => {
  if (process.argv.includes('--open') && !process.env.STUDIO_NO_OPEN && process.platform === 'win32') spawn('cmd', ['/c', 'start', '', url], { stdio: 'ignore', windowsHide: true, detached: true }).unref();
};

let studio: Awaited<ReturnType<typeof createStudio>>;
try { studio = await createStudio(); } catch (e) {
  console.error(`\nCould not start. Check ${configPath()}\n${describeError(e)}\n`);
  process.exit(1);
}
const { config } = studio;
try {
  const port = await studio.listen();
  const url = `http://localhost:${port}`;
  console.log(`\n  Bot Studio is running at ${url}`);
  if (config.ALLOW_LAN_BIND) {
    console.log(`  Remote access: ${config.remoteAccess === 'lan' ? 'your local network and Tailscale' : 'Tailscale only'}`);
    if (!config.pin) console.log('  WARNING: no PIN is set. Any device that can connect can see your windows and approve work.');
  }
  console.log('  Press Ctrl+C to stop.\n');
  openBrowser(url);
} catch (e) {
  if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
    const url = `http://localhost:${config.port}`;
    const other = await fetch(`${url}/api/session`).then((r) => r.json() as Promise<{ app?: string }>).catch(() => null);
    if (other?.app === 'bot-studio-control') { console.log(`\n  Already running at ${url}\n`); openBrowser(url); process.exit(0); }
    console.error(`\n  Port ${config.port} is used by another program. Change "port" in studio.config.json.\n`);
  } else console.error(describeError(e));
  process.exit(1);
}
let stopping = false;
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(sig, () => {
  if (stopping) return;
  stopping = true;
  console.log('Stopping, finishing any recording...');
  void studio.close().finally(() => process.exit(0));
});
