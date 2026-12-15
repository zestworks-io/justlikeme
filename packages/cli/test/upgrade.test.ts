// `jlm upgrade` with the real npm: a made-up registry on this machine has a newer version, and the copy installed in a
// scratch prefix replaces itself. Nothing global is touched.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';
import { installation } from '../src/upgrade.js';

const PKG = join(__dirname, '..');
const HERE = (JSON.parse(readFileSync(join(PKG, 'package.json'), 'utf8')) as { version: string }).version;
const NEXT = '99.0.0';
const win = process.platform === 'win32';

describe('installation', () => {
  const at = (file: string, exists = false) => {
    const i = installation(file, () => exists);
    return 'args' in i ? [i.how, ...i.args('1.2.3')].join(' ') : i.how;
  };
  it('knows the package manager this copy came from, and names its prefix for npm', () => {
    expect(at('/opt/homebrew/lib/node_modules/justlikeme/dist/jlm.mjs')).toBe('npm install -g --prefix /opt/homebrew justlikeme@1.2.3');
    expect(at('/Users/a/.nvm/versions/node/v22.1.0/lib/node_modules/justlikeme/dist/jlm.mjs')).toContain('--prefix /Users/a/.nvm/versions/node/v22.1.0 ');
    expect(at('C:\\Users\\a b\\AppData\\Roaming\\npm\\node_modules\\justlikeme\\dist\\jlm.mjs', true)).toBe('npm install -g --prefix C:/Users/a b/AppData/Roaming/npm justlikeme@1.2.3');
    expect(at('/Users/a/Library/pnpm/global/5/.pnpm/justlikeme@0.2.0/node_modules/justlikeme/dist/jlm.mjs')).toBe('pnpm add -g justlikeme@1.2.3');
    expect(at('/Users/a/.bun/install/global/node_modules/justlikeme/dist/jlm.mjs')).toBe('bun add -g justlikeme@1.2.3');
    expect(at('/Users/a/.config/yarn/global/node_modules/justlikeme/dist/jlm.mjs')).toBe('yarn global add justlikeme@1.2.3');
  });
  it('leaves alone a copy it should not replace', () => {
    expect(at('/Users/a/.npm/_npx/ab12/node_modules/justlikeme/dist/jlm.mjs')).toBe('npx');
    expect(at('/Users/a/code/justlikeme/packages/cli/dist/jlm.mjs')).toBe('source');
    expect(at('/Users/a/code/app/node_modules/justlikeme/dist/jlm.mjs')).toBe('local');
  });
});

