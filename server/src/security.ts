import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import net from 'node:net';
import type { Config } from './config.ts';

const loopback = new net.BlockList();
loopback.addSubnet('127.0.0.0', 8); loopback.addAddress('::1', 'ipv6');
const tailscale = new net.BlockList();
tailscale.addSubnet('100.64.0.0', 10); tailscale.addSubnet('fd7a:115c:a1e0::', 48, 'ipv6');
const lan = new net.BlockList();
lan.addSubnet('10.0.0.0', 8); lan.addSubnet('172.16.0.0', 12); lan.addSubnet('192.168.0.0', 16);
lan.addSubnet('fc00::', 7, 'ipv6'); lan.addSubnet('fe80::', 10, 'ipv6');

export function remoteAllowed(addr: string | undefined, cfg: Pick<Config, 'ALLOW_LAN_BIND' | 'remoteAccess'>): boolean {
  if (!addr) return false;
  const ip = addr.replace(/^::ffff:/i, '').replace(/%.*$/, '');
  const type = net.isIPv6(ip) ? 'ipv6' : 'ipv4';
  if (loopback.check(ip, type)) return true;
  if (!cfg.ALLOW_LAN_BIND) return false;
  return tailscale.check(ip, type) || (cfg.remoteAccess === 'lan' && lan.check(ip, type));
}

/** Blocks other websites from reaching the studio through your browser, DNS rebinding included. */
export function sameSite(req: IncomingMessage): boolean {
  const host = req.headers.host ?? '';
  let name: string;
  try { name = new URL(`http://${host}`).hostname.replace(/^\[|\]$/g, ''); } catch { return false; }
  // An attacker's domain always has a dot; IPs, bare machine names, *.localhost, *.local and Tailscale names are ours.
  if (!(net.isIP(name) || !name.includes('.') || /\.(ts\.net|local|localhost)$/i.test(name))) return false;
  const origin = req.headers.origin;
  if (origin) { try { if (new URL(origin).host !== new URL(`http://${host}`).host) return false; } catch { return false; } }
  const site = req.headers['sec-fetch-site'];
  return !(site === 'cross-site' || site === 'same-site');
}

export class PinLock {
  private sessions = new Set<string>();
  private fails = new Map<string, { count: number; until: number }>();
  private pin: () => string;
  constructor(pin: () => string) { this.pin = pin; }
  get required() { return this.pin() !== ''; }

  private token(req: IncomingMessage) { return /(?:^|;\s*)studio_session=([a-f0-9]+)/.exec(req.headers.cookie ?? '')?.[1]; }
  unlocked(req: IncomingMessage) { const t = this.token(req); return !this.required || (!!t && this.sessions.has(t)); }

  /** Returns a session token, or the reason the PIN was refused. */
  tryPin(pin: string, addr: string): { token: string } | { error: string } {
    const f = this.fails.get(addr);
    if (f && f.until > Date.now()) return { error: `Too many tries. Wait ${Math.ceil((f.until - Date.now()) / 1000)} seconds.` };
    const hash = (s: string) => createHash('sha256').update(s).digest();
    if (!timingSafeEqual(hash(pin), hash(this.pin()))) {
      const count = (f?.count ?? 0) + 1;
      this.fails.set(addr, { count, until: count >= 5 ? Date.now() + 60_000 * 2 ** Math.min(count - 5, 6) : 0 });
      return { error: 'That PIN is not right.' };
    }
    this.fails.delete(addr);
    const token = randomBytes(32).toString('hex');
    this.sessions.add(token);
    return { token };
  }
}
