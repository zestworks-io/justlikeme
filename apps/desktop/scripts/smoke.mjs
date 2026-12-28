// Smoke test for the desktop shell: builds a debug app, then launches it against temp data dirs four times:
// 1. quit like the tray's Quit item (RunEvent::ExitRequested path): the sidecar stops gracefully, then the app exits;
// 2. the app is killed (SIGTERM): the sidecar sees its stdin close and stops by itself;
// 3. another JustLikeMe service already serves the data dir: the sidecar exits at once, and quitting must not wait
//    for (or signal) its reaped pid;
// 4. the sidecar is killed: the app starts another and loads the UI with its new port and token, and Quit stops that one.
import { execFileSync, spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const app = resolve(here, '..');
const exe = join(app, 'src-tauri', 'target', 'debug', process.platform === 'win32' ? 'justlikeme.exe' : 'justlikeme');

if (!process.argv.includes('--no-build')) execFileSync('pnpm', ['run', 'build:debug'], { cwd: app, stdio: 'inherit', shell: process.platform === 'win32' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};
let proc;
let log = '';
const fail = (msg) => {
  console.error(`SMOKE FAIL: ${msg}`);
  if (log.trim()) console.error(`--- the app's output (last 60 lines) ---\n${log.trim().split('\n').slice(-60).join('\n')}`);
  try {
    proc?.kill('SIGKILL');
  } catch {}
  process.exit(1);
};

function launch() {
  const home = mkdtempSync(join(tmpdir(), 'jlm-smoke-'));
  const env = {
    ...process.env,
    JLM_HOME: join(home, 'jlm'), CLAUDE_CONFIG_DIR: join(home, 'claude'), CODEX_HOME: join(home, 'codex'),
    JLM_SMOKE_QUIT_FILE: join(home, 'quit'),
  };
  return { home, env, quitFile: env.JLM_SMOKE_QUIT_FILE };
}
/** When the app was started: each line of its output is stamped with the time since, to see where a slow quit waits. */
let t0 = 0;
const since = () => `+${Date.now() - t0} ms`;
const start = (env) => {
  log = '';
  t0 = Date.now();
  proc = spawn(exe, [], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  for (const s of [proc.stdout, proc.stderr]) {
    let partial = '';
    s.on('data', (b) => {
      const lines = (partial + b).split('\n');
      partial = lines.pop();
      for (const l of lines) log += `[${since()}] ${l}\n`;
    });
  }
  const exited = new Promise((r) => proc.on('exit', () => r(Date.now())));
  return { proc, exited };
};
async function waitInfo(env) {
  for (let i = 0; i < 100; i++) {
    await sleep(200);
    // The app is single-instance: with JustLikeMe already open, this one hands over to it and exits.
    if (proc.exitCode !== null || proc.signalCode !== null)
      fail(`the app exited at once (${proc.exitCode ?? proc.signalCode}). Is JustLikeMe already running? Quit it first: the app allows one instance.`);
    const f = join(env.JLM_HOME, 'daemon.json');
    if (existsSync(f)) {
      try {
        return JSON.parse(readFileSync(f, 'utf8'));
      } catch {}
    }
  }
  fail('daemon.json never appeared');
}
async function apiOk(info) {
  const r = await fetch(`http://127.0.0.1:${info.port}/api/status`, { headers: { 'x-jlm-token': info.token } });
  if (r.status !== 200) fail(`GET /api/status returned ${r.status}`);
}
/** Waits until the app's window exists. The first WebView2 start on a fresh Windows machine takes seconds, and the app
 *  cannot act on Quit before it is done: asked earlier, the time measured would be the start's, not Quit's. */
async function windowReady() {
  for (let i = 0; i < 600 && !log.includes('jlm: the window is ready'); i++) await sleep(50);
  const line = log.split('\n').find((l) => l.includes('jlm: the window is ready'));
  if (!line) fail('the window was not ready within 30 s');
  return line.match(/^\[(\+\d+ ms)\]/)[1];
}
const within = (p, ms) => Promise.race([p, sleep(ms).then(() => undefined)]);

// 1. Quit (tray Quit / ExitRequested): the sidecar stops gracefully first (daemon.json removed), then the app exits.
//    NODE_OPTIONS is set to code that leaves a mark: the signed sidecar must ignore it (sea-config execArgvExtension).
{
  const { home, env, quitFile } = launch();
  const mark = join(home, 'injected');
  const evil = join(home, 'evil.cjs');
  writeFileSync(evil, `require('fs').writeFileSync(${JSON.stringify(mark)}, '')\n`);
  env.NODE_OPTIONS = `--require ${JSON.stringify(evil)}`;
  const { exited } = start(env);
  const info = await waitInfo(env);
  await apiOk(info);
  console.log(`[quit] core API ok on port ${info.port} (sidecar pid ${info.pid})`);
  if (existsSync(mark)) fail('[quit] the sidecar ran the code NODE_OPTIONS named');
  console.log('[quit] NODE_OPTIONS ignored by the sidecar');
  console.log(`[quit] window ready at ${await windowReady()}`);
  const quitAt = Date.now();
  writeFileSync(quitFile, '');
  const asked = since();
  const appExit = await within(exited, 8000);
  if (!appExit) fail(`the app did not exit within 8 s of Quit (asked at ${asked})`);
  if (alive(info.pid)) fail(`sidecar ${info.pid} still running after the app quit`);
  if (existsSync(join(env.JLM_HOME, 'daemon.json'))) fail(`[quit] daemon.json left behind ${appExit - quitAt} ms after Quit: the sidecar did not stop gracefully`);
  // Where a slow quit waits: the core's stop (asked → exited), or the app's own exit after it.
  const coreExit = log.split('\n').find((l) => l.includes('the core service exited'))?.match(/^\[(\+\d+ ms)\]/)?.[1];
  console.log(`[quit] sidecar stopped gracefully, app exited ${appExit - quitAt} ms after Quit (quit asked at ${asked}, core exited at ${coreExit ?? '?'}, app exited at +${appExit - t0} ms)`);
}

// 2. App killed: the sidecar's stdin closes and it stops by itself.
{
  const { env } = launch();
  const { exited } = start(env);
  const info = await waitInfo(env);
  await apiOk(info);
  const quitAt = Date.now();
  proc.kill('SIGTERM');
  await exited;
  while (alive(info.pid) && Date.now() - quitAt < 6000) await sleep(100);
  if (alive(info.pid)) fail(`sidecar ${info.pid} still running 6 s after the app was killed`);
  if (existsSync(join(env.JLM_HOME, 'daemon.json'))) fail('[kill] daemon.json left behind: the sidecar did not stop gracefully');
  console.log(`[kill] sidecar stopped ${Date.now() - quitAt} ms after the app was killed`);
}

// 3. Another service already serves the data dir: the sidecar exits early; Quit must not wait 6 s for its old pid.
{
  const { env, quitFile } = launch();
  const token = 'smoke';
  const server = createServer((req, res) => {
    res.writeHead(req.headers['x-jlm-token'] === token ? 200 : 401, { 'content-type': 'application/json' });
    res.end('{}');
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const port = server.address().port;
  mkdirSync(env.JLM_HOME, { recursive: true });
  writeFileSync(join(env.JLM_HOME, 'daemon.json'), JSON.stringify({ pid: process.pid, port, token }));
  const { exited } = start(env);
  await sleep(4000); // the sidecar finds the running service and exits; the app uses that service
  if (!alive(proc.pid)) fail('[early-exit] the app did not start against the running service');
  const quitAt = Date.now();
  writeFileSync(quitFile, '');
  const appExit = await within(exited, 8000);
  if (!appExit) fail('[early-exit] the app did not exit within 8 s of Quit');
  if (appExit - quitAt > 2000) fail(`[early-exit] Quit took ${appExit - quitAt} ms: it waited for a sidecar that had already exited`);
  if (!existsSync(join(env.JLM_HOME, 'daemon.json'))) fail('[early-exit] the other service\'s daemon.json was removed');
  server.close();
  console.log(`[early-exit] app exited ${appExit - quitAt} ms after Quit without touching the exited sidecar`);
}

// 4. The sidecar dies while the app is open: the app starts it again, once, and uses the new one.
{
  const { env, quitFile } = launch();
  const { exited } = start(env);
  const first = await waitInfo(env);
  await apiOk(first);
  const using = (port) => log.includes(`jlm: using the service on port ${port}\n`);
  const until = async (ok, ms) => {
    for (const end = Date.now() + ms; Date.now() < end && !ok(); ) await sleep(50);
    return ok();
  };
  if (!(await until(() => using(first.port), 10_000))) fail('[respawn] the app did not load the UI from its service');
  const killedAt = Date.now();
  process.kill(first.pid, 'SIGKILL');
  // The dead one's daemon.json stays until the new one writes its own.
  let second;
  const isNew = () => {
    try {
      second = JSON.parse(readFileSync(join(env.JLM_HOME, 'daemon.json'), 'utf8'));
    } catch {
      return false; // being written
    }
    return second.pid !== first.pid;
  };
  if (!(await until(isNew, 20_000))) fail('[respawn] no new service within 20 s of the sidecar being killed');
  await apiOk(second);
  if (!(await until(() => using(second.port), 10_000))) fail('[respawn] the app did not load the UI from the new service');
  if (log.split('jlm: starting the core service').length !== 3) fail('[respawn] the service was not started exactly once more');
  console.log(`[respawn] a new service was in use ${Date.now() - killedAt} ms after the sidecar was killed`);
  writeFileSync(quitFile, '');
  if (!(await within(exited, 8000))) fail('[respawn] the app did not exit within 8 s of Quit');
  if (alive(second.pid)) fail(`[respawn] sidecar ${second.pid} still running after the app quit`);
  if (existsSync(join(env.JLM_HOME, 'daemon.json'))) fail('[respawn] daemon.json left behind: the new sidecar did not stop gracefully');
}
console.log('SMOKE PASS: quit stops the sidecar gracefully, a killed app\'s sidecar stops itself, an early-exited sidecar is left alone, a killed sidecar is started again');
