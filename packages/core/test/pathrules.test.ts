import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, plan, undo } from '../src/apply/apply.js';
import { groupPathRules } from '../src/apply/pathrules.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

let root: string;
let claude: string;
let codex: string;
let project: string;
let store: PlaybookStore;
const saved = { ...process.env };

const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({
  id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o,
});
const read = (f: string) => readFileSync(f, 'utf8');
const opts = { minConfidence: 0.5, writeTrackedFiles: false };

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jlm-paths-'));
  claude = join(root, 'claude');
  codex = join(root, 'codex');
  project = join(root, 'proj');
  mkdirSync(claude);
  mkdirSync(codex);
  mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  process.env.CLAUDE_CONFIG_DIR = claude;
  process.env.CODEX_HOME = codex;
  process.env.JLM_HOME = join(root, 'jlm');
  process.env.GEMINI_CLI_HOME = join(root, 'gemini-home');
  process.env.HOME = join(root, 'home');
  store = new PlaybookStore(openDb(':memory:'), join(root, 'jlm', 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise'));
});

afterEach(() => {
  process.env = { ...saved };
});

describe('grouping path rules', () => {
  it('one group per playbook per pattern set, numbered in a stable order', () => {
    const groups = groupPathRules([
      r('a', 'A', { paths: ['packages/ui/**'] }),
      r('b', 'B', { paths: ['**/*.test.ts'] }),
      r('c', 'C', { paths: ['packages/ui/**'] }),
      r('d', 'D', { domain: 'design', paths: ['packages/ui/**'] }),
    ]);
    expect(groups.map((g) => [g.domain, g.file, g.paths, g.rules.map((x) => x.id)])).toEqual([
      ['release', 'jlm-release', ['**/*.test.ts'], ['b']],
      ['release', 'jlm-release-2', ['packages/ui/**'], ['a', 'c']],
      ['design', 'jlm-design', ['packages/ui/**'], ['d']],
    ]);
  });
});

describe('apply writes path-limited rules', GIT_SUITE, () => {
  it("a rule for everywhere goes to Claude Code's rules folder with its paths, and under a heading for Codex", async () => {
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    expect(applyChanges(await plan(store, opts)).failed).toEqual([]);
    const file = read(join(claude, 'rules', 'jlm-release.md'));
    expect(file.startsWith('---\npaths:\n')).toBe(true);
    expect(file).toContain('"**/*.test.ts"');
    expect(file).toContain('managed by JustLikeMe');
    expect(file).toContain('Tests use the fake clock');
    expect(read(join(claude, 'CLAUDE.md'))).not.toContain('Tests use the fake clock');
    const agents = read(join(codex, 'AGENTS.md'));
    expect(agents).toContain('When working on `**/*.test.ts`:');
    expect(agents).toContain('Tests use the fake clock');
    // The playbook skill lists it under its pattern too.
    expect(read(join(root, 'jlm', 'skills', 'jlm-release', 'SKILL.md'))).toContain('When working on `**/*.test.ts`:');
  });

  it("a project rule goes to the repo's .claude/rules, kept out of git, not into CLAUDE.local.md", async () => {
    store.upsert(r('p1', 'Use the design tokens', { scope: `project:${project}`, paths: ['packages/ui/**'] }));
    expect(applyChanges(await plan(store, opts)).failed).toEqual([]);
    expect(read(join(project, '.claude', 'rules', 'jlm-release.md'))).toContain('Use the design tokens');
    expect(read(join(project, '.git', 'info', 'exclude')).split('\n')).toContain('.claude/rules/jlm-release.md');
    expect(existsSync(join(project, 'CLAUDE.local.md')) ? read(join(project, 'CLAUDE.local.md')) : '').not.toContain('Use the design tokens');
    expect(read(join(codex, 'AGENTS.md'))).toContain('When working on `packages/ui/**`:');
  });

  it('two pattern sets in one playbook get two files', async () => {
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    store.upsert(r('t2', 'Use the design tokens', { paths: ['packages/ui/**'] }));
    applyChanges(await plan(store, opts));
    expect(read(join(claude, 'rules', 'jlm-release.md'))).toContain('fake clock');
    expect(read(join(claude, 'rules', 'jlm-release-2.md'))).toContain('design tokens');
  });

  it('a rule that loses its paths takes its file away on the next apply, and undo brings it back', async () => {
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    applyChanges(await plan(store, opts));
    const file = join(claude, 'rules', 'jlm-release.md');
    const before = read(file);
    store.upsert(r('t1', 'Tests use the fake clock'));
    const { applyId, failed } = applyChanges(await plan(store, opts));
    expect(failed).toEqual([]);
    expect(existsSync(file)).toBe(false);
    expect(read(join(claude, 'CLAUDE.md'))).toContain('Tests use the fake clock');
    undo(applyId);
    expect(read(file)).toBe(before);
  });

  it('never overwrites a rules file the user wrote', async () => {
    mkdirSync(join(claude, 'rules'), { recursive: true });
    writeFileSync(join(claude, 'rules', 'jlm-release.md'), 'my own notes');
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    const c = (await plan(store, opts)).find((x) => x.target === join(claude, 'rules', 'jlm-release.md'));
    expect(c?.error).toBe('not-managed');
    applyChanges(await plan(store, opts));
    expect(read(join(claude, 'rules', 'jlm-release.md'))).toBe('my own notes');
  });

  it("never writes through a symlinked .claude folder in a repo", async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    symlinkSync(elsewhere, join(project, '.claude'));
    store.upsert(r('p1', 'Use the design tokens', { scope: `project:${project}`, paths: ['packages/ui/**'] }));
    const c = (await plan(store, opts)).find((x) => x.target === join(project, '.claude', 'rules', 'jlm-release.md'));
    expect(c?.error).toBe('symlink');
    applyChanges(await plan(store, opts));
    expect(existsSync(join(elsewhere, 'rules'))).toBe(false);
  });

  it('Cursor: a project rule gets its own glob-attached .mdc; a rule for everywhere goes under a heading in the file Cursor reads', async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    store.upsert(r('p1', 'Use the design tokens', { scope: `project:${project}`, paths: ['packages/ui/**'] }));
    store.upsert(r('p2', 'Ship with the script', { scope: `project:${project}` }));
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    expect(applyChanges(await plan(store, opts)).failed).toEqual([]);
    const mdc = read(join(project, '.cursor', 'rules', 'justlikeme-release.mdc'));
    expect(mdc).toContain('globs: packages/ui/**');
    expect(mdc).toContain('alwaysApply: false');
    expect(mdc).toContain('Use the design tokens');
    expect(read(join(project, '.cursor', 'rules', 'justlikeme.mdc'))).not.toContain('Use the design tokens');
    expect(read(join(project, '.git', 'info', 'exclude')).split('\n')).toContain('.cursor/rules/justlikeme-release.mdc');
    // Cursor reads ~/.claude/CLAUDE.md: rules for everywhere with paths go there under a heading, not in a separate file.
    expect(read(join(claude, 'CLAUDE.md'))).toContain('When working on `**/*.test.ts`:');
    expect(existsSync(join(claude, 'rules', 'jlm-release.md'))).toBe(false);
  });
});
