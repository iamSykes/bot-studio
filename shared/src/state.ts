// What the server sends to the dashboard.
import type { Approval, Clip, Decision, Finding, Heartbeat, Review, Run } from './protocol.ts';

export interface LogLine { n: number; text: string }

/** A change of status. 'off' means the studio was closed, so nothing is known. */
export interface LaneStep { status: Heartbeat['status'] | 'off'; at: number }

export interface BotState extends Heartbeat {
  lane: LaneStep[];
  stale: boolean;
  paused: boolean;
}
export interface RunState extends Run { overdue: boolean }
export interface FindingState extends Finding { run_id: string }
export type ReviewState = Review & { approval: Approval | null; pending: boolean };
export interface ClipState extends Clip { path: string; has_times: boolean }
export interface FileEntry { path: string; mtime: number; size: number }
export interface Issue { file: string; message: string }

export type CaptureMethod = 'gfxcapture' | 'ddagrab' | 'gdigrab';
export interface WindowInfo {
  hwnd: string; title: string; process: string;
  x: number; y: number; width: number; height: number; monitor: number;
  minimized: boolean; suggested: boolean;
}
export interface CaptureState {
  target: { hwnd: string; title: string; process: string } | null;
  /** Picked by a person. Otherwise the studio follows the project's own window. */
  manual: boolean;
  method: CaptureMethod | null;
  live: boolean;
  fps: number;
  recording: { file: string; run_id: string | null; started_at: string; auto: boolean } | null;
  error: string | null;
}

export interface ProjectState {
  /** The project's rules already tell bots to report here. */
  has_rule: boolean;
  /** Project files changed since the studio started, newest first. */
  activity: { path: string; at: number }[];
  id: string; name: string; kind: string; path: string;
  available: boolean;
  watchdog_seconds: number;
  bots: BotState[];
  runs: RunState[];
  findings: FindingState[];
  reviews: ReviewState[];
  clips: ClipState[];
  screenshots: FileEntry[];
  artifacts: FileEntry[];
  issues: Issue[];
  capture: CaptureState;
}

export interface StudioState {
  projects: ProjectState[];
  ffmpeg: { available: boolean; version: string | null; methods: CaptureMethod[] };
  auto_record: boolean;
  config_error: string | null;
  lan: { enabled: boolean; pin: boolean };
}

export type ServerMessage =
  | { type: 'snapshot'; state: StudioState; logs: Record<string, Record<string, LogLine[]>> }
  | { type: 'studio'; state: Omit<StudioState, 'projects'> }
  | { type: 'project'; project: ProjectState }
  | { type: 'log'; project: string; bot: string; lines: LogLine[]; reset: boolean };

export interface GitInfo { branch: string; commits: { hash: string; at: string; subject: string }[]; changed: string[]; diff: string; truncated: boolean }
export interface SettingsInfo { file: string; editable: boolean; watchdogSeconds: number; staleAfterSeconds: number; autoRecord: boolean; remoteAccess: 'off' | 'tailscale' | 'lan'; pin: boolean; projects: { id: string; name: string; kind: string; path: string }[] }
export interface StudioAlert { kind: 'review' | 'critical' | 'watchdog' | 'error'; project: string; title: string; body: string }

export interface HistoryEvent { id: number; ts: string; type: string; bot_id: string | null; message: string }
export interface HistoryDecision { id: number; task_id: string; revision: number; bot_id: string; title: string; decision: Decision; comment: string; decided_at: string }
export interface HistoryRun { run_id: string; bot_id: string; kind: string; title: string; status: string; started_at: string; ended_at: string | null; critical: number; warning: number; info: number }
export interface History { events: HistoryEvent[]; decisions: HistoryDecision[]; runs: HistoryRun[] }
