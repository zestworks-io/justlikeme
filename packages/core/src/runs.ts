import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { likeEscape, type Db } from './db.js';
import { jlmHome } from './paths.js';
import type { Learned } from './distill/learned.js';
import type { Learner, Usage } from './runner/run.js';

import type { RunUsage } from './runner/meter.js';

export interface RunRecord {
  id: string;
  task: string;
  startedAt: string;
  endedAt?: string;
  status: 'running' | 'done' | 'failed' | 'paused';
  agent?: Learner;
  output?: string;
  usage?: Usage;
  error?: string;
  /** Set just before the model is invoked; runs without it never consumed model quota. */
  agentCalled?: boolean;
  /** Started by the user from the app (Run now, Rebuild), not by the schedule. */
  manual?: boolean;
  /** Learning runs: what the model calls used, in total and per model. */
  modelUsage?: RunUsage;
  /** Learning runs: the rules, contradictions and playbooks it found, and the rules it found more quotes for. */
  learned?: Learned;
}

/** The run's folder under JLM_HOME (records, outputs, logs). Only for runs that exist (ids JustLikeMe made). */
function runDir(id: string): string {
  return join(jlmHome(), 'runs', id);
}

function persist(db: Db, r: RunRecord): void {
  db.prepare(
    `INSERT INTO runs (id, task, started_at, status, record) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET status = excluded.status, record = excluded.record`,
  ).run(r.id, r.task, r.startedAt, r.status, JSON.stringify(r));
  const dir = runDir(r.id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'record.json'), JSON.stringify(r, null, 2));
  if (r.output !== undefined) writeFileSync(join(dir, 'output.md'), r.output);
}

export function startRun(db: Db, task: string, init: Partial<RunRecord> = {}): RunRecord {
  const now = new Date();
  const r: RunRecord = {
    id: `${now.toISOString().replace(/[:.]/g, '-')}-${task}-${randomUUID().slice(0, 6)}`,
    task,
    startedAt: now.toISOString(),
    status: 'running',
    ...init,
  };
  persist(db, r);
  return r;
}

/** A run record for a job that made no run of its own (scan); not stored. */
export function syntheticRun(at: Date, task: string, output: string, id = ''): RunRecord {
  return { id, task, startedAt: at.toISOString(), status: 'done', output };
}

export function finishRun(db: Db, id: string, patch: Partial<RunRecord>): RunRecord {
  const cur = getRun(db, id);
  if (!cur) throw new Error(`unknown run ${id}`);
  const r: RunRecord = { ...cur, endedAt: new Date().toISOString(), ...patch };
  persist(db, r);
  return r;
}

/** A learning run while it goes on: what its model calls used so far, so a quit or crash loses none of it. */
export function saveUsage(db: Db, id: string, modelUsage: RunUsage): void {
  const cur = getRun(db, id);
  if (cur) persist(db, { ...cur, agentCalled: true, modelUsage });
}

/** What ends a run that was still going when JustLikeMe quit. */
export const INTERRUPTED = 'Interrupted — JustLikeMe was closed';

/** Runs an earlier service left as running (it was killed, or did not have the time to record their end). */
export function settleLeftoverRuns(db: Db): void {
  for (const { record } of db.prepare("SELECT record FROM runs WHERE status = 'running'").all() as { record: string }[])
    // When it stopped is not known, so no end time is made up.
    persist(db, { ...(JSON.parse(record) as RunRecord), status: 'failed', error: INTERRUPTED });
}

export function getRun(db: Db, id: string): RunRecord | undefined {
  const row = db.prepare('SELECT record FROM runs WHERE id = ?').get(id) as { record: string } | undefined;
  return row ? JSON.parse(row.record) : undefined;
}

/**
 * A learning check that did not need the model: the schedule found nothing worth learning from. Activity hides these
 * by default (there is one an hour).
 */
const QUIET_SQL = `(task = 'learn' AND status = 'done' AND COALESCE(json_extract(record, '$.agentCalled'), 0) = 0 AND COALESCE(json_extract(record, '$.manual'), 0) = 0)`;

