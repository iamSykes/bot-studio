import fs from 'node:fs';
import path from 'node:path';

/** Decode text that Windows tools may have written as UTF-8 with BOM or UTF-16. */
export function decode(buf: Buffer): string {
  if (buf[0] === 0xff && buf[1] === 0xfe) return buf.subarray(2).toString('utf16le');
  if (buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf) return buf.subarray(3).toString('utf8');
  return buf.toString('utf8');
}
export const readText = (file: string) => decode(fs.readFileSync(file));

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/** Write beside the target, then rename, so a watching bot never reads half a file. */
export function writeJsonAtomic(file: string, data: unknown) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${path.basename(file)}.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2) + '\n');
  for (let attempt = 0; ; attempt++) {
    try { return fs.renameSync(tmp, file); } catch (e) {
      // Windows refuses the rename while another process has the target open.
      if (attempt >= 8) { fs.rmSync(tmp, { force: true }); throw e; }
      sleep(25);
    }
  }
}

/** Resolve a project-relative path; null if it leaves the project, links included. */
export function resolveInside(root: string, rel: string): string | null {
  if (rel.includes('\0') || path.isAbsolute(rel) || /^[a-z]:/i.test(rel)) return null;
  try {
    const realRoot = fs.realpathSync.native(root);
    const real = fs.realpathSync.native(path.resolve(realRoot, rel));
    const back = path.relative(realRoot, real);
    return back && !back.startsWith('..') && !path.isAbsolute(back) ? real : null;
  } catch { return null; }
}

export const toPosix = (p: string) => p.split(path.sep).join('/');

/** Git worktrees of a project: second copies that bots work and test in. */
export function worktrees(root: string): string[] {
  const dir = path.join(root, '.git', 'worktrees');
  try {
    return fs.readdirSync(dir).flatMap((n) => { try { return [path.resolve(path.dirname(fs.readFileSync(path.join(dir, n, 'gitdir'), 'utf8').trim()))]; } catch { return []; } });
  } catch { return []; }
}
