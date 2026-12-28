import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, readFileSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { startDaemon, readDaemonInfo } from '../src/daemon.js';
import { quitHandlers, FORCED_EXIT_CODE } from '../src/quit.js';
import { Core } from '../src/core.js';
import { processStart } from '../src/exec.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-d-');

describe('startDaemon', () => {



  // Waits out the 5 s shutdown grace on purpose.

  it('a second stop() waits for the first (a second quit trigger must not exit mid-shutdown)', async () => {
    const root = home.root();
    const d = await startDaemon({ tickMs: 0 });
    const a = d.stop();
    const b = d.stop();
    expect(b).toBe(a);
    await b;
    expect(existsSync(join(root, 'jlm', 'daemon.json'))).toBe(false);
  });

  it('writes daemon.json (0600), serves the API, refuses a second instance, and cleans up on stop', async () => {
    const root = home.root();
    const d = await startDaemon({ tickMs: 0, version: '0.3.0', by: 'terminal' });
    const f = join(root, 'jlm', 'daemon.json');
    const info = JSON.parse(readFileSync(f, 'utf8'));
    expect(info).toEqual({ pid: process.pid, port: d.port, token: d.token, version: '0.3.0', by: 'terminal' });
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o600);
    expect(readDaemonInfo()).toEqual(info);
    const r = await fetch(`http://127.0.0.1:${d.port}/api/config`, { headers: { 'x-jlm-token': d.token } });
    expect(r.status).toBe(200);
    await expect(startDaemon({ tickMs: 0 })).rejects.toThrow(/already running/);
    await d.stop();
    expect(existsSync(f)).toBe(false);
  });


  it('two starting at once take turns: one runs, the other finds it running', { timeout: 20_000 }, async () => {
    const root = home.root();
    // Another process that is starting holds the lock.
    const other = spawn('sleep', ['30'], { stdio: 'ignore' });
    mkdirSync(join(root, 'jlm'), { recursive: true });
    const lock = join(root, 'jlm', 'daemon.lock');
    writeFileSync(lock, `${other.pid} ${Date.now()} x`);
    await expect(startDaemon({ tickMs: 0 })).rejects.toThrow(/already running/);
    expect(existsSync(join(root, 'jlm', 'daemon.json'))).toBe(false);
    // It died while starting: its lock holds nobody up, and ours is gone once we run.
    other.kill('SIGKILL');
    await new Promise((r) => other.on('exit', r));
    const d = await startDaemon({ tickMs: 0 });
    expect(existsSync(lock)).toBe(false);
    await d.stop();
  });

  it.runIf(process.platform !== 'win32')('kills process groups a crashed daemon left running, then clears its record', async () => {
    const root = home.root();
    mkdirSync(join(root, 'jlm'), { recursive: true });
    const left = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const dead = spawn('true', [], { stdio: 'ignore' });
    await new Promise((r) => dead.on('exit', r));
    await new Promise((r) => setTimeout(r, 100));
    mkdirSync(join(root, 'jlm', 'live'), { recursive: true });
    const file = join(root, 'jlm', 'live', `${dead.pid}.json`);
    writeFileSync(file, JSON.stringify({ owner: { pid: dead.pid, start: 'Mon Jan  1 00:00:00 2001' }, groups: [{ pid: left.pid, start: processStart(left.pid!), cmd: 'sleep' }] }));
    const d = await startDaemon({ tickMs: 0 });
    const gone = await new Promise<boolean>((r) => {
      const t = setInterval(() => {
        try {
          process.kill(left.pid!, 0);
        } catch {
          clearInterval(t);
          r(true);
        }
      }, 50);
      setTimeout(() => (clearInterval(t), r(false)), 3000);
    });
    expect(gone).toBe(true);
    expect(existsSync(file)).toBe(false);
    await d.stop();
  });
});

describe('quitHandlers', () => {
  const deferred = () => {
    let resolve!: () => void;
    const p = new Promise<void>((r) => (resolve = r));
    return { p, resolve };
  };

  it('stdin end then close share one graceful stop, then exit 0', async () => {
    const d = deferred();
    const exits: number[] = [];
    let stops = 0;
    const q = quitHandlers({ stop: () => (stops++, d.p), exit: (c) => exits.push(c) });
    q.stdinEnded();
    q.stdinEnded();
    expect(stops).toBe(1);
    expect(exits).toEqual([]);
    d.resolve();
    await d.p;
    await new Promise((r) => setImmediate(r));
    expect(exits).toEqual([0]);
  });

  it('a first signal stops gracefully; a second one runs the sync cleanup and exits at once', () => {
    const d = deferred();
    const exits: number[] = [];
    const cleaned: string[] = [];
    const q = quitHandlers({ stop: () => d.p, exit: (c) => exits.push(c), cleanupSync: () => cleaned.push('x') });
    q.signal();
    expect(exits).toEqual([]);
    q.signal();
    expect(cleaned).toEqual(['x']);
    expect(exits).toEqual([FORCED_EXIT_CODE]);
  });

  it('a signal after stdin closed (shutdown already running) force-exits too, even if the cleanup throws', () => {
    const exits: number[] = [];
    const q = quitHandlers({
      stop: () => new Promise(() => {}),
      exit: (c) => exits.push(c),
      cleanupSync: () => {
        throw new Error('best effort');
      },
    });
    q.stdinEnded();
    q.signal();
    expect(exits).toEqual([FORCED_EXIT_CODE]);
  });
});

describe('daemon stop', () => {
  it('shuts core down (aborting its model runs) before closing the server and the database', async () => {
    const d = await startDaemon({ tickMs: 0 });
    const spy = vi.spyOn(Core.prototype, 'shutdown');
    await d.stop();
    expect(spy).toHaveBeenCalledTimes(1);
    expect(existsSync(join(home.root(), 'jlm', 'daemon.json'))).toBe(false);
    spy.mockRestore();
  });

  it('does not wait for an HTTP request in flight (a slow /api/status from the UI)', { timeout: 15_000 }, async () => {
    const d = await startDaemon({ tickMs: 0 });
    (d.core as any).status = () => new Promise(() => {});
    const pending = fetch(`http://127.0.0.1:${d.port}/api/status`, { headers: { 'x-jlm-token': d.token } }).catch(() => 'closed');
    await new Promise((r) => setTimeout(r, 200));
    const t0 = Date.now();
    await d.stop();
    expect(Date.now() - t0).toBeLessThan(2500);
    expect(await pending).toBe('closed');
  });

  it('cleanupSync removes our daemon.json', async () => {
    const d = await startDaemon({ tickMs: 0 });
    d.cleanupSync();
    expect(existsSync(join(home.root(), 'jlm', 'daemon.json'))).toBe(false);
    await d.stop();
  });
});
