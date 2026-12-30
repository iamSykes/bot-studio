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
/** One letter for each test: p passed, x failed, r running, w waiting. Names only where they matter, to keep messages small. */
export interface Tests { marks: string; now: string[]; failed: { name: string; at: string | null; detail?: string; picture?: string }[] }
export interface RunState extends Run { overdue: boolean; tests: Tests }
/** Tests that a Claude chat runs by itself. */
export interface ChatRun { id: string; title: string; status: Run['status']; started_at: string; ended_at: string | null; tests: Tests }
export interface FindingState extends Finding { run_id: string }
export type ReviewState = Review & { approval: Approval | null; pending: boolean };
export interface ClipState extends Clip { path: string; has_times: boolean }
export interface FileEntry { path: string; mtime: number; size: number }
export interface Issue { file: string; message: string }

export type CaptureMethod = 'gfxcapture' | 'ddagrab' | 'gdigrab';
/** One open window of a project. */
export interface CaptureState {
  id: string;
  title: string;
  /** The folder inside the project that the game runs from, to tell several windows apart. */
  place: string;
  method: CaptureMethod;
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
  /** Newest finished videos that the project made, such as animation previews. */
  previews: FileEntry[];
  artifacts: FileEntry[];
  issues: Issue[];
  windows: CaptureState[];
}

/** A Claude Code chat, in a connected project or not. */
export interface ChatState {
  id: string; title: string; project: string | null;
  status: Heartbeat['status'];
  task: string;
  /** `ms` is the time Claude has worked on a step, without the time it waited for you. */
  steps: { text: string; status: string; ms?: number }[];
  /** While it works: when the current step's `ms` was last added up. */
  since: number | null;
  recent: { at: string; text: string }[];
  runs: ChatRun[];
  /** The newest thing Claude wrote. */
  said: string;
  began: string; updated_at: string;
}

export interface StudioState {
  chats: ChatState[];
  projects: ProjectState[];
  ffmpeg: { available: boolean; version: string | null; methods: CaptureMethod[] };
  auto_record: boolean;
  config_error: string | null;
  lan: { enabled: boolean };
}

/** All that a device learns before it has signed in. `file` is only told on the PC itself. */
export interface SessionInfo { app: string; locked: boolean; account: boolean; local: boolean; page: string; file?: string }

export type ServerMessage =
  | { type: 'snapshot'; page: string; state: StudioState; logs: Record<string, Record<string, LogLine[]>> }
  | { type: 'studio'; state: Omit<StudioState, 'projects' | 'chats'> }
  | { type: 'chats'; chats: ChatState[] }
  | { type: 'project'; project: ProjectState }
  | { type: 'log'; project: string; bot: string; lines: LogLine[]; reset: boolean };

export interface GitInfo { branch: string; commits: { hash: string; at: string; subject: string }[]; changed: string[]; diff: string; truncated: boolean }
export type PhoneState = { state: 'off' | 'starting' } | { state: 'sign_in'; login: string } | { state: 'ready'; address: string } | { state: 'error'; error: string };
export interface SettingsInfo { phone: PhoneState; file: string; editable: boolean; watchdogSeconds: number; staleAfterSeconds: number; autoRecord: boolean; claude: { on: boolean; file: string }; remoteAccess: 'off' | 'tailscale' | 'lan'; account: string; projects: { id: string; name: string; kind: string; path: string }[] }
export interface StudioAlert { kind: 'review' | 'critical' | 'watchdog' | 'error'; project: string; title: string; body: string }

export interface HistoryEvent { id: number; ts: string; type: string; bot_id: string | null; message: string }
export interface HistoryDecision { id: number; task_id: string; revision: number; bot_id: string; title: string; decision: Decision; comment: string; decided_at: string }
export interface HistoryRun { run_id: string; bot_id: string; kind: string; title: string; status: string; started_at: string; ended_at: string | null; critical: number; warning: number; info: number }
export interface History { events: HistoryEvent[]; decisions: HistoryDecision[]; runs: HistoryRun[] }
