import { spawn, execFile, execFileSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, win32 } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { jlmHome } from './paths.js';

export interface ExecResult {
  code: number;
  stdout: string;
  stderr: string;
}
export interface ExecOpts {
  cwd?: string;
  input?: string;
  timeoutMs?: number;
  env?: Record<string, string | undefined>;
  /** Aborting kills the whole process tree; the promise rejects with code 'ABORT_ERR' once the child is gone. Implies `killTree`. */
  signal?: AbortSignal;
  /**
   * Run the child in its own process group so cancel/timeout kill everything it started. Off by default: such a child
   * loses the terminal (no Ctrl-C), so JustLikeMe kills these groups itself when it exits or is signalled.
   */
  killTree?: boolean;
  /** Keep only the last N bytes of stdout and of stderr (each). */
  maxOutputBytes?: number;
  /** Called with each chunk of stdout/stderr as it arrives, in arrival order. Does not change what is returned. */
  onData?: (chunk: string, stream: 'stdout' | 'stderr') => void;
  /** Time between SIGTERM and SIGKILL of the tree on cancel/timeout/quit (default 5 s). */
  killGraceMs?: number;
}
export type ExecFn = (cmd: string, args: string[], opts?: ExecOpts) => Promise<ExecResult>;

const KILL_GRACE_MS = 5_000;
const WIN = process.platform === 'win32';
const QUIT_SIGNALS: NodeJS.Signals[] = ['SIGINT', 'SIGTERM', 'SIGHUP'];
/** `ps` output (lstart above all) depends on locale and time zone: pin both so recorded start times compare equal. */
const psEnv = () => ({ ...process.env, LC_ALL: 'C', TZ: 'UTC' });

/** A process seen in `ps`: start time (`lstart`) tells a still-running process from a reused pid. */
export interface Proc {
  pid: number;
  ppid: number;
  pgid: number;
  start: string;
  /** Exited but not yet reaped (by whoever adopted it): still counts for kill(-pgid, 0), yet runs nothing. */
  zombie?: boolean;
}

const PS_ALL_ARGS = ['-A', '-o', 'pid=,ppid=,pgid=,stat=,lstart='];
const PS_MAX_BUFFER = 16 * 1024 * 1024;
const startArgs = (pid: number) => ['-o', 'lstart=', '-p', String(pid)];

function parsePs(out: string): Proc[] {
  const procs: Proc[] = [];
  for (const line of out.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.+?)\s*$/.exec(line);
    if (m) procs.push({ pid: Number(m[1]), ppid: Number(m[2]), pgid: Number(m[3]), start: m[5], ...(m[4].startsWith('Z') ? { zombie: true } : {}) });
  }
  return procs;
}

/** `ps` without blocking the event loop (a full listing takes 70-160 ms); undefined when it fails. */
function psAsync(args: string[]): Promise<string | undefined> {
  return new Promise((resolve) => {
    execFile('ps', args, { encoding: 'utf8', maxBuffer: PS_MAX_BUFFER, env: psEnv() }, (err, out) => resolve(err ? undefined : out));
  });
}

/**
 * Every process on the machine, or undefined when `ps` is unavailable (Windows, sandbox). Synchronous: only for the
 * exit hook and startup reaping, where nothing else runs; everything else uses psAllAsync.
 */
function psAll(): Proc[] | undefined {
  if (WIN) return undefined;
  try {
    return parsePs(execFileSync('ps', PS_ALL_ARGS, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: PS_MAX_BUFFER, env: psEnv() }));
  } catch {
    return undefined;
  }
}
async function psAllAsync(): Promise<Proc[] | undefined> {
  if (WIN) return undefined;
  const out = await psAsync(PS_ALL_ARGS);
  return out === undefined ? undefined : parsePs(out);
}

/** When a process started (`ps -o lstart`), or undefined when it is gone or `ps` is unavailable. Blocks; see processStartAsync. */
export function processStart(pid: number): string | undefined {
  if (WIN || !Number.isInteger(pid) || pid <= 0) return undefined;
  try {
    return execFileSync('ps', startArgs(pid), { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], env: psEnv() }).trim() || undefined;
  } catch {
    return undefined;
  }
}
/** processStart without blocking the event loop. */
export async function processStartAsync(pid: number): Promise<string | undefined> {
  if (WIN || !Number.isInteger(pid) || pid <= 0) return undefined;
  return (await psAsync(startArgs(pid)))?.trim() || undefined;
}

