import type { BotState, ClipState, FindingState, ProjectState } from '@studio/shared/state';

export function duration(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000)), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60);
  const two = (n: number) => String(n).padStart(2, '0');
  return h ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}
export const clockTime = (iso: string | number) => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
export const dateTime = (iso: string) => new Date(iso).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export const ROLE: Record<BotState['role'], string> = {
  ideas: 'Ideas', qa: 'QA tester', exploit: 'Exploit tester', balance: 'Balance', art_review: 'Art review',
  asset_builder: 'Asset builder', animation: 'Animation', research: 'Research', other: 'Bot',
};
const FIVE_HOURS = 5 * 3600_000;

export function limitWindow(b: BotState) {
  if (!b.rate_limit) return null;
  const start = Date.parse(b.rate_limit.window_started_at);
  const reset = b.rate_limit.resets_at ? Date.parse(b.rate_limit.resets_at) : start + FIVE_HOURS;
  return { start, reset, resume: b.rate_limit.resume_at ? Date.parse(b.rate_limit.resume_at) : reset };
}
export const resumeQueue = (p: ProjectState) => p.bots.flatMap((bot) => { const w = limitWindow(bot); return bot.status === 'rate_limited' && w ? [{ bot, ...w }] : []; }).sort((a, b) => a.resume - b.resume);

/** The clip that shows this moment, and where in it. */
export function clipAt(p: ProjectState, ts: string, runId: string): { clip: ClipState; at: number } | null {
  const t = Date.parse(ts);
  const hits = p.clips.filter((c) => c.has_times && t >= Date.parse(c.started_at) - 1000 && t <= Date.parse(c.ended_at) + 1000);
  const clip = hits.find((c) => c.run_id === runId) ?? hits[0];
  return clip ? { clip, at: Math.max(0, (t - Date.parse(clip.started_at)) / 1000) } : null;
}
export const clipFor = (p: ProjectState, f: FindingState) => clipAt(p, f.ts, f.run_id);
export const botName = (p: ProjectState, id: string) => p.bots.find((b) => b.bot_id === id)?.name ?? id;
