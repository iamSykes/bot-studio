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
