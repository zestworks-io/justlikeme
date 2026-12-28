import { chmodSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppUpdates } from './appupdate.js';
import { acquireLock } from './apply/lock.js';
import { readConfig } from './config.js';
import { Core } from './core.js';
import { openDb } from './db.js';
import { reapLeftoverGroups } from './exec.js';
import { ensureJlmHome, jlmHome } from './paths.js';
import { PlaybookStore } from './playbooks/store.js';
import { settleLeftoverRuns } from './runs.js';
import { startServer } from './server.js';
import { pruneRuleEvidence } from './evidence.js';

export interface DaemonInfo {
  pid: number;
  port: number;
  token: string;
  /** Its version, and what runs it: the desktop app, or `jlm` in the background (`jlm ui`) or in a terminal. `jlm upgrade` goes by these. */
  version?: string;
  by?: 'app' | 'background' | 'terminal';
}

function daemonFile(): string {
  return join(jlmHome(), 'daemon.json');
}

export function readDaemonInfo(): DaemonInfo | null {
  try {
    return JSON.parse(readFileSync(daemonFile(), 'utf8'));
  } catch {
    return null;
  }
}

/** Whether a process is there (one of another user's counts). */
export function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** True when another daemon answers on the recorded port. */
export async function runningDaemon(timeoutMs = 2000): Promise<DaemonInfo | null> {
  const info = readDaemonInfo();
  if (!info || !alive(info.pid)) return null;
  try {
    const r = await fetch(`http://127.0.0.1:${info.port}/api/config`, { headers: { 'x-jlm-token': info.token }, signal: AbortSignal.timeout(timeoutMs) });
    return r.ok ? info : null;
  } catch {
    return null;
  }
}

type DaemonOptions = { port?: number; uiDir?: string; tickMs?: number; appUpdates?: AppUpdates } & Pick<DaemonInfo, 'version' | 'by'>;

/** How long a service that is busy (its process is there) gets to answer before another one takes its place. */
const BUSY_MS = 6_000;
/** How long to wait for another service that is starting. */
const START_WAIT_MS = 6_000;
/**
 * How long quitting waits for a run to record how it ended. Less than the desktop app waits for the service
 * (SIDECAR_STOP_WAIT, main.rs); a run that takes longer is marked interrupted at the next start.
 */
const SETTLE_MS = 4_000;

/** Starts the service. Two starting at once (the app and `jlm ui`) take turns, so the second finds the first running. */
export async function startDaemon(opts: DaemonOptions = {}) {
  ensureJlmHome();
  const lock = join(jlmHome(), 'daemon.lock');
  let mine: string;
  try {
    mine = acquireLock(lock, START_WAIT_MS);
  } catch (e) {
    if (!/another apply is running/.test((e as Error).message)) throw e;
    throw new Error('JustLikeMe is already running: it is just starting. Try again in a moment');
  }
  try {
    return await startLocked(opts);
  } finally {
    try {
      if (readFileSync(lock, 'utf8') === mine) rmSync(lock);
    } catch {
      /* gone already */
    }
  }
}

async function startLocked(opts: DaemonOptions) {
  const running = await runningDaemon(BUSY_MS);
  // "already running": the sidecar looks for these words.
  if (running) throw new Error(`JustLikeMe is already running on port ${running.port} (jlm ui opens it)`);
  // Agent process trees a crashed daemon left running are killed before anything new starts.
  reapLeftoverGroups();
  const db = openDb();
  settleLeftoverRuns(db);
  const store = new PlaybookStore(db);
  const { config, problem } = readConfig();
  const core = new Core({ db, store, config, configProblem: problem, persistConfig: true });
  // Suggestions that restate an accepted rule left by an older version (or before a rule was accepted) go into it.
  // Each on its own: one failing never keeps the other, or the daemon, from starting.
  try {
    core.attachCovered();
  } catch {
    /* tried again after the next learning run */
  }
  try {
    pruneRuleEvidence(db);
  } catch {
    /* tried again at the next start */
  }
  const server = await startServer(core, { port: opts.port, uiDir: opts.uiDir, appUpdates: opts.appUpdates });
  const info: DaemonInfo = { pid: process.pid, port: server.port, token: server.token, version: opts.version, by: opts.by };
  writeFileSync(daemonFile(), JSON.stringify(info), { mode: 0o600 });
  if (process.platform !== 'win32') chmodSync(daemonFile(), 0o600);

  const tickMs = opts.tickMs ?? 60_000;
  const tick = () => void core.tick().catch((e: Error) => stopping || console.warn(`background work failed: ${e.message}`));
  const timer = tickMs > 0 ? setInterval(tick, tickMs) : undefined;
  // stop() is idempotent (stdin 'end' and 'close' both trigger it); a second signal does not wait for it (see quit.ts).
  let stopping: Promise<void> | undefined;
  if (tickMs > 0) tick();
  const stop = (): Promise<void> => (stopping ??= stopNow());
  const ours = () => {
    const cur = readDaemonInfo();
    return cur?.pid === process.pid && cur.port === server.port && existsSync(daemonFile());
  };
  const stopNow = async () => {
    if (timer) clearInterval(timer);
    // Abort every model run; every agent runs in its own process group, killed by the exit hook if still alive.
    core.shutdown();
    await Promise.all([core.settled(SETTLE_MS), server.close()]);
    if (ours()) rmSync(daemonFile());
    db.close();
  };
  /** Forced quit: removes our daemon.json synchronously. */
  const cleanupSync = () => {
    if (ours()) rmSync(daemonFile(), { force: true });
  };
  return { ...info, core, stop, cleanupSync };
}
