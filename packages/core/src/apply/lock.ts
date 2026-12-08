/**
 * One apply, undo or uninstall at a time on this computer. In this process a flag (the work is synchronous, so only a
 * re-entrant call could overlap); across processes (`jlm` and the daemon) a lock file in the apply folder, made
 * exclusively, holding the owner's pid, when it was taken and a random tag. A lock is stale when its pid is gone or it
 * is older than STALE_MS (the pid may since belong to another process); a stale lock is taken over under a second,
 * short-lived lock file, so two waiters never both take it.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, statSync, unlinkSync, writeSync } from 'node:fs';
import { join } from 'node:path';
import { ensureJlmHome, jlmHome } from '../paths.js';

/** The folder apply manifests live in (one folder per apply) and the lock file sits in. */
export const applyRoot = (): string => join(jlmHome(), 'apply');
export const LOCK_FILE = 'apply.lock';

/** How long a second apply waits for the first before giving up. */
const WAIT_MS = 10_000;
/** A lock file with no readable content yet (its owner is between create and write) counts as stale after this long. */
const BLANK_STALE_MS = 5_000;
/**
 * A lock older than this is stale whatever its pid says. Applies, undos and uninstalls are synchronous file writes over
 * a few dozen targets (well under a second; a waiter gives up after WAIT_MS): two minutes is far past any real one.
 */
export const STALE_MS = 2 * 60_000;
/** The takeover guard is held for a read and an unlink; one older than this was left by a crash. */
const GUARD_STALE_MS = 5_000;

let held = false;

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

const readOr = (file: string): string | undefined => {
  try {
    return readFileSync(file, 'utf8');
  } catch {
    return undefined;
  }
};

/** A lock file's content: `<pid> <taken at, ms> <tag>`; older locks hold the pid alone. */
function parse(text: string | undefined): { pid?: number; at?: number } {
  const [p, a] = (text ?? '').trim().split(/\s+/);
  const pid = Number(p);
  const at = Number(a);
  return { pid: Number.isInteger(pid) && pid > 0 ? pid : undefined, at: Number.isFinite(at) && at > 0 ? at : undefined };
}

const ageOf = (file: string, at: number | undefined): number | undefined => {
  if (at !== undefined) return Date.now() - at;
  try {
    return Date.now() - statSync(file).mtimeMs;
  } catch {
    return undefined; // gone meanwhile
  }
};

/** Whether the lock with content `text` is left over. Undefined: the file went away meanwhile. */
function isStale(file: string, text: string | undefined): boolean | undefined {
  const { pid, at } = parse(text);
  const age = ageOf(file, at);
  if (age === undefined) return undefined;
  if (pid === undefined) return age > BLANK_STALE_MS;
  // This process's own pid can only be left over (held is false here).
  return pid === process.pid || !alive(pid) || age > STALE_MS;
}

function create(file: string, text: string): boolean {
  try {
    const fd = openSync(file, 'wx');
    try {
      writeSync(fd, text);
    } finally {
      closeSync(fd);
    }
    return true;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return false;
  }
}

/** Test hooks: called between reading a stale lock and taking it over. */
export interface LockHooks {
  beforeTakeover?: () => void;
}

/**
 * Removes the stale lock whose content was `seen`, unless it changed meanwhile (another waiter took it over and holds
 * it now). Done under a guard file, so the check and the unlink are one step for every waiter.
 */
function takeOver(file: string, seen: string | undefined): void {
  const guard = `${file}.takeover`;
  if (!create(guard, String(process.pid))) {
    const age = ageOf(guard, undefined);
    if (age !== undefined && age > GUARD_STALE_MS)
      try {
        unlinkSync(guard);
      } catch {
        /* removed by another waiter */
      }
    sleep(10);
    return; // another waiter is taking it over: try again
  }
  try {
    if (readOr(file) === seen)
      try {
        unlinkSync(file);
      } catch {
        /* gone meanwhile */
      }
  } finally {
    try {
      unlinkSync(guard);
    } catch {
      /* best effort */
    }
  }
}

/** Takes the lock file, waiting up to `waitMs`; the content written (to release only our own lock). */
export function acquireLock(file: string, waitMs: number, hooks: LockHooks = {}): string {
  const until = Date.now() + waitMs;
  const mine = `${process.pid} ${Date.now()} ${randomUUID()}`;
  for (;;) {
    if (create(file, mine)) return mine;
    const seen = readOr(file);
    const stale = isStale(file, seen);
    if (stale === undefined) continue; // gone meanwhile: try again
    if (stale) {
      hooks.beforeTakeover?.();
      takeOver(file, seen);
      continue;
    }
    const { pid } = parse(seen);
    if (Date.now() >= until) throw new Error(`another apply is running${pid ? ` (pid ${pid})` : ''}; try again when it is done`);
    sleep(50);
  }
}

/** Runs `fn` holding the apply lock; throws when another apply in this or another process holds it past the wait. */
export function withApplyLock<T>(fn: () => T, o: { waitMs?: number } = {}): T {
  if (held) throw new Error('another apply is running in this process');
  // The data folder is made (and marked as JustLikeMe's) if this is the first thing written to it.
  if (!existsSync(jlmHome())) ensureJlmHome();
  const root = applyRoot();
  mkdirSync(root, { recursive: true });
  const file = join(root, LOCK_FILE);
  const mine = acquireLock(file, o.waitMs ?? WAIT_MS);
  held = true;
  try {
    return fn();
  } finally {
    held = false;
    if (readOr(file) === mine)
      try {
        unlinkSync(file);
      } catch {
        /* removed with the data folder (uninstall) */
      }
  }
}
