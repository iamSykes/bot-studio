import { createHash, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { readText, writeJsonAtomic } from './files.ts';

export const STAY_MS = 90 * 24 * 3600_000;
const Saved = z.object({ name: z.string().min(1), salt: z.string().min(1), hash: z.string().min(1), sessions: z.record(z.string(), z.number()) });
type Saved = z.infer<typeof Saved>;

/** Slow on purpose, so a stolen file does not give the password away quickly. */
const slow = (password: string, salt: string) => new Promise<Buffer>((resolve, reject) => scrypt(password.normalize('NFKC'), salt, 32, { N: 32768, r: 8, p: 1, maxmem: 64 << 20 }, (e, key) => (e ? reject(e) : resolve(key))));
const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();

/** The one account of this PC. The file holds no password and no session that could be copied, only fingerprints of them. */
export class Account {
  private file: string;
  private saved: Saved | null = null;
  /** The file is there but cannot be read. Nobody gets in, and nobody can make a new account over it. */
  private broken = false;
  private fails = new Map<string, { count: number; until: number }>();
  constructor(file: string) {
    this.file = file;
    let text: string;
    try { text = readText(file); } catch (e) { this.broken = (e as NodeJS.ErrnoException).code !== 'ENOENT'; return; }
    try { this.saved = Saved.parse(JSON.parse(text)); } catch { this.broken = true; }
  }
  get exists() { return this.broken || this.saved !== null; }
  get name() { return this.saved?.name ?? ''; }

  token(req: IncomingMessage) { return /(?:^|;\s*)studio_session=([a-f0-9]{64})(?:;|$)/.exec(req.headers.cookie ?? '')?.[1] ?? ''; }
  valid(token: string) { return !!token && (this.saved?.sessions[digest(token)] ?? 0) > Date.now(); }
  signedIn(req: IncomingMessage) { return this.valid(this.token(req)); }

  private write(next: Saved) { writeJsonAtomic(this.file, next); this.saved = next; }
  private start(account: Saved): string {
    const token = randomBytes(32).toString('hex');
    const sessions = Object.fromEntries(Object.entries(account.sessions).filter(([, until]) => until > Date.now()));
    this.write({ ...account, sessions: { ...sessions, [digest(token)]: Date.now() + STAY_MS } });
    return token;
  }
  private async make(name: string, password: string): Promise<Saved> {
    const salt = randomBytes(16).toString('hex');
    return { name, salt, hash: (await slow(password, salt)).toString('hex'), sessions: {} };
  }

  async create(name: string, password: string): Promise<{ token: string } | { error: string }> {
    const next = await this.make(name, password);
    if (this.exists || fs.existsSync(this.file)) return { error: 'This PC already has an account. Sign in instead.' };
    return { token: this.start(next) };
  }
  /** Counts the try before checking it, so many at once do not get around the wait. */
  private async check(password: string, from: string, name?: string): Promise<string | null> {
    if (!this.saved) return this.broken ? 'The account file on the PC is damaged.' : 'Create the account on the PC first.';
    const f = this.fails.get(from);
    if (f && f.until > Date.now()) return `Too many tries. Wait ${Math.ceil((f.until - Date.now()) / 1000)} seconds.`;
    const count = (f?.count ?? 0) + 1;
    this.fails.set(from, { count, until: count >= 5 ? Date.now() + 60_000 * 2 ** Math.min(count - 5, 6) : 0 });
    const { salt, hash } = this.saved;
    const right = timingSafeEqual(await slow(password, salt), Buffer.from(hash, 'hex'));
    if (!right || (name !== undefined && !same(name, this.name))) return name === undefined ? 'That is not your current password.' : 'The username or password is not right.';
    this.fails.delete(from);
    return null;
  }
  async signIn(name: string, password: string, from: string): Promise<{ token: string } | { error: string }> {
    const error = await this.check(password, from, name);
    return error ? { error } : { token: this.start(this.saved!) };
  }
  signOut(token: string) {
    if (!this.saved) return;
    const { [digest(token)]: _gone, ...sessions } = this.saved.sessions;
    this.write({ ...this.saved, sessions });
  }
  /** Signs every device out, and this one in again. */
  async change(current: string, next: string, from: string): Promise<{ token: string } | { error: string }> {
    const error = await this.check(current, from);
    return error ? { error } : { token: this.start(await this.make(this.name, next)) };
  }
}