/** A process identity that survives pid reuse: pid plus start time. */
export interface Owner {
  pid: number;
  start?: string;
}
let self: Owner | undefined;
/** This process, as recorded on the runs and process groups it owns. */
export function selfOwner(): Owner {
  if (!self || self.pid !== process.pid) self = { pid: process.pid, start: processStart(process.pid) };
  return self;
}
/** selfOwner without blocking the event loop the first time. */
async function selfOwnerAsync(): Promise<Owner> {
  if (!self || self.pid !== process.pid) {
    const start = await processStartAsync(process.pid);
    if (!self || self.pid !== process.pid) self = { pid: process.pid, start };
  }
  return self;
}
/** True while the recorded owner still runs (same pid and, when both are known, the same start time). */
export function ownerAlive(o: Owner | undefined): boolean {
  if (!o || !Number.isInteger(o.pid) || o.pid <= 0) return false;
  if (o.pid === process.pid) return o.start === undefined || o.start === selfOwner().start;
  try {
    process.kill(o.pid, 0);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EPERM') return false;
  }
  if (o.start === undefined) return true;
  const now = processStart(o.pid);
  return now === undefined ? WIN : now === o.start;
}

/**
 * The process group `root` and every descendant of its members found by walking parent pids. Claude Code runs each
 * Bash tool command in its own process group, so killing only `-pgid` would leave those running.
 */
function treeOf(root: number, procs: Proc[], extra: Proc[] = [], seedRoot = true): Proc[] {
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const kids = new Map<number, Proc[]>();
  for (const p of procs) {
    const k = kids.get(p.ppid);
    if (k) k.push(p);
    else kids.set(p.ppid, [p]);
  }
  const out = new Map<number, Proc>();
  const queue: Proc[] = seedRoot ? procs.filter((p) => p.pgid === root || p.pid === root) : [];
  // Processes seen earlier (before their parent exited and they were re-parented), when still the same process.
  for (const e of extra) {
    const cur = byPid.get(e.pid);
    if (cur && cur.start === e.start) queue.push(cur);
  }
  while (queue.length) {
    const p = queue.pop()!;
    if (out.has(p.pid) || p.pid <= 1 || p.pid === process.pid) continue;
    out.set(p.pid, p);
    for (const c of kids.get(p.pid) ?? []) queue.push(c);
  }
  return [...out.values()];
}

/** The live tree of a group right now (for a later kill after members were re-parented). */
async function snapshot(root: number): Promise<Proc[]> {
  if (WIN) return [];
  const procs = await psAllAsync();
  return procs ? treeOf(root, procs) : [];
}

/**
 * True when the group or any process of an earlier snapshot (same start time) still runs. Zombies do not count: a
 * killed member that its new parent has not reaped yet (Linux: dash forks `sleep`) would otherwise keep the group
 * "alive" until the SIGKILL timer.
 */
async function treeAlive(root: number, snap: Proc[]): Promise<boolean> {
  if (WIN) return false;
  if (!groupAlive(root) && !snap.length) return false;
  const procs = await psAllAsync();
  if (!procs) return groupAlive(root);
  const running = procs.filter((p) => !p.zombie);
  if (running.some((p) => p.pgid === root)) return true;
  const byPid = new Map(running.map((p) => [p.pid, p]));
  return snap.some((s) => byPid.get(s.pid)?.start === s.start);
}

/**
 * SIGKILLs the group `root`, every descendant (ppid walk) and every still-running process of `snap`. With `start`
 * (the leader's recorded start time), a live process at pid `root` that started at another time is a reused pid: its
 * group and tree are left alone (only `snap` members that are still the same processes are killed). A leader that is
 * gone is no reason to skip: a pid is not reused while a group with that id exists.
 */
export function killTreeNow(root: number, snap: Proc[] = [], start?: string): void {
  if (WIN) {
    signalTree(root, 'SIGKILL');
    return;
  }
  killListed(root, psAll(), snap, start);
}
/** killTreeNow without blocking the event loop on `ps`. */
async function killTreeAsync(root: number, snap: Proc[] = [], start?: string): Promise<void> {
  if (WIN) {
    signalTree(root, 'SIGKILL');
    return;
  }
  killListed(root, await psAllAsync(), snap, start);
}

