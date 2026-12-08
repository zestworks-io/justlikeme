/**
 * Apps launched from Finder / the Dock get launchd's minimal PATH (/usr/bin:/bin:/usr/sbin:/sbin), so
 * `claude`, `codex` and `gh` installed in ~/.local/bin, Homebrew or npm-global are not found. The desktop
 * sidecar calls `fixPathAsync()` at startup to recover the PATH the user's login shell would have: the one found last
 * time at once, the login shell's own once it answers (`pathReady`).
 */
import { execFile, execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { jlmHome } from './paths.js';

const MARK = '__JLM_PATH__';

export function parseShellPath(out: string): string | null {
  const m = out.match(new RegExp(`${MARK}(.*?)${MARK}`, 's'));
  return m && m[1].trim() ? m[1].trim() : null;
}

/** Common install locations, used even when the login shell cannot be read. */
function fallbackDirs(home: string): string[] {
  return [
    `${home}/.local/bin`,
    '/opt/homebrew/bin',
    '/opt/homebrew/sbin',
    '/usr/local/bin',
    `${home}/.npm-global/bin`,
    `${home}/.bun/bin`,
    `${home}/.volta/bin`,
    `${home}/bin`,
  ];
}

export function mergePath(o: { current: string; loginShell: string | null; home: string }): string {
  const parts = [...(o.loginShell ?? '').split(':'), ...o.current.split(':'), ...fallbackDirs(o.home)];
  return [...new Set(parts.filter(Boolean))].join(':');
}

/**
 * The timeout must kill with SIGKILL: an interactive zsh ignores SIGTERM (or runs exit hooks that block writing to the
 * pipe we already closed), and execFileSync then waits for it forever. That hangs the sidecar before it listens, and
 * the desktop app gives up and aborts. A shell can be slow here when its rc files read ~/Documents and macOS holds the
 * read behind a privacy prompt.
 */
export function readLoginShellPath(shell = process.env.SHELL || '/bin/zsh', timeoutMs = 5000): string | null {
  try {
    const out = execFileSync(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], {
      encoding: 'utf8',
      timeout: timeoutMs,
      killSignal: 'SIGKILL',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return parseShellPath(out);
  } catch {
    return null;
  }
}

/** Rewrites process.env.PATH so child processes find the user's CLIs. No-op on Windows. */
export function fixPath(): void {
  if (process.platform === 'win32') return;
  process.env.PATH = mergePath({ current: process.env.PATH ?? '', loginShell: readLoginShellPath(), home: homedir() });
}

/** The login shell's PATH without blocking: like readLoginShellPath, and null after `timeoutMs` whatever the shell does. */
export function readLoginShellPathAsync(shell = process.env.SHELL || '/bin/zsh', timeoutMs = 5000): Promise<string | null> {
  return new Promise((resolve) => {
    // A grandchild the shell started can hold the pipe open after the shell is killed: give up on our own clock too.
    const give = setTimeout(() => resolve(null), timeoutMs + 500);
    give.unref();
    try {
      const child = execFile(shell, ['-ilc', `printf '${MARK}%s${MARK}' "$PATH"`], { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL' }, (err, out) => {
        clearTimeout(give);
        resolve(err ? null : parseShellPath(out));
      });
      child.stdin?.end();
    } catch {
      clearTimeout(give);
      resolve(null);
    }
  });
}

/**
 * Settles once the PATH that CLIs are looked up in is final (fixPathAsync): agent detection and runs wait for it, so
 * the first ones started right after launch find the user's CLIs. Already settled when nothing is being looked up.
 */
export let pathReady: Promise<void> = Promise.resolve();

/**
 * fixPath without the wait: applies the PATH the login shell gave last time (kept in JustLikeMe's folder) right away,
 * then asks the login shell in the background, and applies and keeps what it says. `pathReady` settles when it has.
 */
export function fixPathAsync(o: { file?: string; shell?: string; timeoutMs?: number } = {}): Promise<void> {
  if (process.platform === 'win32') return pathReady;
  const file = o.file ?? join(jlmHome(), 'login-path.json');
  const base = process.env.PATH ?? '';
  const home = homedir();
  let cached: string | null = null;
  try {
    const p = (JSON.parse(readFileSync(file, 'utf8')) as { path?: unknown }).path;
    if (typeof p === 'string' && p) cached = p;
  } catch {
    /* first launch */
  }
  process.env.PATH = mergePath({ current: base, loginShell: cached, home });
  pathReady = readLoginShellPathAsync(o.shell, o.timeoutMs).then((login) => {
    if (!login) return;
    process.env.PATH = mergePath({ current: base, loginShell: login, home });
    if (login === cached) return;
    try {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(file, JSON.stringify({ path: login }));
    } catch {
      /* only a head start for next time */
    }
  });
  return pathReady;
}
