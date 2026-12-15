import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { alive, newer, runningDaemon, type AppUpdateState, type DaemonInfo } from '@justlikeme/core';

/** How this jlm was installed: the command that upgrades this very copy, or why it cannot be done from here. */
export type Installation =
  | { how: 'npm' | 'pnpm' | 'bun' | 'yarn' | 'volta'; args: (version: string) => string[]; root?: string[] }
  | { how: 'npx' | 'source' | 'local'; hint: string };

/** `file`: the real path of the running jlm.mjs. */
export function installation(file: string, exists: (f: string) => boolean = existsSync): Installation {
  const p = file.replaceAll('\\', '/');
  const dir = /^(.*)\/node_modules\/justlikeme\/dist\/[^/]+$/.exec(p)?.[1];
  if (dir === undefined) return { how: 'source', hint: 'This jlm runs from its source code: pull the changes and build it again.' };
  const pkg = (v: string) => `justlikeme@${v}`;
  if (p.includes('/_npx/')) return { how: 'npx', hint: 'This jlm was started by npx and is not installed: run npx justlikeme@latest.' };
  if (p.includes('/.volta/')) return { how: 'volta', args: (v) => ['install', pkg(v)] };
  if (p.includes('/pnpm/global/')) return { how: 'pnpm', args: (v) => ['add', '-g', pkg(v)], root: ['root', '-g'] };
  if (p.includes('/.bun/install/global/')) return { how: 'bun', args: (v) => ['add', '-g', pkg(v)] };
  if (/\/yarn\/(data\/)?global$/i.test(dir)) return { how: 'yarn', args: (v) => ['global', 'add', pkg(v)] };
  // npm's own prefix is named, so this copy is the one replaced even when another Node's npm is first on PATH.
  if (dir.endsWith('/lib')) return { how: 'npm', args: (v) => ['install', '-g', '--prefix', dir.slice(0, -4) || '/', pkg(v)] };
  // Windows has no lib folder: a global install has its command beside node_modules, a project's is in .bin.
  if (exists(`${dir}/jlm.cmd`)) return { how: 'npm', args: (v) => ['install', '-g', '--prefix', dir, pkg(v)] };
  return { how: 'local', hint: `This jlm belongs to the project in ${dir}: update justlikeme there.` };
}

/** Runs a command and gives its output. On Windows package managers are .cmd files, which need a shell. */
function exec(cmd: string, args: string[]): Promise<{ code: number; out: string; err: string }> {
  return new Promise((resolve) => {
    const shell = process.platform === 'win32' && cmd !== process.execPath;
    const c = spawn(cmd, shell ? args.map((a) => (/\s/.test(a) ? `"${a}"` : a)) : args, { stdio: ['ignore', 'pipe', 'pipe'], shell });
    let out = '';
    let err = '';
    c.stdout.on('data', (b) => (out += b));
    c.stderr.on('data', (b) => (err += b));
    c.once('error', (e) => resolve({ code: 1, out, err: (e as NodeJS.ErrnoException).code === 'ENOENT' ? `${cmd} was not found` : e.message }));
    c.once('close', (code) => resolve({ code: code ?? 1, out, err }));
  });
}

