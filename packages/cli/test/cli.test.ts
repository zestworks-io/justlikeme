import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, chmodSync, existsSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { openDb, PlaybookStore } from '@justlikeme/core';

const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
let root: string;
let env: Record<string, string>;

function jlm(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jlm-cli-'));
  const bin = join(root, 'bin');
  mkdirSync(bin);
  const fakeClaude = join(bin, 'claude');
  writeFileSync(fakeClaude, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "2.1.330 (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then echo \'{"loggedIn":true}\'; exit 0; fi\nexit 1\n');
  chmodSync(fakeClaude, 0o755);
  mkdirSync(join(root, 'claude'));
  env = {
    PATH: bin,
    HOME: root,
    JLM_HOME: join(root, 'jlm'),
    CLAUDE_CONFIG_DIR: join(root, 'claude'),
    CODEX_HOME: join(root, 'codex'),
  };
});

describe('jlm', () => {
  // The fake agent is a POSIX shell script.
  it.skipIf(process.platform === 'win32')('doctor --json lists every agent and gh, with hints', () => {
    const r = jlm('doctor', '--json');
    expect(r.code).toBe(0);
    const d = JSON.parse(r.out);
    expect(Object.keys(d).sort()).toEqual(['antigravity', 'claude', 'cline', 'codex', 'copilot', 'cursor', 'gemini', 'gh', 'kilo', 'opencode']);
    expect(d.claude).toMatchObject({ installed: true, loggedIn: true, version: '2.1.330' });
    expect(d.codex.installed).toBe(false);
    expect(d.gh.hint).toBeTruthy();
  });

  it.skipIf(process.platform === 'win32')('doctor ends with whether learning can run, and makes no data folder', () => {
    const r = jlm('doctor');
    expect(r.out).toMatch(/✓ Claude Code +2\.1\.330\n– Codex +not installed/);
    expect(r.out).toMatch(/Ready: learning can run through Claude Code\. Finish setup in the app: jlm ui\n$/);
    expect(existsSync(env.JLM_HOME)).toBe(false);
  });

  it.skipIf(process.platform === 'win32')('doctor warns when ANTHROPIC_API_KEY is set, without printing it', () => {
    env.ANTHROPIC_API_KEY = 'sk-ant-do-not-print';
    const text = jlm('doctor');
    expect(text.code).toBe(0);
    expect(text.out).toMatch(/! .*ANTHROPIC_API_KEY/);
    expect(text.out).not.toContain('sk-ant-do-not-print');
    const r = jlm('doctor', '--json');
    const d = JSON.parse(r.out);
    expect(d.claude.warnings).toEqual([expect.objectContaining({ code: 'anthropic-api-key' })]);
    expect(r.out).not.toContain('sk-ant-do-not-print');
  });

  it('apply --dry-run prints the diff and writes nothing', () => {
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')).upsert({
      id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes thank users', evidenceIds: [], confidence: 0.9, updatedAt: 'x',
    });
    db.close();
    process.env.JLM_HOME = prev;
    const r = jlm('apply', '--dry-run');
    expect(r.code).toBe(0);
    expect(r.out).toContain(join(root, 'claude', 'CLAUDE.md'));
    expect(r.out).toContain('+ - Release notes thank users');
    expect(existsSync(join(root, 'claude', 'CLAUDE.md'))).toBe(false);
  });

  it('uninstall takes out what apply wrote and deletes the data folder; --keep-data keeps it', { timeout: 30_000 }, () => {
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')).upsert({
      id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes thank users', evidenceIds: [], confidence: 0.9, updatedAt: 'x',
    });
    db.close();
    process.env.JLM_HOME = prev;
    const user = '# Mine\n';
    writeFileSync(join(root, 'claude', 'CLAUDE.md'), user);
    expect(jlm('apply').code).toBe(0);
    expect(readFileSync(join(root, 'claude', 'CLAUDE.md'), 'utf8')).toContain('Release notes thank users');

    const kept = jlm('uninstall', '--yes', '--keep-data', '--json');
    expect(kept.code).toBe(0);
    expect(readFileSync(join(root, 'claude', 'CLAUDE.md'), 'utf8')).toBe(user);
    expect(existsSync(join(root, 'claude', 'skills', 'jlm-release'))).toBe(false);
    expect(existsSync(env.JLM_HOME)).toBe(true);

    const r = jlm('uninstall', '--yes');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Left behind');
    expect(existsSync(env.JLM_HOME)).toBe(false);
  });

  it('export saves a playbook as a file, and import puts its rules in another Inbox', { timeout: 30_000 }, () => {
    expect(jlm('add', 'Release notes thank users', '--playbook', 'release').code).toBe(0);
    const out = join(root, 'files');
    const e = jlm('export', '--out', out);
    expect(e).toMatchObject({ code: 0, err: '' });
    const file = join(out, 'release.md');
    expect(e.out).toBe(`✓ ${file}  1 rule\n`);
    expect(readdirSync(out)).toEqual(['release.md']);
    // Never over a file that is there, unless told to.
    expect(jlm('export', 'release', '--out', out).err).toContain('already there: add --force');
    expect(jlm('export', 'Release', '--out', out, '--force').code).toBe(0);
    expect(jlm('export', 'voice', '--out', out)).toMatchObject({ code: 1, out: expect.stringContaining('no rules to export') });
    expect(jlm('export', 'nope', '--out', out).err).toContain('no playbook is called nope');

    env.JLM_HOME = join(root, 'other-computer');
    const other = join(root, 'notes.md');
    writeFileSync(other, '# Notes');
    // One wrong file: none is imported.
    expect(jlm('import', file, other)).toMatchObject({ code: 1, err: expect.stringContaining(`${other}: not a playbook exported from JustLikeMe`) });
    expect(jlm('import', file, '--dry-run').out).toContain('Nothing was added');
    expect(jlm('review', 'list').out).toContain('Nothing to review.');
    expect(jlm('import', file).out).toBe(`${file}  1 new suggestion in Release\n  + Release notes thank users (Rule, all projects)\n\nThey wait in your Inbox: jlm review\n`);
    expect(jlm('review', 'list').out).toMatch(/Release · All projects · imported from release\.md\n +Release notes thank users/);
    expect(jlm('import', file).out).toContain('– Release notes thank users (already in your Inbox or set aside)');
    expect(jlm('import').code).toBe(2);
  });

  it('ships the web UI inside the package', () => {
    expect(readFileSync(join(__dirname, '..', 'dist', 'ui', 'index.html'), 'utf8')).toContain('<title>JustLikeMe</title>');
  });

  it('exits 2 and points to the help for an unknown command', () => {
    const r = jlm('explode');
    expect(r.code).toBe(2);
    expect(r.err).toContain('unknown command: explode\nRun jlm --help');
  });

  it('help lists exactly the commands it has; others are unknown', { timeout: 30_000 }, () => {
    const help = jlm('--help').out;
    const cmds = [...new Set([...help.matchAll(/^  ([a-z]+)\b/gm)].map((m) => m[1]))];
    expect(cmds).toEqual(['ui', 'learn', 'review', 'rules', 'add', 'apply', 'undo', 'export', 'import', 'status', 'doctor', 'config', 'daemon', 'upgrade', 'uninstall']);
    expect(jlm('help').out).toBe(help);
    expect(jlm('nope').code).toBe(2);
    expect(jlm('--version').out.trim()).toBe(JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8')).version);
  });

  it.skipIf(process.platform === 'win32')('learn before onboarding reads sessions but never calls the agent', () => {
    const r = jlm('learn', '--json');
    expect(r.code).toBe(0);
    const run = JSON.parse(r.out);
    expect(run).toMatchObject({ task: 'learn', status: 'done' });
    expect(run.output).toMatch(/distill skipped until setup is finished/);
    expect(run.agentCalled).toBeFalsy();
  });

  it('status --json works without a daemon', () => {
    const r = jlm('status', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).counts).toEqual({ evidence: 0, pending: 0, covered: 0, waiting: 0, playbooks: 0, rules: 0, notFollowed: 0, overlaps: 0 });
  });

  it('uninstall leaves a JLM_HOME that is not JustLikeMe\'s, and creates nothing in it', { timeout: 30_000 }, () => {
    const precious = join(root, 'precious');
    mkdirSync(precious);
    writeFileSync(join(precious, 'thesis.txt'), 'years of work');
    env.JLM_HOME = precious;
    const r = jlm('uninstall', '--yes', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).data).toEqual({ path: precious, deleted: false });
    expect(readFileSync(join(precious, 'thesis.txt'), 'utf8')).toBe('years of work');
    expect(readdirSync(precious)).toEqual(['thesis.txt']);
  });

  it('uninstall never deletes an agent\'s home, even one that looks like a data folder', { timeout: 30_000 }, () => {
    const claude = join(root, 'claude');
    for (const f of ['jlm.db', 'config.json', '.justlikeme', 'settings.json']) writeFileSync(join(claude, f), '');
    env.JLM_HOME = claude;
    const r = jlm('uninstall', '--yes', '--json');
    expect(r.code).toBe(0);
    expect(JSON.parse(r.out).data.deleted).toBe(false);
    expect(existsSync(join(claude, 'settings.json'))).toBe(true);
  });

  it('uninstall refuses while the service\'s process is alive, even when it does not answer', () => {
    mkdirSync(env.JLM_HOME, { recursive: true });
    writeFileSync(join(env.JLM_HOME, 'jlm.db'), '');
    writeFileSync(join(env.JLM_HOME, 'daemon.json'), JSON.stringify({ pid: process.pid, port: 1, token: 'x' }));
    const r = jlm('uninstall', '--yes');
    expect(r.code).toBe(1);
    expect(r.err).toMatch(/JustLikeMe is running \(pid \d+/);
    expect(existsSync(join(env.JLM_HOME, 'jlm.db'))).toBe(true);
  });

  it('apply with only changes that cannot be written makes no apply, says why and exits 1', { timeout: 30_000 }, () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')).upsert({
      id: 'r1', domain: 'release', type: 'rule', scope: `project:${elsewhere}`, text: 'Somewhere else', evidenceIds: [], confidence: 0.9, updatedAt: 'x',
    });
    db.close();
    process.env.JLM_HOME = prev;
    const r = jlm('apply');
    expect(r.out).toMatch(/^Nothing was written\.\nSkipped:\n.*elsewhere.*seen no session in this project/);
    expect(r.code).toBe(1);
    expect(jlm('apply', '--dry-run').out).toMatch(/skipped: .*seen no session[\s\S]*None of this can be written\.\n$/);
    const applies = join(env.JLM_HOME, 'apply');
    expect(existsSync(applies) ? readdirSync(applies).filter((n) => n !== 'apply.lock') : []).toEqual([]);
  });

  it('apply through the running service says that this shell\'s folder settings are not used', { timeout: 30_000 }, async () => {
    const d = spawn(process.execPath, [CLI, 'daemon'], { env, stdio: 'ignore' });
    try {
      const info = join(env.JLM_HOME, 'daemon.json');
      for (let i = 0; i < 100 && !existsSync(info); i++) await new Promise((r) => setTimeout(r, 100));
      expect(existsSync(info)).toBe(true);
      const r = await new Promise<{ code: number | null; err: string }>((resolve) => {
        const c = spawn(process.execPath, [CLI, 'apply', '--dry-run'], { env });
        let err = '';
        c.stderr.on('data', (b) => (err += b));
        c.on('close', (code) => resolve({ code, err }));
      });
      expect(r.code).toBe(0);
      expect(r.err).toMatch(/running JustLikeMe service.*: CLAUDE_CONFIG_DIR, CODEX_HOME set here are not used/);
    } finally {
      d.kill();
    }
  });
});