export interface RunFilter {
  /** Only runs that started before this time (the next page). */
  before?: string;
  /** Only failed runs. */
  failed?: boolean;
  /** Leave out learning checks that did not need the model. */
  hideQuiet?: boolean;
  /** Words to find, case-insensitive, in a run's name, error, output and the rules it learned. */
  q?: string;
}

/** The text of a run that search looks in. */
const SEARCH_SQL = `lower(${[
  ...['$.task', '$.error', '$.output'].map((p) => `COALESCE(json_extract(record, '${p}'), '')`),
  ...['$.learned.new', '$.learned.more'].map((p) => `COALESCE((SELECT group_concat(json_extract(value, '$.text'), ' ') FROM json_each(record, '${p}')), '')`),
].join(" || ' ' || ")})`;

/** Newest runs first. `task` matches exactly, or as a prefix when it ends with `*`. */
export function listRuns(db: Db, limit = 50, task?: string, filter: RunFilter = {}): RunRecord[] {
  const where: string[] = [];
  const args: (string | number)[] = [];
  const prefix = task?.endsWith('*') ? task.slice(0, -1) : undefined;
  if (prefix !== undefined) {
    where.push('substr(task, 1, ?) = ?');
    args.push(prefix.length, prefix);
  } else if (task) {
    where.push('task = ?');
    args.push(task);
  }
  if (filter.before) {
    where.push('started_at < ?');
    args.push(filter.before);
  }
  if (filter.failed) where.push("status = 'failed'");
  if (filter.hideQuiet) where.push(`NOT ${QUIET_SQL}`);
  // Every word must appear; % and _ are matched as typed.
  for (const word of filter.q?.toLowerCase().split(/\s+/).filter(Boolean) ?? []) {
    where.push(`${SEARCH_SQL} LIKE ? ESCAPE '\\'`);
    args.push(`%${likeEscape(word)}%`);
  }
  const rows = db
    .prepare(`SELECT record FROM runs ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY started_at DESC LIMIT ?`)
    .all(...args, limit) as { record: string }[];
  return rows.map((r) => JSON.parse(r.record));
}

/** Input + output tokens a run used: from its model calls, else what its agent reported. */
function runTokens(r: RunRecord): number {
  const u = r.modelUsage?.calls ? r.modelUsage : r.usage;
  return (u?.inputTokens ?? 0) + (u?.outputTokens ?? 0);
}

export interface RunSummary {
  since: string;
  runs: number;
  failed: number;
  /** Learning checks that did not need the model. */
  quiet: number;
  /** Input + output tokens the runs used (prompt-cache reads and writes left out). */
  tokens: number;
  /** New rules learning found, by local day (YYYY-MM-DD); days that found none are left out. */
  found: Record<string, number>;
  /** Every task that has runs (all time), newest first. */
  tasks: { task: string }[];
}

/** What ran since `since`: how many runs, failures, quiet checks and tokens; and which tasks have runs. */
export function runSummary(db: Db, since: string): RunSummary {
  const rows = db.prepare(`SELECT status, record, ${QUIET_SQL} AS quiet FROM runs WHERE started_at >= ?`).all(since) as { status: string; record: string; quiet: number }[];
  let tokens = 0;
  const found: Record<string, number> = {};
  for (const r of rows) {
    const run = JSON.parse(r.record) as RunRecord;
    tokens += runTokens(run);
    const n = run.learned?.new.length ?? 0;
    const at = new Date(run.startedAt);
    const day = [at.getFullYear(), at.getMonth() + 1, at.getDate()].map((x) => String(x).padStart(2, '0')).join('-');
    if (n) found[day] = (found[day] ?? 0) + n;
  }
  const tasks = (db.prepare(`SELECT task, MAX(started_at) AS last FROM runs GROUP BY task ORDER BY last DESC`).all() as { task: string }[]).map((t) => ({ task: t.task }));
  return {
    since,
    runs: rows.length,
    failed: rows.filter((r) => r.status === 'failed').length,
    quiet: rows.filter((r) => r.quiet).length,
    tokens,
    found,
    tasks,
  };
}