/** Installs `version` over this copy; the new jlm.mjs, once it says it is that version. */
async function install(i: Extract<Installation, { args: unknown }>, file: string, version: string): Promise<string> {
  const args = i.args(version);
  const r = await exec(i.how, args);
  const command = [i.how, ...args].join(' ');
  if (r.code !== 0) {
    const denied = /EACCES|EPERM|permission denied/i.test(r.err);
    const why = r.err.trim().split('\n').slice(-8).join('\n');
    throw new Error(`${command} failed${denied ? `: you may not write there. Try: sudo ${command}` : ''}\n${why}`);
  }
  // pnpm keeps each version in a folder of its own.
  const root = i.root && (await exec(i.how, i.root)).out.trim();
  const now = root ? join(root, 'justlikeme', 'dist', 'jlm.mjs') : file;
  const said = (await exec(process.execPath, [now, '--version'])).out.trim();
  if (said !== version) throw new Error(`${command} finished, but jlm is ${said ? `still ${said}` : 'not working'}. Run it yourself to see why.`);
  return now;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Starts the service in the background with this jlm.mjs and waits until it answers. */
export async function startBackground(file: string): Promise<DaemonInfo> {
  spawn(process.execPath, [file, 'daemon'], { detached: true, stdio: 'ignore', env: { ...process.env, JLM_BACKGROUND: '1' } }).unref();
  for (let i = 0; i < 50; i++) {
    await sleep(200);
    const info = await runningDaemon();
    if (info) return info;
  }
  throw new Error('the background service did not start; run `jlm daemon` to see why');
}

async function restart(old: DaemonInfo, file: string): Promise<void> {
  process.kill(old.pid, 'SIGTERM');
  // Its graceful stop gives runs a few seconds to record their end.
  for (let i = 0; i < 150 && alive(old.pid); i++) await sleep(100);
  if (alive(old.pid)) throw new Error(`the background service (pid ${old.pid}) did not stop`);
  await startBackground(file);
}

async function call<T>(d: DaemonInfo, path: string, method = 'GET'): Promise<T> {
  const r = await fetch(`http://127.0.0.1:${d.port}${path}`, { method, headers: { 'x-jlm-token': d.token }, signal: AbortSignal.timeout(10_000) });
  if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${r.status}`);
  return (await r.json()) as T;
}

/** How long the app may take to download, and then to install and open again. */
const DOWNLOAD_MS = 10 * 60_000;
const REOPEN_MS = 2 * 60_000;

/** Has the running app update itself with its own updater, and waits for it to come back. */
async function updateApp(d: DaemonInfo): Promise<Part> {
  let s = await call<AppUpdateState>(d, '/api/app-update', 'POST');
  const start = Date.now();
  while (s.state === 'checking') {
    if (Date.now() - start > DOWNLOAD_MS) throw new Error('the download is taking too long; the app offers the update when it is done');
    await sleep(500);
    try {
      s = await call<AppUpdateState>(d, '/api/app-update');
    } catch {
      break; // it is restarting
    }
  }
  if (s.state === 'failed') throw new Error(s.error);
  if (s.state === 'unavailable') throw new Error('this build cannot update itself: download the new version from https://github.com/zestworks-io/justlikeme/releases');
  // npm can have a version a little before GitHub does.
  if (s.state === 'up-to-date') return { name: 'app', from: d.version, state: 'current', text: 'No newer app is on GitHub yet.' };
  for (const end = Date.now() + REOPEN_MS; Date.now() < end; await sleep(500)) {
    const now = await runningDaemon();
    if (!now || now.pid === d.pid) continue;
    if (now.version === d.version) throw new Error(`the app opened again, but is still ${d.version}`);
    return { name: 'app', from: d.version, to: now.version, state: 'updated' };
  }
  throw new Error('the app did not open again after the update: open JustLikeMe yourself');
}

/** The installed Mac app's version, for one that is not running. */
function macApp(): string | undefined {
  if (process.platform !== 'darwin') return undefined;
  for (const dir of ['/Applications', join(homedir(), 'Applications')]) {
    try {
      return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)</.exec(readFileSync(join(dir, 'JustLikeMe.app', 'Contents', 'Info.plist'), 'utf8'))?.[1];
    } catch {
      /* not there */
    }
  }
  return undefined;
}

/** One thing `jlm upgrade` looked at. `text`: what to say beyond its versions. */
export interface Part {
  name: 'jlm' | 'service' | 'app';
  from?: string;
  to?: string;
  state: 'current' | 'available' | 'updated' | 'manual' | 'failed';
  text?: string;
}

/**
 * Upgrades this jlm (with its web UI), then whatever serves the UI: the background service is started again on the new
 * version, and the desktop app updates itself. One part failing does not stop the others. `check`: only say what would change.
 */
export async function upgrade(o: { file: string; current: string; latest: string; check: boolean; say: (s: string) => void }): Promise<Part[]> {
  const parts: Part[] = [];
  const attempt = async (name: Part['name'], from: string | undefined, f: () => Promise<Part>) => {
    try {
      parts.push(await f());
    } catch (e) {
      parts.push({ name, from, state: 'failed', text: (e as Error).message });
    }
  };
  const d = await runningDaemon();
  const behind = newer(o.latest, o.current);
  const i = installation(o.file);
  const appBehind = d?.by === 'app' && newer(o.latest, d.version ?? '0.0.0');
  /** The version a restarted service would have. */
  const next = behind && 'args' in i ? o.latest : o.current;
  const serviceBehind = !!d && d.by !== 'app' && newer(next, d.version ?? '0.0.0');

  // Restarting would cut a learning run short.
  if (!o.check && (appBehind || (serviceBehind && d?.by === 'background')) && (await call<{ learning: { running: boolean } }>(d!, '/api/status')).learning.running)
    throw new Error('learning is running, and upgrading would stop it: try again when it is done (jlm ui shows it)');

  let file = o.file;
  if (!behind) parts.push({ name: 'jlm', from: o.current, state: 'current' });
  else if (!('args' in i)) parts.push({ name: 'jlm', from: o.current, to: o.latest, state: 'manual', text: i.hint });
  else if (o.check) parts.push({ name: 'jlm', from: o.current, to: o.latest, state: 'available' });
  else {
    o.say(`Installing justlikeme ${o.latest} with ${i.how}…`);
    await attempt('jlm', o.current, async () => {
      file = await install(i, o.file, o.latest);
      return { name: 'jlm', from: o.current, to: o.latest, state: 'updated' };
    });
  }
  const installed = parts[0].state !== 'failed';

  if (d?.by === 'app') {
    if (!appBehind) parts.push({ name: 'app', from: d.version, state: 'current' });
    else if (o.check) parts.push({ name: 'app', from: d.version, to: o.latest, state: 'available' });
    else {
      o.say('Updating the desktop app: it downloads the new version, then restarts…');
      await attempt('app', d.version, () => updateApp(d));
    }
    return parts;
  }
  if (d && serviceBehind && installed) {
    if (d.by !== 'background') parts.push({ name: 'service', from: d.version, to: next, state: 'manual', text: d.by ? 'Stop jlm daemon in its terminal and start it again.' : 'Quit the app (or stop jlm daemon) and start it again.' });
    else if (o.check) parts.push({ name: 'service', from: d.version, to: next, state: 'available' });
    else {
      o.say('Restarting the background service…');
      await attempt('service', d.version, async () => {
        await restart(d, file);
        return { name: 'service', from: d.version, to: next, state: 'updated' };
      });
    }
  }
  const app = macApp();
  if (app) parts.push(newer(o.latest, app) ? { name: 'app', from: app, to: o.latest, state: 'manual', text: 'It is not running. Open it: it downloads the update and offers to restart.' } : { name: 'app', from: app, state: 'current' });
  return parts;
}

const NAMES = { jlm: 'jlm', service: 'Service', app: 'Desktop app' } as const;
/** A part as a label and what happened, in words. */
export function describePart(p: Part): [string, string] {
  const versions = [p.from ?? 'older version', p.to].filter(Boolean).join(' → ');
  const words = { current: 'newest version', available: 'available', updated: 'updated' };
  const what = p.state === 'manual' ? '' : p.state === 'failed' ? ': not updated' : ` (${words[p.state]})`;
  return [NAMES[p.name], `${versions}${what}${p.text ? `\n${p.text.replace(/^/gm, '  ')}` : ''}`];
}