function killListed(root: number, procs: Proc[] | undefined, snap: Proc[], start?: string): void {
  const leader = procs?.find((p) => p.pid === root);
  const sameRoot = start === undefined || !leader || leader.start === start;
  const tree = procs ? treeOf(root, procs, snap, sameRoot) : [];
  if (sameRoot) {
    try {
      process.kill(-root, 'SIGKILL');
    } catch {
      // ESRCH: the group is already gone.
    }
  }
  for (const p of tree) {
    if (p.pgid === p.pid && p.pid !== root) {
      try {
        process.kill(-p.pid, 'SIGKILL');
      } catch {
        /* gone */
      }
    }
    try {
      process.kill(p.pid, 'SIGKILL');
    } catch {
      /* gone */
    }
  }
}

/** killTree groups still running (POSIX pgid = leader pid; Windows pid). */
interface LiveEntry {
  cmd: string;
  /** The leader's start time, so a later reaper can tell it from a reused pid. */
  start?: string;
  /** Asks this execution to stop because JustLikeMe is quitting (SIGTERM, then SIGKILL of the tree after the grace). */
  quit?: () => void;
  /** The tree as it was when SIGTERM was sent. */
  snap?: Proc[];
}
const live = new Map<number, LiveEntry>();

/** Where this process records its live groups, so a crash can have its leftovers killed by the next daemon start. */
export function liveDir(): string {
  return join(jlmHome(), 'live');
}
export function liveFile(owner: number = process.pid): string {
  return join(liveDir(), `${owner}.json`);
}
function persistLive() {
  try {
    if (live.size === 0) {
      rmSync(liveFile(), { force: true });
      return;
    }
    mkdirSync(liveDir(), { recursive: true, mode: 0o700 });
    const groups = [...live].map(([pid, e]) => ({ pid, start: e.start, cmd: e.cmd }));
    writeFileSync(liveFile(), JSON.stringify({ owner: selfOwner(), groups }), { mode: 0o600 });
  } catch {
    // best effort
  }
}

function killAllLive() {
  for (const [pid, e] of live) killTreeNow(pid, e.snap, e.start);
}
let quitRequestedFlag = false;
/** True once this process got a quit signal (runs ending now were interrupted, not failed). */
export function quitRequested(): boolean {
  return quitRequestedFlag;
}
const onExit = () => killAllLive();
const onQuitSignal = (sig: NodeJS.Signals) => {
  const others = process.listenerCount(sig) > 1;
  if (quitRequestedFlag) {
    // A second signal: do not wait any longer.
    killAllLive();
    uninstallHandlers();
    if (!others) process.kill(process.pid, sig);
    return;
  }
  quitRequestedFlag = true;
  // SIGTERM first so the agent can stop the commands it started; each execution escalates to SIGKILL of its whole
  // tree after the grace period, and the exit hook kills whatever is left if the process exits sooner.
  for (const e of [...live.values()]) e.quit?.();
  if (others) return; // the owner's quit path (daemon stop → core.shutdown) waits for runs to end, then exits
  const t = setInterval(() => {
    if (live.size) return;
    clearInterval(t);
    uninstallHandlers();
    // Alone: re-raise so the default action happens.
    process.kill(process.pid, sig);
  }, 50);
};
let handlersInstalled = false;
function installHandlers() {
  if (handlersInstalled) return;
  handlersInstalled = true;
  process.on('exit', onExit);
  for (const s of QUIT_SIGNALS) process.on(s, onQuitSignal);
}
function uninstallHandlers() {
  if (!handlersInstalled) return;
  handlersInstalled = false;
  process.off('exit', onExit);
  for (const s of QUIT_SIGNALS) process.off(s, onQuitSignal);
}
/**
 * Tracks a new group at once (quit handling) and records it on disk once its start time is known, read without
 * blocking the event loop. Until then a crash leaves the group unrecorded, as it was before the record existed.
 */