/**
 * After something is left out: runs forget what they learned that is no longer there (its suggestion was deleted, as
 * what was said there is), in the database and in the run's folder.
 */
export function forgetLearned(db: Db, kept: ReadonlySet<string>): void {
  const rows = db.prepare("SELECT record FROM runs WHERE json_extract(record, '$.learned') IS NOT NULL").all() as { record: string }[];
  for (const row of rows) {
    const r = JSON.parse(row.record) as RunRecord;
    const was = r.learned!;
    const has = (x: { id: string }) => kept.has(x.id);
    const learned: Learned = {
      new: was.new.filter(has),
      more: was.more.filter(has),
      ...(was.clashes ? { clashes: was.clashes.filter((c) => has(c) && kept.has(c.againstId)) } : {}),
      ...(was.playbooks ? { playbooks: was.playbooks.filter(has) } : {}),
    };
    if (JSON.stringify(learned) !== JSON.stringify(was)) persist(db, { ...r, learned });
  }
}

/** What learning used since a time, as the agents estimate it (see config monthlyBudgetUsd). */
export interface Spending {
  since: string;
  usd: number;
  /** Runs that called the model and gave no cost (Codex): not in `usd`. */
  unpriced: number;
}

/** The estimated cost of the runs started since `since` (a run in progress is added once it finishes). */
export function spentSince(db: Db, since: string): Spending {
  const rows = db.prepare('SELECT record FROM runs WHERE started_at >= ?').all(since) as { record: string }[];
  let usd = 0;
  let unpriced = 0;
  for (const row of rows) {
    const r = JSON.parse(row.record) as RunRecord;
    const cost = r.modelUsage?.calls ? r.modelUsage.costUsd : r.usage?.costUsd;
    if (cost !== undefined) usd += cost;
    else if (r.modelUsage?.calls) unpriced++;
  }
  return { since, usd, unpriced };
}

/** Local midnight on the first of `now`'s month: where a monthly budget starts again. */
export function monthStart(now: Date): Date {
  return new Date(now.getFullYear(), now.getMonth(), 1);
}

/** A run folder's start time, from its name (`2026-11-24T06-01-24-818Z-learn-12a11c`, startRun's ids). */
function folderTime(name: string): number | undefined {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z-/.exec(name);
  return m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : undefined;
}

/**
 * Activity older than `days` is deleted: its records and its folders (logs, outputs), and folders of runs an older
 * version kept that have no record any more. This month's runs always stay, as the monthly spending and budget are
 * counted from them. `days` 0: nothing is deleted. Returns how many runs went.
 */
export function pruneRuns(db: Db, days: number, now: Date): number {
  if (days <= 0) return 0;
  const cutoff = new Date(Math.min(now.getTime() - days * 86_400_000, monthStart(now).getTime()));
  // A run still marked running from before the cutoff (at least a month back) is one a crash or quit left behind.
  const old = db.prepare('SELECT id FROM runs WHERE started_at < ?').all(cutoff.toISOString()) as { id: string }[];
  const del = db.prepare('DELETE FROM runs WHERE id = ?');
  /** A folder that cannot go now (in use on Windows) is left for the next clean-up, which finds it by its name. */
  const remove = (dir: string) => {
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      /* retried next time */
    }
  };
  for (const { id } of old) {
    del.run(id);
    remove(runDir(id));
  }
  const root = join(jlmHome(), 'runs');
  if (existsSync(root)) {
    const kept = db.prepare('SELECT 1 FROM runs WHERE id = ?');
    for (const name of readdirSync(root)) {
      const at = folderTime(name);
      if (at !== undefined && at < cutoff.getTime() && !kept.get(name)) remove(join(root, name));
    }
  }
  return old.length;
}
