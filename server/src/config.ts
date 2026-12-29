import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ID_PATTERN } from '@studio/shared/protocol';
import { readText, writeJsonAtomic } from './files.ts';

/** Where the web files, protocol and scripts are. The desktop app sets it, because its code is bundled elsewhere. */
export const ROOT = process.env.STUDIO_APP_DIR ?? path.resolve(import.meta.dirname, '../..');

export const DEFAULT_FILES = ['brief.md', 'script.json', 'asset_registry.json', 'BUILD_STATE.md', 'KNOWN_ISSUES.md', 'DECISIONS.md', 'CLAUDE.md', 'AGENTS.md', 'README.md', 'docs/BUILD_STATE.md', 'docs/KNOWN_ISSUES.md', 'docs/DECISIONS.md', 'docs/PLAN.md'];

const Project = z.object({
  id: z.string().regex(ID_PATTERN),
  name: z.string().min(1),
  kind: z.string().default('other'),
  path: z.string().min(1),
  watchdogSeconds: z.number().positive().optional(),
  artifacts: z.array(z.string()).default(DEFAULT_FILES),
  screenshots: z.array(z.string()).default(['shots', 'screenshots']),
});
const ConfigFile = z.object({
  port: z.number().int().min(0).max(65535).default(4780),
  ALLOW_LAN_BIND: z.boolean().default(false),
  remoteAccess: z.enum(['tailscale', 'lan']).default('tailscale'),
  phoneAccess: z.boolean().default(false),
  pin: z.string().regex(/^(\d{4,12})?$/, 'must be 4 to 12 digits, or empty').default(''),
  watchdogSeconds: z.number().positive().default(300),
  staleAfterSeconds: z.number().positive().default(600),
  autoRecord: z.boolean().default(true),
  maxClipSeconds: z.number().positive().default(1800),
  ffmpegPath: z.string().default(''),
  projects: z.array(Project).default([]),
}).refine((c) => new Set(c.projects.map((p) => p.id.toLowerCase())).size === c.projects.length, 'two projects share the same id');

export type ProjectConfig = z.infer<typeof Project>;
export type Config = z.infer<typeof ConfigFile>;

export type Settings = Partial<Pick<Config, 'watchdogSeconds' | 'staleAfterSeconds' | 'autoRecord' | 'phoneAccess'>>;

/** Edits the file on disk, keeping everything the change does not touch. */
export function editConfig(file: string, change: (raw: { projects: { id: string; name: string; path: string; kind?: string }[] } & Settings) => void) {
  const raw = JSON.parse(readText(file)) as Parameters<typeof change>[0];
  raw.projects ??= [];
  change(raw);
  ConfigFile.parse(raw);
  writeJsonAtomic(file, raw);
}

export function detectKind(dir: string): string {
  const names = fs.readdirSync(dir);
  if (names.some((n) => /\.rbxlx?$/i.test(n) || n === 'default.project.json')) return 'roblox';
  if (names.includes('gradle.properties') || names.includes('pack.toml')) return 'minecraft';
  if (names.some((n) => /\.blend$/i.test(n) || n === 'PIPELINE_STATE.json')) return 'blender';
  return 'other';
}

export function describeError(e: unknown): string {
  if (e instanceof z.ZodError) return e.issues.map((i) => `${i.path.join('.') || 'file'}: ${i.message}`).join('; ');
  return e instanceof Error ? e.message : String(e);
}

export function loadConfig(file: string): Config {
  if (!fs.existsSync(file)) writeJsonAtomic(file, { port: 4780, ALLOW_LAN_BIND: false, remoteAccess: 'tailscale', pin: '', watchdogSeconds: 300, staleAfterSeconds: 600, autoRecord: true, projects: [] });
  const cfg = ConfigFile.parse(JSON.parse(readText(file)));
  const env = process.env;
  if (env.ALLOW_LAN_BIND) cfg.ALLOW_LAN_BIND = env.ALLOW_LAN_BIND.toLowerCase() === 'true';
  if (env.STUDIO_PIN) cfg.pin = z.string().regex(/^\d{4,12}$/, 'STUDIO_PIN must be 4 to 12 digits').parse(env.STUDIO_PIN);
  const base = path.dirname(path.resolve(file));
  for (const p of cfg.projects) p.path = path.resolve(base, p.path);
  return cfg;
}

export const configPath = () => path.resolve(process.env.STUDIO_CONFIG ?? path.join(ROOT, 'studio.config.json'));
