import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb, PlaybookStore } from '@justlikeme/core';

/**
 * The interactive screens end to end: the built jlm in a pseudo-terminal (drive_tty.py), driven by keys as a person would,
 * each sent once the screen shows what it waits for. Then what was decided is read back through the plain commands.
 * POSIX only (a pseudo-terminal), and only where Python runs.
 */
const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
const canRun = process.platform !== 'win32' && spawnSync('python3', ['--version']).status === 0;

const DOWN = '\x1b[B';
const UP = '\x1b[A';
const END = '\x1b[F';
const ENTER = '\r';
const CTRL_C = '\x03';
/** Readline's "delete to the start of the line": clears the text an edit starts from. */
const CLEAR = '\x15';

/** What a person would read: no colors, no cursor moves. */
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[A-Za-z]`, 'g');
const plain = (s: string) => s.replace(ANSI, '').replace(/\r/g, '');

const id = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;

describe.skipIf(!canRun)('interactive screens, in a terminal', { timeout: 60_000 }, () => {
  let root: string;
  let env: Record<string, string>;
  let repo: string;

  /** Runs jlm with these arguments in a terminal, through these [wait for, then press] steps. */
  function drive(args: string[], steps: [string | string[], string][], cwd = root) {
    const spec = { argv: [process.execPath, CLI, ...args], env: { ...env, TERM: 'xterm-256color' }, cwd, steps, timeout: 15 };
    const r = spawnSync('python3', ['-I', join(__dirname, 'drive_tty.py'), JSON.stringify(spec)], { encoding: 'utf8' });
    if (r.status !== 0) throw new Error(r.stderr);
    const out = JSON.parse(r.stdout) as { output: string; code: number; failed: string | null };
    // A step that never saw what it waited for fails here, with what the screen showed.
    expect(out.failed, plain(out.output)).toBeNull();
    return { code: out.code, text: plain(out.output) };
  }
  /** The plain commands, to read back what the screens did. */
  const jlm = (...args: string[]) => JSON.parse(spawnSync(process.execPath, [CLI, ...args, '--json'], { env, encoding: 'utf8', cwd: root }).stdout);

  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-tty-')));
    env = { PATH: '/usr/bin:/bin', HOME: root, JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
    // A project JustLikeMe has seen a session in, so rules can be limited to it.
    repo = join(root, 'shop');
    mkdirSync(join(repo, '.git'), { recursive: true });
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    const store = new PlaybookStore(db, join(env.JLM_HOME, 'playbooks'));
    store.upsert({ id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Bump the version before every release', evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
    store.upsert({ id: id(9), domain: 'workstyle', type: 'redline', scope: 'global', text: 'Ask before deleting files', evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at) VALUES ('s1', 'claude', 'x.jsonl', ?, '2026-12-01')").run(repo);
    const ev = db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, '/p', '2026-12-10', 'r', 'x')");
    for (let i = 0; i < 4; i++) ev.run(`e${i}`, `quote ${i}`);
    const add = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, conflicts_with, related_to, combines, created_at, updated_at)
       VALUES (?, ?, ?, 'global', ?, '["e0","e1","e2","e3"]', ?, 'pending', ?, ?, ?, '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')`,
    );
    add.run(id(1), 'design', 'rule', 'Indent with tabs', 0.7, id(2), null, null);
    add.run(id(2), 'design', 'rule', 'Indent with two spaces', 0.7, null, null, null);
    add.run(id(3), 'release', 'rule', 'Never change the version on your own', 0.8, 'r1', null, null);
    add.run(id(4), 'workstyle', 'redline', 'Never push without approval', 0.95, null, null, null);
    add.run(id(5), 'testing', 'procedure', 'Run the tests before saying done', 0.9, null, null, null);
    add.run(id(6), 'testing', 'procedure', 'Screenshot before and after a UI change', 0.88, null, null, JSON.stringify([id(7)]));
    add.run(id(7), 'testing', 'rule', 'Screenshot the page after a change', 0.7, null, id(6), null);
    add.run(id(8), 'voice', 'rule', 'Write commit messages in English', 0.75, null, null, null);
    db.close();
    process.env.JLM_HOME = prev;
  });

  it('jlm review: one key per suggestion, a pair, a contradiction, an edit, and q leaves the rest', () => {
    const r = drive(['review'], [
      [['1/6', 'q quit'], '1'],
      [['2/6', 'q quit'], 'a'],
      ['c cancel', 'k'],
      [['3/6', 'q quit'], 'e'],
      ['Rule: ', `${CLEAR}Never push to any remote without approval${ENTER}`],
      [['4/6', 'q quit'], 's'],
      [['5/6', 'q quit'], 'r'],
      [['6/6', 'q quit'], 'q'],
      // Something was accepted: the change is shown, and writing it is offered. Enter is no.
      [['+ - Red line: Never push to any remote without approval', 'Write this to your agents now?', 'no (Enter)'], ENTER],
    ]);
    expect(r.text).toContain('Not written. Your agents get it when you run jlm apply.');
    expect(existsSync(join(root, 'jlm', 'skills'))).toBe(false);
    expect(r.code).toBe(0);
    expect(r.text).toContain("These two disagree. Keep the one that's true now.");
    expect(r.text).toContain('Contradicts your rule: Bump the version before every release');
    expect(r.text).toContain('Combines 1 suggestion that says the same.');
    expect(r.text).toContain('Done: 3 accepted, 1 not now, 2 rejected.\n1 decision left for next time: jlm review');
    // What is left, and what became rules.
    expect(jlm('review').decisions.map((d: { c: { id: string } }) => d.c.id)).toEqual([id(8)]);
    const rules = jlm('rules').playbooks.flatMap((b: { rules: { text: string }[] }) => b.rules.map((x) => x.text));
    expect(rules).toEqual(expect.arrayContaining(['Indent with tabs', 'Never change the version on your own', 'Bump the version before every release', 'Never push to any remote without approval']));
    expect(rules).not.toContain('Indent with two spaces');
  });

  it('jlm review: a yes at the end applies what was accepted; with nothing accepted it does not ask', () => {
    mkdirSync(join(root, 'claude'));
    const none = drive(['review'], [[['1/6', 'q quit'], 'q']]);
    expect(none.text).not.toContain('Write this to your agents');
    const r = drive(['review'], [
      [['1/6', 'q quit'], '1'],
      [['2/6', 'q quit'], 'q'],
      ['no (Enter)', 'y'],
    ]);
    expect(r.code).toBe(0);
    expect(r.text).toMatch(/Applied: \d+ files? changed\..*\nUndo with: jlm undo \S+/);
    expect(readFileSync(join(root, 'claude', 'CLAUDE.md'), 'utf8')).toContain('Indent with tabs');
  });

  it('jlm rules: hold one back, Ctrl-C leaves an edit unsaved, delete another after a yes', () => {
    const r = drive(['rules'], [
      [['Your rules (2)', 'q back'], ENTER],
      [['Do what', 'q back'], `${DOWN}${ENTER}`],
      [['✓ Held back', 'Your rules (2)', 'q back'], `${DOWN}${ENTER}`],
      [['Do what', 'q back'], ENTER],
      ['Rule: ', `${CLEAR}Never anything${CTRL_C}`],
      [['Your rules (2)', 'q back'], ENTER],
      [['Do what', 'q back'], `${DOWN}${DOWN}${DOWN}${ENTER}`],
      ['n no', 'y'],
      [['Your rules (1)', 'q back'], 'q'],
    ]);
    expect(r.code).toBe(0);
    expect(r.text).toContain('✗ Deleted.');
    const rules = jlm('rules').playbooks.flatMap((b: { rules: unknown[] }) => b.rules);
    expect(rules).toEqual([expect.objectContaining({ id: 'r1', held: true, text: 'Bump the version before every release' })]);
  });

  it('jlm add: asks the words, playbook, type and, inside a known project, where it applies; given ones are not asked', () => {
    const r = drive(['add'], [
      ['Rule: ', `Keep pull requests small${ENTER}`],
      [['Playbook', 'q back'], `${END}${ENTER}`],
      [['Type', 'q back'], `${DOWN}${ENTER}`],
      [['Applies to', 'q back'], `${DOWN}${ENTER}`],
    ], repo);
    expect(r.code).toBe(0);
    expect(r.text).toContain('Added to Work style: Keep pull requests small (Red line, only shop)');
    const given = drive(['add', 'Ship', 'on', 'Fridays', '--playbook', 'release'], [[['Type', 'q back'], ENTER]]);
    expect(given.text).not.toContain('Playbook');
    expect(given.text).toContain('Added to Release: Ship on Fridays (Rule, all projects)');
    const rules = jlm('rules').playbooks.flatMap((b: { rules: { text: string; type: string; scope: string }[] }) => b.rules);
    expect(rules).toEqual(expect.arrayContaining([
      expect.objectContaining({ text: 'Keep pull requests small', type: 'redline', scope: `project:${repo}` }),
      expect.objectContaining({ text: 'Ship on Fridays', type: 'rule', scope: 'global' }),
    ]));
  });

  it('jlm config: a number typed, a switch from a menu, a wrong value said and not saved', () => {
    const minQuotes = DOWN.repeat(9);
    const r = drive(['config'], [
      [['Settings', 'q back'], `${minQuotes}${ENTER}`],
      ['minQuotes: ', `${CLEAR}3${ENTER}`],
      [['✓ minQuotes = 3', 'Settings', 'q back'], ENTER],
      ['minQuotes: ', `${CLEAR}30${ENTER}`],
      [['jlm: minQuotes: a whole number from 1 to 20', 'Settings', 'q back'], `${UP.repeat(6)}${ENTER}`],
      [['catchUp', 'q back'], `${DOWN}${ENTER}`],
      [['✓ catchUp = false', 'Settings', 'q back'], 'q'],
    ]);
    expect(r.code).toBe(0);
    const saved = JSON.parse(readFileSync(join(env.JLM_HOME, 'config.json'), 'utf8'));
    expect(saved).toMatchObject({ minQuotes: 3, catchUp: false });
  });

  it('help: every command has its own page, and the interactive ones list their keys', () => {
    const run = (...a: string[]) => spawnSync(process.execPath, [CLI, ...a], { env, encoding: 'utf8' }).stdout;
    for (const cmd of ['ui', 'daemon', 'status', 'doctor', 'learn', 'review', 'rules', 'add', 'config', 'apply', 'undo', 'upgrade', 'uninstall']) {
      const page = run(cmd, '--help');
      expect(page, cmd).toMatch(new RegExp(`^Usage:\\s+jlm ${cmd}`));
      expect(run('help', cmd)).toBe(page);
    }
    expect(run('review', '-h')).toContain('1  keep the newer');
    expect(run('rules', '--help')).toContain('↑↓ (or j k) move');
    expect(run('--help')).toContain('jlm <command> --help shows that command');
    const bad = spawnSync(process.execPath, [CLI, 'add', 'x', '--type'], { env, encoding: 'utf8' });
    expect(bad.stderr).toContain('Run jlm add --help for its forms and options.');
  });
});
