// Publishes a new version, which installed copies then offer: npm run release -- "What changed"
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(import.meta.dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8'));
const run = (cmd, args, quiet = false) => spawnSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: quiet ? 'pipe' : 'inherit' });
const must = (cmd, ...args) => { if (run(cmd, args).status) { console.error(`Stopped: ${cmd} ${args[0]} failed.`); process.exit(1); } };
const notes = process.argv[2];
if (!notes) { console.error('Say what changed: npm run release -- "What changed"'); process.exit(1); }
if (run('git', ['status', '--porcelain'], true).stdout.trim()) { console.error('Commit your changes first.'); process.exit(1); }
const taken = (tag) => run('gh', ['release', 'view', tag, '-R', pkg.updates], true).status === 0;
if (taken(`v${pkg.version}`)) {
  const file = path.join(ROOT, 'package.json'), old = pkg.version;
  pkg.version = old.replace(/\d+$/, (n) => String(Number(n) + 1));
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(`"version": "${old}"`, `"version": "${pkg.version}"`));
}
const tag = `v${pkg.version}`;
if (taken(tag)) { console.error(`${tag} is already published. Set a higher version in package.json.`); process.exit(1); }
must('node', '--test', 'server/test/*.test.ts');
must('node', 'scripts/package.mjs');
if (run('git', ['status', '--porcelain'], true).stdout.trim()) must('git', 'commit', '-qam', `Version ${pkg.version}`);
must('git', 'push', 'origin', 'HEAD');
must('gh', 'release', 'create', tag, 'release/Bot-Studio-Setup.exe', '-R', pkg.updates, '--target', run('git', ['rev-parse', 'HEAD'], true).stdout.trim(), '--title', `Bot Studio ${pkg.version}`, '--notes', notes);
