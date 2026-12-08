import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import { PROCESS_SUITE } from './helpers/timeouts.js';
import { exec, reapLeftoverGroups, liveFile, liveDir, processStart, processStartAsync, killTreeNow } from '../src/exec.js';

const savedHome = process.env.JLM_HOME;
let home = '';
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jlm-home-'));
  process.env.JLM_HOME = home;
});
afterEach(() => {
  if (savedHome === undefined) delete process.env.JLM_HOME;
  else process.env.JLM_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});
const pgidOf = (pid: number) => Number(execFileSync('ps', ['-o', 'pgid=', '-p', String(pid)], { encoding: 'utf8' }).trim());

describe('exec', PROCESS_SUITE, () => {
  it('does not raise EPIPE when the child exits without reading a large stdin', async () => {
    const errors: unknown[] = [];
    const onErr = (e: unknown) => errors.push(e);
    process.on('uncaughtException', onErr);
    try {
      for (let i = 0; i < 5; i++) {
        const r = await exec(process.execPath, ['-e', 'process.exit(0)'], { input: 'x'.repeat(4 * 1024 * 1024) });
        expect(r.code).toBe(0);
      }
      await new Promise((res) => setTimeout(res, 50));
    } finally {
      process.off('uncaughtException', onErr);
    }
    expect(errors).toEqual([]);
  });

  it('rejects with ENOENT for a missing binary', async () => {
    await expect(exec('definitely-not-a-real-binary-jlm', [])).rejects.toMatchObject({ code: 'ENOENT' });
  });

  // A killed process can linger as a zombie until its new parent reaps it (slow under load); that counts as gone.
  const alive = (pid: number) => {
    try {
      process.kill(pid, 0);
    } catch {
      return false;
    }
    try {
      return !execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' }).trim().startsWith('Z');
    } catch {
      return false;
    }
  };
  const waitFor = async (f: () => boolean, ms: number) => {
    const end = Date.now() + ms;
    while (Date.now() < end) {
      if (f()) return true;
      await new Promise((r) => setTimeout(r, 50));
    }
    return f();
  };
  const unix = process.platform !== 'win32';

  it.runIf(unix)('cancel kills the process tree', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-exec-'));
    const pidFile = join(dir, 'child.pid');
    const ac = new AbortController();
    const started = Date.now();
    const p = exec('sh', ['-c', `sleep 30 & echo $! > ${pidFile}; echo $$ >> ${pidFile}; wait`], { signal: ac.signal });
    expect(await waitFor(() => readFileSync(pidFile, { encoding: 'utf8', flag: 'a+' }).trim().split('\n').length === 2, 3000)).toBe(true);
    const [child, shell] = readFileSync(pidFile, 'utf8').trim().split('\n').map(Number);
    expect(alive(child) && alive(shell)).toBe(true);
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORT_ERR' });
    expect(await waitFor(() => !alive(child) && !alive(shell), 6000)).toBe(true);
    expect(Date.now() - started).toBeLessThan(7000);
    rmSync(dir, { recursive: true });
  }, 10_000);

  it('rejects at once when the signal is already aborted', async () => {
    const ac = new AbortController();
    ac.abort();
    await expect(exec(process.execPath, ['-e', 'setTimeout(()=>{},10000)'], { signal: ac.signal })).rejects.toMatchObject({ code: 'ABORT_ERR' });
  });

  it.runIf(unix)('timeout escalates to SIGKILL', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-exec-'));
    const pidFile = join(dir, 'pid');
    // ignores SIGTERM, so only the SIGKILL escalation can end it
    const p = exec('sh', ['-c', `trap '' TERM; echo $$ > ${pidFile}; while :; do sleep 0.1; done`], { timeoutMs: 300 });
    const started = Date.now();
    await expect(p).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    const took = Date.now() - started;
    expect(took).toBeGreaterThanOrEqual(4500);
    expect(took).toBeLessThan(8000);
    const pid = Number(readFileSync(pidFile, 'utf8'));
    expect(await waitFor(() => !alive(pid), 1000)).toBe(true);
    rmSync(dir, { recursive: true });
  }, 12_000);

  it('maxOutputBytes keeps the last N bytes', async () => {
    const r = await exec(process.execPath, ['-e', 'process.stdout.write("a".repeat(100000) + "TAIL-END"); process.stderr.write("b".repeat(50000) + "ERR-END")'], { maxOutputBytes: 10 });
    expect(r.code).toBe(0);
    expect(r.stdout).toBe('aaTAIL-END');
    expect(r.stderr).toBe('bbbERR-END');
    const full = await exec(process.execPath, ['-e', 'process.stdout.write("x".repeat(70000))']);
    expect(full.stdout.length).toBe(70000);
  });

  it('existing callers still get stdout, exit code and stdin', async () => {
    const r = await exec(process.execPath, ['-e', 'process.stdin.pipe(process.stdout); process.stdin.on("end",()=>process.exit(3))'], { input: 'hello', timeoutMs: 5000 });
    expect(r).toEqual({ code: 3, stdout: 'hello', stderr: '' });
  });

  it.runIf(unix)('a default exec child stays in our process group; killTree gets its own', async () => {
    const own = pgidOf(process.pid);
    const plain = await exec('sh', ['-c', 'ps -o pgid= -p $$']);
    expect(Number(plain.stdout.trim())).toBe(own);
    const tree = await exec('sh', ['-c', 'echo $$; ps -o pgid= -p $$'], { killTree: true });
    const [pid, pgid] = tree.stdout.trim().split(/\s+/).map(Number);
    expect(pgid).toBe(pid);
    expect(pgid).not.toBe(own);
  });

  it.runIf(unix)('records live killTree groups with owner and start time, and drops them once gone', async () => {
    const ac = new AbortController();
    const p = exec('sh', ['-c', 'sleep 30'], { signal: ac.signal });
    const read = () => JSON.parse(readFileSync(liveFile(), 'utf8'));
    expect(await waitFor(() => existsSync(liveFile()) && read().groups.length === 1, 3000)).toBe(true);
    const rec = read();
    expect(rec.owner).toEqual({ pid: process.pid, start: processStart(process.pid) });
    expect(rec.groups[0]).toMatchObject({ pid: expect.any(Number), cmd: 'sh', start: processStart(rec.groups[0].pid) });
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORT_ERR' });
    // The group goes on SIGTERM (cooperative child), so the entry is dropped well before the SIGKILL timer (5 s). Not
    // at the very moment the promise rejects: Linux's sh (dash) forks `sleep`, which may still be exiting.
    const t0 = Date.now();
    expect(await waitFor(() => !existsSync(liveFile()), 2000)).toBe(true);
    expect(Date.now() - t0).toBeLessThan(2500);
  });

  /** A node script that starts a grandchild in its own process group (like Claude Code's Bash tool) and reports its pid. */
  function nestedScript(dir: string, onTerm: 'ignore' | 'exit') {
    const script = join(dir, 'agent.cjs');
    writeFileSync(
      script,
      `const { spawn } = require('node:child_process');
const g = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
${onTerm === 'ignore' ? "process.on('SIGTERM', () => {});" : "process.on('SIGTERM', () => process.exit(0));"}
process.stdout.write(String(g.pid) + '\\n');
setInterval(() => {}, 1000);`,
    );
    return script;
  }
  const pgidOrGone = (pid: number) => {
    try {
      return pgidOf(pid);
    } catch {
      return undefined;
    }
  };

  it.runIf(unix)('cancel escalation kills a grandchild that runs in its own process group (ppid walk)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-nest-'));
    let out = '';
    const ac = new AbortController();
    const p = exec(process.execPath, [nestedScript(dir, 'ignore')], { signal: ac.signal, killGraceMs: 300, onData: (c) => (out += c) });
    expect(await waitFor(() => /\d+\n/.test(out), 5000)).toBe(true);
    const grand = Number(out.trim());
    expect(alive(grand)).toBe(true);
    expect(pgidOrGone(grand)).toBe(grand); // its own group, outside the killTree group
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORT_ERR' });
    expect(await waitFor(() => !alive(grand), 10_000)).toBe(true);
    rmSync(dir, { recursive: true });
  }, 15_000);

  it.runIf(unix)('an agent that exits on SIGTERM but leaves its own-group child behind: the child is killed after the grace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-nest-'));
    let out = '';
    const ac = new AbortController();
    const p = exec(process.execPath, [nestedScript(dir, 'exit')], { signal: ac.signal, killGraceMs: 300, onData: (c) => (out += c) });
    expect(await waitFor(() => /\d+\n/.test(out), 5000)).toBe(true);
    const grand = Number(out.trim());
    ac.abort();
    await expect(p).rejects.toMatchObject({ code: 'ABORT_ERR' });
    expect(await waitFor(() => !alive(grand), 10_000)).toBe(true);
    rmSync(dir, { recursive: true });
  }, 15_000);

  it.runIf(unix)('on a quit signal: SIGTERM first (the agent may clean up), interrupted runs reject as interrupted', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-sig-'));
    const entry = join(dir, 'entry.ts');
    const termFile = join(dir, 'term');
    const resFile = join(dir, 'res');
    writeFileSync(entry, `import { writeFileSync } from 'node:fs';
import { exec, quitRequested } from ${JSON.stringify(new URL('../src/exec.ts', import.meta.url).pathname)};
process.on('SIGTERM', () => {}); // an owner with its own quit path
exec('sh', ['-c', "trap 'echo got > ${termFile}; exit 0' TERM; while :; do sleep 0.1; done"], { killTree: true })
  .catch((e) => writeFileSync(${JSON.stringify(resFile)}, JSON.stringify({ code: e.code, interrupted: !!e.interrupted, quit: quitRequested() })))
  .finally(() => setTimeout(() => process.exit(0), 50));
setInterval(() => {}, 1000);`);
    buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(dir, 'parent.mjs'), logLevel: 'silent' });
    const parent = spawn(process.execPath, [join(dir, 'parent.mjs')], { env: { ...process.env, JLM_HOME: home }, stdio: 'ignore' });
    await waitFor(() => existsSync(join(home, 'live', `${parent.pid}.json`)), 5000);
    await new Promise((r) => setTimeout(r, 200));
    parent.kill('SIGTERM');
    expect(await waitFor(() => existsSync(resFile), 5000)).toBe(true);
    expect(readFileSync(termFile, 'utf8').trim()).toBe('got');
    expect(JSON.parse(readFileSync(resFile, 'utf8'))).toEqual({ code: 'ABORT_ERR', interrupted: true, quit: true });
    rmSync(dir, { recursive: true });
  }, 15_000);

  it.runIf(unix)('a killTree child is killed when the parent gets SIGTERM', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-sig-'));
    const entry = join(dir, 'entry.ts');
    const pidFile = join(dir, 'pid');
    writeFileSync(entry, `import { exec } from ${JSON.stringify(new URL('../src/exec.ts', import.meta.url).pathname)};
exec('sh', ['-c', 'sleep 30 & echo $! > ${pidFile}; wait'], { killTree: true }).catch(() => {});`);
    buildSync({ entryPoints: [entry], bundle: true, platform: 'node', format: 'esm', outfile: join(dir, 'parent.mjs'), logLevel: 'silent' });
    const parent = spawn(process.execPath, [join(dir, 'parent.mjs')], { env: { ...process.env, JLM_HOME: home }, stdio: 'ignore' });
    expect(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '', 5000)).toBe(true);
    const sleeper = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(sleeper)).toBe(true);
    const exited = new Promise<NodeJS.Signals | null>((r) => parent.on('exit', (_c, sig) => r(sig)));
    parent.kill('SIGTERM');
    // re-raised after cleanup, so the parent still dies of SIGTERM
    expect(await exited).toBe('SIGTERM');
    expect(await waitFor(() => !alive(sleeper), 5000)).toBe(true);
    rmSync(dir, { recursive: true });
  }, 15_000);

  const record = (owner: { pid: number; start?: string }, groups: { pid: number; start?: string; cmd?: string }[]) => {
    mkdirSync(liveDir(), { recursive: true });
    writeFileSync(liveFile(owner.pid), JSON.stringify({ owner, groups }));
  };
  /** A pid of a process that has exited. */
  const deadPid = async () => {
    const c = spawn('true', [], { stdio: 'ignore' });
    await new Promise((r) => c.on('exit', r));
    return c.pid!;
  };

  it.runIf(unix)('reapLeftoverGroups kills groups of a dead owner whose leader start time matches, then removes the record', async () => {
    const leftover = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    const bystander = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    await waitFor(() => processStart(bystander.pid!) !== undefined, 1000);
    const owner = await deadPid();
    // a recorded pid whose start time no longer matches (pid reused) is left alone
    record({ pid: owner, start: 'Mon Jan  1 00:00:00 2001' }, [
      { pid: leftover.pid!, start: processStart(leftover.pid!), cmd: 'sleep' },
      { pid: bystander.pid!, start: 'Mon Jan  1 00:00:00 2001', cmd: 'claude' },
    ]);
    reapLeftoverGroups();
    expect(await waitFor(() => !alive(leftover.pid!), 10_000)).toBe(true);
    expect(alive(bystander.pid!)).toBe(true);
    expect(existsSync(liveFile(owner))).toBe(false);
    bystander.kill('SIGKILL');
  });

  it.runIf(unix)('reapLeftoverGroups leaves the groups of a live owner (another JustLikeMe process) alone', async () => {
    const ownerProc = spawn('sleep', ['30'], { stdio: 'ignore' });
    const group = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    await waitFor(() => processStart(ownerProc.pid!) !== undefined && processStart(group.pid!) !== undefined, 1000);
    record({ pid: ownerProc.pid!, start: processStart(ownerProc.pid!) }, [{ pid: group.pid!, start: processStart(group.pid!), cmd: 'sh' }]);
    reapLeftoverGroups();
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(group.pid!)).toBe(true);
    expect(existsSync(liveFile(ownerProc.pid!))).toBe(true);
    // the same pid with another start time is a different (dead) owner: reaped
    record({ pid: ownerProc.pid!, start: 'Mon Jan  1 00:00:00 2001' }, [{ pid: group.pid!, start: processStart(group.pid!), cmd: 'sh' }]);
    reapLeftoverGroups();
    expect(await waitFor(() => !alive(group.pid!), 10_000)).toBe(true);
    ownerProc.kill('SIGKILL');
  });

  it.runIf(unix)('reapLeftoverGroups kills the leader\'s descendants in other process groups', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-reap-'));
    let out = '';
    const leader = spawn(process.execPath, [nestedScript(dir, 'ignore')], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
    leader.stdout!.on('data', (d) => (out += d));
    expect(await waitFor(() => /\d+\n/.test(out), 5000)).toBe(true);
    const grand = Number(out.trim());
    record({ pid: await deadPid() }, [{ pid: leader.pid!, start: processStart(leader.pid!), cmd: 'claude' }]);
    reapLeftoverGroups();
    expect(await waitFor(() => !alive(leader.pid!) && !alive(grand), 10_000)).toBe(true);
    rmSync(dir, { recursive: true });
  });

  it.runIf(unix)('reapLeftoverGroups kills a group whose leader died but whose members remain', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-reap-'));
    const pidFile = join(dir, 'pid');
    const leader = spawn('sh', ['-c', `sleep 30 & echo $! > ${pidFile}`], { detached: true, stdio: 'ignore' });
    await new Promise((r) => leader.on('exit', r));
    expect(await waitFor(() => existsSync(pidFile) && readFileSync(pidFile, 'utf8').trim() !== '', 3000)).toBe(true);
    const member = Number(readFileSync(pidFile, 'utf8'));
    expect(alive(member)).toBe(true);
    record({ pid: await deadPid() }, [{ pid: leader.pid!, start: 'Mon Jan  1 00:00:00 2001', cmd: 'sh' }]);
    reapLeftoverGroups();
    expect(await waitFor(() => !alive(member), 10_000)).toBe(true);
    rmSync(dir, { recursive: true });
  });

  it.runIf(unix)('processStart does not depend on the caller\'s locale or time zone', () => {
    const saved = { TZ: process.env.TZ, LC_ALL: process.env.LC_ALL, LANG: process.env.LANG };
    try {
      process.env.TZ = 'Asia/Tokyo';
      process.env.LC_ALL = 'de_DE.UTF-8';
      const a = processStart(process.pid);
      process.env.TZ = 'America/Los_Angeles';
      process.env.LC_ALL = 'fr_FR.UTF-8';
      const b = processStart(process.pid);
      expect(a).toBeDefined();
      expect(a).toBe(b);
    } finally {
      for (const [k, v] of Object.entries(saved)) if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  });

  it.runIf(unix)('processStartAsync reads the same start time without blocking', async () => {
    expect(await processStartAsync(process.pid)).toBe(processStart(process.pid));
    expect(await processStartAsync(-1)).toBeUndefined();
    expect(await processStartAsync(await deadPid())).toBeUndefined();
  });

  it.runIf(unix)('killTreeNow leaves a reused pid alone: the leader must have the recorded start time', async () => {
    const p = spawn('sleep', ['30'], { detached: true, stdio: 'ignore' });
    await waitFor(() => processStart(p.pid!) !== undefined, 1000);
    killTreeNow(p.pid!, [], 'Mon Jan  1 00:00:00 2001');
    await new Promise((r) => setTimeout(r, 200));
    expect(alive(p.pid!)).toBe(true);
    killTreeNow(p.pid!, [], processStart(p.pid!));
    expect(await waitFor(() => !alive(p.pid!), 10_000)).toBe(true);
  });

  it('reapLeftoverGroups removes the old owner-less live-pids.json without killing anything', () => {
    writeFileSync(join(home, 'live-pids.json'), JSON.stringify([{ pid: process.pid, cmd: 'node' }]));
    reapLeftoverGroups();
    expect(existsSync(join(home, 'live-pids.json'))).toBe(false);
  });

  it('onData does not split multibyte characters across chunks', async () => {
    const chunks: string[] = [];
    const script = "const b=Buffer.from('héllo€');process.stdout.write(b.subarray(0,2));setTimeout(()=>process.stdout.write(b.subarray(2)),100)";
    await exec(process.execPath, ['-e', script], { onData: (c) => chunks.push(c) });
    expect(chunks.join('')).toBe('héllo€');
    expect(chunks.join('')).not.toContain('\uFFFD');
  });
});