/** A start time no process has: the group's leader was gone before its start could be read. */
const GONE = 'gone';
function addLive(pid: number, e: LiveEntry) {
  live.set(pid, e);
  installHandlers();
  void Promise.all([processStartAsync(pid), selfOwnerAsync()]).then(([start]) => {
    if (live.get(pid) !== e) return; // already gone
    // Exited before its start time could be read: any process found at this pid later is another one.
    e.start = start ?? GONE;
    persistLive();
  });
}
function dropLive(pid: number) {
  if (!live.delete(pid)) return;
  if (live.size === 0 && !quitRequestedFlag) uninstallHandlers();
  persistLive();
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function signalTree(pid: number, sig: NodeJS.Signals, child?: ChildProcess) {
  if (WIN) {
    try {
      spawn('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore', windowsHide: true }).on('error', () => child?.kill());
    } catch {
      child?.kill();
    }
    return;
  }
  try {
    process.kill(-pid, sig);
  } catch {
    // ESRCH: the group is already gone.
  }
}

/**
 * Kills process trees that JustLikeMe processes which are no longer running (crash, SIGKILL) left behind, then removes
 * their records. Records of a live owner (another daemon instance, a CLI run) are left alone.
 * - Leader still running: killed with its descendants only when its start time matches the record (a reused pid is
 *   left alone).
 * - Leader gone but group members remain: killed. A pid is not reused while a process group with that id exists.
 */
export function reapLeftoverGroups(dir: string = liveDir()): void {
  // An older single-file record has no owner; it cannot be told from a live process's, so it is only removed.
  rmSync(join(dirname(dir), 'live-pids.json'), { force: true });
  let names: string[] = [];
  try {
    names = readdirSync(dir).filter((n) => /^\d+\.json$/.test(n));
  } catch {
    return;
  }
  for (const name of names) {
    const file = join(dir, name);
    let rec: { owner?: Owner; groups?: { pid: number; start?: string; cmd?: string }[] };
    try {
      rec = JSON.parse(readFileSync(file, 'utf8'));
    } catch {
      rmSync(file, { force: true });
      continue;
    }
    if (rec?.owner?.pid === process.pid && rec.owner.start === selfOwner().start) continue; // ours
    if (ownerAlive(rec?.owner)) continue;
    if (!WIN && Array.isArray(rec?.groups)) {
      for (const g of rec.groups) {
        if (!Number.isInteger(g?.pid) || g.pid <= 1 || g.pid === process.pid) continue;
        const now = processStart(g.pid);
        if (now !== undefined) {
          if (!g.start || now !== g.start) continue; // a different process now has this pid
        } else if (!groupAlive(g.pid)) continue;
        killTreeNow(g.pid, [], g.start);
      }
    }
    rmSync(file, { force: true });
  }
}

/** Collects a stream, keeping at most the last `max` bytes. */
class Tail {
  private chunks: Buffer[] = [];
  private size = 0;
  constructor(private max?: number) {}
  push(b: Buffer) {
    this.chunks.push(b);
    this.size += b.length;
    if (this.max !== undefined && this.size > this.max * 2) this.trim();
  }
  private trim() {
    const all = Buffer.concat(this.chunks);
    const kept = this.max !== undefined && all.length > this.max ? all.subarray(all.length - this.max) : all;
    this.chunks = [kept];
    this.size = kept.length;
  }
  text() {
    this.trim();
    return this.chunks[0].toString('utf8');
  }
}

function abortError(interrupted = false): Error & { code: string; interrupted?: boolean } {
  const e = new Error(interrupted ? 'interrupted: JustLikeMe is closing' : 'cancelled') as Error & { code: string; interrupted?: boolean };
  e.name = 'AbortError';
  e.code = 'ABORT_ERR';
  if (interrupted) e.interrupted = true;
  return e;
}

/** What to spawn for a command on Windows (see winCommand). */
export interface WinCommand {
  cmd: string;
  args: string[];
  /** Pass the arguments to CreateProcess as given (they are already quoted for cmd.exe). */
  verbatim?: boolean;
}
/** File access winCommand needs, injectable for tests. */
export interface WinFs {
  isFile: (p: string) => boolean;
  read: (p: string) => string;
}
const realWinFs: WinFs = {
  isFile: (p) => {
    try {
      return statSync(p).isFile();
    } catch {
      return false;
    }
  },
  read: (p) => readFileSync(p, 'utf8'),
};

