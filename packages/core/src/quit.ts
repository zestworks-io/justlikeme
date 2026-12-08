/** Quit handling shared by `jlm daemon` and the desktop sidecar. */

export interface QuitDeps {
  /** The graceful stop (aborts runs, records their end, closes the server and database). */
  stop: () => Promise<void>;
  exit: (code: number) => void;
  /** Best-effort synchronous cleanup before a forced exit (the next start recovers the rest). */
  cleanupSync?: () => void;
}

/** Exit code of a forced quit (a second signal while the graceful stop is still running). */
export const FORCED_EXIT_CODE = 130;

/**
 * The first quit trigger starts one graceful stop and exits when it ends. stdin's `end` and `close` both fire when the
 * desktop app goes away: they share that stop. A signal while the stop is already running (a second Ctrl-C) does not
 * wait for it: it runs the sync cleanup and exits at once.
 */
export function quitHandlers(d: QuitDeps): { stdinEnded: () => void; signal: () => void } {
  let stopping = false;
  const graceful = () => {
    if (stopping) return;
    stopping = true;
    d.stop().then(
      () => d.exit(0),
      () => d.exit(1),
    );
  };
  const signal = () => {
    if (!stopping) return graceful();
    try {
      d.cleanupSync?.();
    } catch {
      // best effort
    }
    d.exit(FORCED_EXIT_CODE);
  };
  return { stdinEnded: graceful, signal };
}

/** The line the desktop app writes to the sidecar's stdin to ask for a graceful stop while it still holds the child. */
const QUIT_LINE = 'quit';

/**
 * Installs the quit handlers on this process: SIGINT/SIGTERM/SIGHUP, and with `exitWithStdin` stdin closing or a
 * QUIT_LINE on stdin (the desktop app asks this way, so it can keep its child handle for a kill that is safe from pid reuse).
 */
export function installQuitHandlers(d: Omit<QuitDeps, 'exit'>, o: { exitWithStdin?: boolean } = {}): void {
  const q = quitHandlers({ ...d, exit: (code) => process.exit(code) });
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, q.signal);
  if (o.exitWithStdin) {
    process.stdin.on('end', q.stdinEnded);
    process.stdin.on('close', q.stdinEnded);
    let buf = '';
    process.stdin.on('data', (b: Buffer) => {
      buf = (buf + b.toString('utf8')).slice(-64);
      if (buf.split(/\r?\n/).includes(QUIT_LINE)) q.stdinEnded();
    });
    process.stdin.resume();
  }
}
