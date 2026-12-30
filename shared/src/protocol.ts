// The file formats bots write into .studio/. BOT_PROTOCOL.md documents these; a test keeps the two in step.
import { z } from 'zod';

export const PROTOCOL_VERSION = 1;

/** File-name-safe id: letters, digits, dot, dash, underscore. Never a reserved Windows device name. */
export const ID_PATTERN = /^(?!(?:con|prn|aux|nul|com\d|lpt\d)(?:\.|$))[A-Za-z0-9_][A-Za-z0-9._-]{0,99}$/i;
const id = z.string().regex(ID_PATTERN, 'use letters, digits, dot, dash or underscore (max 100)').refine((s) => !s.endsWith('.'), 'cannot end with a dot');
const time = z.iso.datetime({ offset: true });
const relPath = z.string().min(1).max(500);

/** Ids the Claude Code hook gives to sessions. */
export const isSession = (botId: string) => /^claude-[0-9a-f]{8}$/.test(botId);

export const BOT_ROLES = ['ideas', 'qa', 'exploit', 'balance', 'art_review', 'asset_builder', 'animation', 'research', 'other'] as const;
export const BOT_STATUSES = ['running', 'waiting_approval', 'rate_limited', 'error', 'idle'] as const;
export const RUN_KINDS = ['qa', 'exploit', 'render_shot', 'balance'] as const;
export const RUN_STATUSES = ['running', 'passed', 'failed', 'cancelled'] as const;
export const SEVERITIES = ['critical', 'warning', 'info'] as const;
export const DECISIONS = ['approved', 'changes_requested', 'paused'] as const;

export const Heartbeat = z.object({
  protocol: z.literal(1),
  bot_id: id,
  role: z.enum(BOT_ROLES),
  name: z.string().min(1).max(80),
  status: z.enum(BOT_STATUSES),
  task: z.string().max(400),
  task_started_at: time.optional(),
  updated_at: time,
  waiting_task_id: id.optional(),
  rate_limit: z.object({ window_started_at: time, resets_at: time.optional(), resume_at: time.optional() }).optional(),
});

export const Run = z.object({
  protocol: z.literal(1),
  run_id: id,
  bot_id: id,
  kind: z.enum(RUN_KINDS),
  title: z.string().min(1).max(200),
  status: z.enum(RUN_STATUSES),
  started_at: time,
  ended_at: time.optional(),
  summary: z.string().max(2000).optional(),
  total: z.number().int().positive().max(5000).optional(),
});

/** One line in tests/<run_id>.jsonl. The newest line about a name counts. */
export const Test = z.object({
  name: z.string().min(1).max(200),
  status: z.enum(['waiting', 'running', 'passed', 'failed']),
  ts: time,
  detail: z.string().max(2000).optional(),
  picture: relPath.optional(),
});

export const Finding = z.object({
  id,
  ts: time,
  severity: z.enum(SEVERITIES),
  type: z.enum(['test_result', 'crash', 'clipping', 'exploit', 'balance', 'performance']),
  title: z.string().min(1).max(200),
  detail: z.string().max(4000).optional(),
  bot_id: id,
  log_line: z.number().int().positive().optional(),
  log_match: z.string().min(1).max(300).optional(),
});

const reviewBase = {
  protocol: z.literal(1),
  task_id: id,
  revision: z.number().int().positive(),
  bot_id: id,
  title: z.string().min(1).max(200),
  notes: z.string().max(4000).optional(),
  submitted_at: time,
};
export const Review = z.discriminatedUnion('kind', [
  z.object({ ...reviewBase, kind: z.literal('before_after'), pass: z.enum(['art', 'ui', 'level_theme', 'lighting', 'clipping']), pairs: z.array(z.object({ label: z.string().max(80), before: relPath, after: relPath })).min(1).max(20) }),
  z.object({ ...reviewBase, kind: z.literal('playblast'), video: relPath, fps: z.number().positive().max(240).default(24), shot: z.string().max(80).optional() }),
  z.object({ ...reviewBase, kind: z.literal('general') }),
]);

export const Approval = z.object({
  protocol: z.literal(1),
  task_id: id,
  revision: z.number().int().positive(),
  bot_id: id,
  decision: z.enum(DECISIONS),
  comment: z.string(),
  decided_at: time,
  decided_by: z.literal('human'),
});

export const Control = z.object({
  protocol: z.literal(1),
  bot_id: id,
  action: z.enum(['pause', 'resume']),
  issued_at: time,
});

export const Clip = z.object({
  protocol: z.literal(1),
  file: z.string().min(1).max(200).regex(/^[^\\/]+\.(mp4|webm)$/i, 'must be an .mp4 or .webm file name in the same folder'),
  run_id: id.nullable(),
  title: z.string().max(200),
  started_at: time,
  ended_at: time,
});

export type Heartbeat = z.infer<typeof Heartbeat>;
export type Run = z.infer<typeof Run>;
export type Test = z.infer<typeof Test>;
export type Finding = z.infer<typeof Finding>;
export type Review = z.infer<typeof Review>;
export type Approval = z.infer<typeof Approval>;
export type Control = z.infer<typeof Control>;
export type Clip = z.infer<typeof Clip>;
export type Decision = Approval['decision'];
export type Severity = Finding['severity'];