/** An environment variable looked up case-insensitively (Windows has `Path`, not `PATH`). */
function envVar(env: Record<string, string | undefined>, name: string): string | undefined {
  const k = Object.keys(env).find((key) => key.toUpperCase() === name);
  return k === undefined ? undefined : env[k];
}

/** Where Windows finds `cmd`: as given when it has a directory, else in each PATH folder; PATHEXT when it has no extension. */
export function winResolve(cmd: string, env: Record<string, string | undefined>, fs: WinFs = realWinFs): string | undefined {
  const exts = /\.[^.\\/]+$/.test(cmd) ? [''] : (envVar(env, 'PATHEXT') ?? '.COM;.EXE;.BAT;.CMD').split(';').filter(Boolean);
  const dirs = /[\\/]/.test(cmd) ? [''] : (envVar(env, 'PATH') ?? '').split(';').filter(Boolean);
  for (const dir of dirs) {
    for (const ext of exts) {
      const p = dir ? win32.join(dir, cmd + ext) : cmd + ext;
      if (fs.isFile(p)) return p;
    }
  }
  return undefined;
}

/**
 * The script an npm `.cmd` shim runs with node (cmd-shim: `"%dp0%\node_modules\pkg\bin\cli.js" %*`, or older
 * `"%~dp0\..\pkg\cli.js" %*`), or undefined for any other batch file.
 */
export function npmShimScript(shim: string, text: string): string | undefined {
  if (!/\bnode(\.exe)?\b/i.test(text)) return undefined;
  const m = [...text.matchAll(/"%~?dp0%?\\?([^"%]+?)"\s+%\*/gi)].pop();
  if (!m || /\.exe$/i.test(m[1])) return undefined;
  return win32.resolve(win32.dirname(shim), m[1]);
}