describe('jlm upgrade', () => {
  let root: string;
  let env: Record<string, string>;
  let cli: string;
  let registry: Server;
  let latest: string;

  function run(cmd: string, args: string[], shell = false): Promise<{ code: number | null; out: string; err: string }> {
    return new Promise((resolve) => {
      const c = spawn(cmd, args, { env, cwd: root, shell });
      let out = '';
      let err = '';
      c.stdout.on('data', (b) => (out += b));
      c.stderr.on('data', (b) => (err += b));
      c.on('close', (code) => resolve({ code, out, err }));
    });
  }
  const jlm = (...args: string[]) => run(process.execPath, [cli, ...args]);
  const npm = async (...args: string[]) => {
    const r = await run('npm', args, win);
    expect(r.code, r.err).toBe(0);
    return r;
  };
  const service = () => JSON.parse(readFileSync(join(env.JLM_HOME, 'daemon.json'), 'utf8')) as { pid: number; version: string; by: string };

  beforeEach(async () => {
    root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-up-')));
    latest = NEXT;
    const tarballs = new Map<string, Buffer>();
    registry = createServer((req, res) => {
      const url = `http://${req.headers.host}`;
      const path = new URL(req.url!, url).pathname;
      if (path.endsWith('.tgz')) return void res.end(tarballs.get(path.slice(1, -4)));
      const manifest = (v: string) => ({ name: 'justlikeme', version: v, bin: { jlm: 'dist/jlm.mjs' }, dist: { tarball: `${url}/${v}.tgz`, shasum: createHash('sha1').update(tarballs.get(v)!).digest('hex') } });
      if (path === '/justlikeme/latest') return void res.end(JSON.stringify({ version: latest }));
      if (path === '/justlikeme') return void res.setHeader('content-type', 'application/json').end(JSON.stringify({ name: 'justlikeme', 'dist-tags': { latest }, versions: Object.fromEntries([...tarballs.keys()].map((v) => [v, manifest(v)])) }));
      res.writeHead(404).end('{}');
    });
    await new Promise<void>((r) => registry.listen(0, '127.0.0.1', r));
    const home = join(root, 'home');
    mkdirSync(home);
    const { npm_config_prefix: _, ...outer } = process.env as Record<string, string>;
    env = {
      ...outer, HOME: home, USERPROFILE: home, JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(home, '.claude'), CODEX_HOME: join(home, '.codex'),
      npm_config_registry: `http://127.0.0.1:${(registry.address() as AddressInfo).port}`, npm_config_cache: join(root, 'cache'), npm_config_update_notifier: 'false', npm_config_audit: 'false',
    };
    // This build, and the same one calling itself a newer version.
    for (const v of [HERE, NEXT]) {
      const dir = join(root, v);
      mkdirSync(join(dir, 'dist'), { recursive: true });
      cpSync(join(PKG, 'dist', 'ui', 'index.html'), join(dir, 'dist', 'ui', 'index.html'));
      writeFileSync(join(dir, 'dist', 'jlm.mjs'), readFileSync(join(PKG, 'dist', 'jlm.mjs'), 'utf8').replaceAll(`"${HERE}"`, `"${v}"`));
      writeFileSync(join(dir, 'package.json'), JSON.stringify({ name: 'justlikeme', version: v, type: 'module', bin: { jlm: 'dist/jlm.mjs' } }));
      await npm('pack', dir, '--pack-destination', root);
      tarballs.set(v, readFileSync(join(root, `justlikeme-${v}.tgz`)));
    }
    const prefix = join(root, 'prefix');
    await npm('install', '-g', '--prefix', prefix, `justlikeme@${HERE}`);
    cli = join(prefix, ...(win ? [] : ['lib']), 'node_modules', 'justlikeme', 'dist', 'jlm.mjs');
    expect((await jlm('--version')).out.trim()).toBe(HERE);
  }, 120_000);

  afterEach(async () => {
    if (existsSync(join(env.JLM_HOME, 'daemon.json')))
      try {
        process.kill(service().pid);
        await new Promise((r) => setTimeout(r, 1500));
      } catch {
        /* gone */
      }
    registry.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
  }, 30_000);

  it('looks with --check, then replaces itself and restarts the background service on the new version', { timeout: 120_000 }, async () => {
    // As `jlm ui` starts it.
    const d = spawn(process.execPath, [cli, 'daemon'], { env: { ...env, JLM_BACKGROUND: '1' }, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(env.JLM_HOME, 'daemon.json')); i++) await new Promise((r) => setTimeout(r, 100));
    expect(service()).toMatchObject({ pid: d.pid, version: HERE, by: 'background' });

    const look = await jlm('upgrade', '--check');
    expect(look.code).toBe(0);
    expect(look.out).toContain(`${HERE} → ${NEXT} (available)`);
    expect(look.out).toContain('Run jlm upgrade to install.');
    expect((await jlm('--version')).out.trim()).toBe(HERE);
    expect(service().pid).toBe(d.pid);

    const r = await jlm('upgrade');
    expect(r.err).toBe('');
    expect(r.code).toBe(0);
    expect(r.out).toMatch(new RegExp(`jlm +${HERE} → ${NEXT} \\(updated\\)\\nService +${HERE} → ${NEXT} \\(updated\\)`));
    expect((await jlm('--version')).out.trim()).toBe(NEXT);
    expect(service()).toMatchObject({ version: NEXT, by: 'background' });
    expect(service().pid).not.toBe(d.pid);
    expect((await jlm('upgrade')).out).toMatch(/^jlm +99\.0\.0 \(newest version\)/);
  });

  it('when the install fails says why, exits 1, and leaves jlm working; a daemon in a terminal is left to you', { timeout: 120_000 }, async () => {
    latest = '99.1.0'; // named by the registry, but not there
    const bad = await jlm('upgrade', '--json');
    expect(bad.code).toBe(1);
    expect(JSON.parse(bad.out).parts[0]).toMatchObject({ name: 'jlm', state: 'failed', text: expect.stringContaining('justlikeme@99.1.0') });
    expect((await jlm('--version')).out.trim()).toBe(HERE);

    latest = NEXT;
    const d = spawn(process.execPath, [cli, 'daemon'], { env, stdio: 'ignore' });
    for (let i = 0; i < 100 && !existsSync(join(env.JLM_HOME, 'daemon.json')); i++) await new Promise((r) => setTimeout(r, 100));
    const r = await jlm('upgrade');
    expect(r.out).toContain('Stop jlm daemon in its terminal and start it again.');
    expect(service().pid).toBe(d.pid);
  });

  it('does nothing while learning is running, which a restart would cut short', { timeout: 60_000 }, async () => {
    // A stand-in service that says it is learning; its pid is a process of ours that must survive.
    const busy = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
    const fake = createServer((req, res) => void res.end(JSON.stringify(req.url === '/api/status' ? { learning: { running: true } } : {})));
    await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r));
    try {
      mkdirSync(env.JLM_HOME, { recursive: true });
      writeFileSync(join(env.JLM_HOME, 'daemon.json'), JSON.stringify({ pid: busy.pid, port: (fake.address() as AddressInfo).port, token: 'x', version: HERE, by: 'background' }));
      const r = await jlm('upgrade');
      expect(r.code).toBe(1);
      expect(r.err).toContain('learning is running');
      expect((await jlm('--version')).out.trim()).toBe(HERE);
      expect(busy.exitCode ?? busy.signalCode).toBeNull();
      expect((await jlm('upgrade', '--check')).code).toBe(0);
    } finally {
      busy.kill();
      fake.close();
      rmSync(join(env.JLM_HOME, 'daemon.json'), { force: true });
    }
  });

  it('says so when npm cannot be reached', async () => {
    env.npm_config_registry = 'http://127.0.0.1:1';
    const r = await jlm('upgrade');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/^jlm: could not reach npm/);
  });
});
