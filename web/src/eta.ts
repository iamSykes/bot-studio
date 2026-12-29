import type { ChatState } from '@studio/shared/state';

/** Steps' worth of weight that earlier chats get, before this chat's own pace takes over. */
const PRIOR = 2;

/** Working time left on a checklist, from how long its steps have taken so far. Nothing is asked of Claude.
 *  `late` is true when the last step has outlasted its estimate, so there is no honest number to show. */
export function timeLeft(c: Pick<ChatState, 'steps' | 'since' | 'pace'>, now: number): { ms: number; late: boolean } | null {
  const open = c.steps.filter((s) => s.status !== 'completed');
  if (!open.length) return null;
  const timed = c.steps.filter((s) => s.status === 'completed' && s.ms !== undefined);
  const each = (PRIOR * c.pace + timed.reduce((n, s) => n + s.ms!, 0)) / (PRIOR + timed.length);
  const current = open.find((s) => s.status === 'in_progress');
  if (!current) return { ms: open.length * each, late: false };
  const spent = (current.ms ?? 0) + (c.since !== null ? Math.max(0, now - c.since) : 0);
  // A step that runs over holds the count still. It moves again when the next step starts.
  return { ms: (open.length - 1) * each + Math.max(0, each - spent), late: open.length === 1 && spent >= each };
}
