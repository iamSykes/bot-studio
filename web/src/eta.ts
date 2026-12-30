import type { ChatState } from '@studio/shared/state';

const MIN = 60_000;

/** Working time left on a checklist. Nothing is asked of Claude.
 *  Checked against 123 finished checklists of the user's own chats, 2026-12-22 to 30: the steps still to do and the time
 *  already worked foretell the rest best. How long an average step takes said almost nothing, as steps differ too much.
 *  `rough` is true once the current step has outlasted the estimate. The number then no longer counts down. */
export function timeLeft(c: Pick<ChatState, 'steps' | 'since'>, now: number): { ms: number; rough: boolean } | null {
  const current = c.steps.find((s) => s.status === 'in_progress');
  const todo = c.steps.filter((s) => s.status !== 'completed' && s !== current).length + (current ? 0.4 : 0);
  if (!todo) return null;
  const before = c.steps.reduce((n, s) => n + (s.status === 'completed' ? (s.ms ?? 0) : 0), 0);
  const spent = current ? (current.ms ?? 0) + (c.since !== null ? Math.max(0, now - c.since) : 0) : 0;
  const guess = (worked: number) => 1.3 * todo ** 1.15 * (worked / MIN + 1.8) ** 0.55 * MIN;
  const planned = guess(before) - spent, least = 0.6 * guess(before + spent);
  return planned > least ? { ms: planned, rough: false } : { ms: least, rough: true };
}