const CMD_META = /([()\][%!^"`<>&|;, *?])/g;
/** One argument quoted for CreateProcess, then every cmd.exe metacharacter caret-escaped (twice for a batch file). */
export function cmdQuote(arg: string, batch = true): string {
  if (/[\r\n\0]/.test(arg)) throw Object.assign(new Error('an argument for a .cmd file cannot contain a line break'), { code: 'EINVAL' });
  let a = arg.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, '$1$1');
  a = `"${a}"`.replace(CMD_META, '^$1');
  return batch ? a.replace(CMD_META, '^$1') : a;
}

/**
 * How to start `cmd` on Windows without a shell interpreting anything. Node cannot spawn a `.cmd`/`.bat` directly
 * (EINVAL since 20.12), and npm installs CLIs (codex, gemini) as `.cmd` shims. A shim is run as `node <script>`;
 * any other batch file goes through cmd.exe with every argument escaped. Unresolved commands are left as they are
 * (spawn then fails with ENOENT).
 */
export function winCommand(cmd: string, args: string[], env: Record<string, string | undefined> = process.env, fs: WinFs = realWinFs): WinCommand {
  const file = winResolve(cmd, env, fs);
  if (!file || !/\.(cmd|bat)$/i.test(file)) return { cmd: file ?? cmd, args };
  let text = '';
  try {
    text = fs.read(file);
  } catch {
    // unreadable: run it through cmd.exe below
  }
  const script = npmShimScript(file, text);
  if (script && fs.isFile(script)) {
    const local = win32.join(win32.dirname(file), 'node.exe');
    const node = fs.isFile(local) ? local : (winResolve('node.exe', env, fs) ?? process.execPath);
    return { cmd: node, args: [script, ...args] };
  }
  const line = [win32.normalize(file).replace(CMD_META, '^$1'), ...args.map((a) => cmdQuote(a))].join(' ');
  return { cmd: envVar(env, 'COMSPEC') ?? 'cmd.exe', args: ['/d', '/s', '/c', `"${line}"`], verbatim: true };
}

/** Spawns a process without a shell. Missing binaries reject with an error whose `code` is 'ENOENT'. */
const realExec: ExecFn = (cmd, args, opts = {}) =>
  new Promise((resolve, reject) => {
    if (opts.signal?.aborted) {
      reject(abortError());
      return;
    }
    const tree = !!(opts.signal || opts.killTree);
    const env = opts.env ? { ...process.env, ...opts.env } : process.env;
    let target: WinCommand = { cmd, args };
    if (WIN) {
      try {
        target = winCommand(cmd, args, env);
      } catch (e) {
        reject(e);
        return;
      }
    }
    const child = spawn(target.cmd, target.args, {
      cwd: opts.cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
      windowsVerbatimArguments: target.verbatim,
      detached: tree && !WIN,
    });
    const stdout = new Tail(opts.maxOutputBytes);
    const stderr = new Tail(opts.maxOutputBytes);
    let stopped: 'timeout' | 'abort' | 'quit' | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let snap: Proc[] = [];
    /** Set while stop() takes its snapshot (async `ps`); 'close' waits for it so the SIGKILL timer is armed first. */
    let stopping: Promise<void> | undefined;
    const pid = child.pid;
    const entry: LiveEntry = { cmd };
    if (tree && pid !== undefined) {
      entry.quit = () => stop('quit');
      addLive(pid, entry);
    }

    const kill = (sig: NodeJS.Signals) => {
      if (tree && pid !== undefined) signalTree(pid, sig, child);
      else child.kill(sig);
    };
    const arm = () => {
      kill('SIGTERM');
      killTimer = setTimeout(() => {
        killTimer = undefined;
        if (tree) void killTreeAsync(pid!, snap, entry.start).finally(() => dropLive(pid!));
        else {
          child.kill('SIGKILL');
          dropLive(pid!);
        }
      }, opts.killGraceMs ?? KILL_GRACE_MS);
      killTimer.unref();
    };
    const stop = (why: 'timeout' | 'abort' | 'quit') => {
      if (stopped || pid === undefined) return;
      stopped = why;
      if (!tree) return arm();
      // The tree as it is now: members the agent started in their own groups are re-parented once it exits.
      stopping = snapshot(pid).then((s) => {
        entry.snap = snap = s;
        arm();
      });
    };
    const timer = opts.timeoutMs ? setTimeout(() => stop('timeout'), opts.timeoutMs) : undefined;
    const onAbort = () => stop('abort');
    opts.signal?.addEventListener('abort', onAbort, { once: true });
    const decoders = { stdout: new StringDecoder('utf8'), stderr: new StringDecoder('utf8') };
    const emit = (d: Buffer, stream: 'stdout' | 'stderr') => {
      if (!opts.onData) return;
      try {
        const text = decoders[stream].write(d);
        if (text) opts.onData(text, stream);
      } catch {
        // a listener must not break the run
      }
    };
    const cleanup = () => {
      if (timer) clearTimeout(timer);
      opts.signal?.removeEventListener('abort', onAbort);
    };

    child.stdout.on('data', (d: Buffer) => {
      stdout.push(d);
      emit(d, 'stdout');
    });
    child.stderr.on('data', (d: Buffer) => {
      stderr.push(d);
      emit(d, 'stderr');
    });
    child.on('error', (err) => {
      cleanup();
      if (killTimer) clearTimeout(killTimer);
      if (pid !== undefined) dropLive(pid);
      reject(err);
    });
    child.on('close', async (code) => {
      cleanup();
      if (stopping) await stopping;
      // The leader is gone. Keep the SIGKILL timer only while other members of its tree still run (e.g. ignoring SIGTERM).
      const lingering = killTimer && tree && !WIN && pid !== undefined && (await treeAlive(pid, snap));
      if (killTimer && !lingering) {
        clearTimeout(killTimer);
        killTimer = undefined;
      }
      if (pid !== undefined && !lingering) dropLive(pid);
      if (stopped === 'timeout') {
        const e = new Error(`timeout after ${opts.timeoutMs}ms`) as Error & { code: string };
        e.code = 'ETIMEDOUT';
        reject(e);
        return;
      }
      if (stopped === 'abort' || stopped === 'quit') {
        reject(abortError(stopped === 'quit'));
        return;
      }
      resolve({ code: code ?? 1, stdout: stdout.text(), stderr: stderr.text() });
    });
    // A child may exit without reading stdin (e.g. git); that is not an error for us.
    child.stdin.on('error', () => {});
    child.stdin.end(opts.input ?? '');
  });

let current: ExecFn = realExec;

export function exec(cmd: string, args: string[], opts?: ExecOpts): Promise<ExecResult> {
  return current(cmd, args, opts);
}
/** Test seam: replace the process runner. */
export function setExec(fn: ExecFn): void {
  current = fn;
}
export function resetExec(): void {
  current = realExec;
}
