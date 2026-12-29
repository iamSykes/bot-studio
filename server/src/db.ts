import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { Approval, Run } from '@studio/shared/protocol';
import type { LaneStep, History, HistoryDecision, HistoryEvent, HistoryRun } from '@studio/shared/state';

export class Store {
  private db: Database.Database;
  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new Database(file);
    this.db.pragma('journal_mode = WAL');
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS runs (
        project_id TEXT, run_id TEXT, bot_id TEXT, kind TEXT, title TEXT, status TEXT, started_at TEXT, ended_at TEXT,
        critical INTEGER DEFAULT 0, warning INTEGER DEFAULT 0, info INTEGER DEFAULT 0,
        PRIMARY KEY (project_id, run_id));
      CREATE TABLE IF NOT EXISTS approvals (
        id INTEGER PRIMARY KEY, project_id TEXT, task_id TEXT, revision INTEGER, bot_id TEXT, title TEXT, decision TEXT, comment TEXT, decided_at TEXT);
      CREATE TABLE IF NOT EXISTS telemetry (
        id INTEGER PRIMARY KEY, project_id TEXT, ts TEXT, type TEXT, bot_id TEXT, message TEXT);
      CREATE TABLE IF NOT EXISTS lanes (project_id TEXT, bot_id TEXT, status TEXT, at INTEGER);
      CREATE INDEX IF NOT EXISTS lanes_project ON lanes(project_id, at);
      CREATE INDEX IF NOT EXISTS telemetry_project ON telemetry(project_id, id);
      CREATE INDEX IF NOT EXISTS approvals_project ON approvals(project_id, id);`);
  }
  saveRun(project: string, r: Run, c: { critical: number; warning: number; info: number }) {
    this.db.prepare(`INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(project_id, run_id) DO UPDATE SET bot_id=excluded.bot_id, kind=excluded.kind, title=excluded.title, status=excluded.status,
      started_at=excluded.started_at, ended_at=excluded.ended_at, critical=excluded.critical, warning=excluded.warning, info=excluded.info`)
      .run(project, r.run_id, r.bot_id, r.kind, r.title, r.status, r.started_at, r.ended_at ?? null, c.critical, c.warning, c.info);
  }
  saveApproval(project: string, title: string, a: Approval) {
    this.db.prepare('INSERT INTO approvals (project_id,task_id,revision,bot_id,title,decision,comment,decided_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(project, a.task_id, a.revision, a.bot_id, title, a.decision, a.comment, a.decided_at);
  }
  event(project: string, type: string, message: string, bot: string | null = null) {
    this.db.prepare('INSERT INTO telemetry (project_id,ts,type,bot_id,message) VALUES (?,?,?,?,?)').run(project, new Date().toISOString(), type, bot, message);
  }
  lane(project: string, bot: string, status: string, at: number) { this.db.prepare('INSERT INTO lanes VALUES (?,?,?,?)').run(project, bot, status, at); }
  lanes(project: string, since: number) { return this.db.prepare('SELECT bot_id,status,at FROM lanes WHERE project_id=? AND at>=? ORDER BY at').all(project, since) as { bot_id: string; status: LaneStep['status']; at: number }[]; }
  history(project: string): History {
    return {
      events: this.db.prepare('SELECT id,ts,type,bot_id,message FROM telemetry WHERE project_id=? ORDER BY id DESC LIMIT 100').all(project) as HistoryEvent[],
      decisions: this.db.prepare('SELECT id,task_id,revision,bot_id,title,decision,comment,decided_at FROM approvals WHERE project_id=? ORDER BY id DESC LIMIT 50').all(project) as HistoryDecision[],
      runs: this.db.prepare('SELECT run_id,bot_id,kind,title,status,started_at,ended_at,critical,warning,info FROM runs WHERE project_id=? ORDER BY started_at DESC LIMIT 100').all(project) as HistoryRun[],
    };
  }
  close() { this.db.close(); }
}
