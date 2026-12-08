import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, existsSync, lstatSync, rmSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { plan, applyChanges, undo, forAgents } from '../src/apply/apply.js';
import { START, END } from '../src/apply/blocks.js';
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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jlm-apply-'));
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
  // Gemini CLI and Cursor are not installed unless a test makes their folder.
  process.env.GEMINI_CLI_HOME = join(root, 'gemini-home');
  process.env.HOME = join(root, 'home');
  store = new PlaybookStore(openDb(':memory:'), join(root, 'jlm', 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise and thank users'));
  store.upsert(r('g2', 'Never delete photos on the test phone', { domain: 'testing-mobile', type: 'redline' }));
  store.upsert(r('p1', 'Use build-ipa.sh for iOS builds', { scope: `project:${project}`, type: 'environment' }));
  store.upsert(r('low', 'A weak guess', { confidence: 0.2 }));
});

afterEach(() => {
  process.env = { ...saved };
});

const read = (f: string) => readFileSync(f, 'utf8');
const readMaybe = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8') : '');
/** Where apply keeps our files out of git: the repo's own exclude file, never its .gitignore. */
const exclude = () => join(project, '.git', 'info', 'exclude');
const agentsSkills = () => join(root, 'home', '.agents', 'skills');

describe('apply', GIT_SUITE, () => {
  it('writes global rules into a new ~/.claude/CLAUDE.md block and the codex AGENTS.md block', async () => {
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    const res = applyChanges(changes);
    expect(res.failed).toEqual([]);
    const c = read(join(claude, 'CLAUDE.md'));
    expect(c.startsWith(START)).toBe(true);
    expect(c).toContain('Release notes are concise and thank users');
    expect(c).toContain('Never delete photos on the test phone');
    expect(c).not.toContain('A weak guess');
    expect(c).not.toContain('build-ipa.sh');
    const a = read(join(codex, 'AGENTS.md'));
    expect(a).toContain('Release notes are concise and thank users');
    expect(a).toContain(`### Project: ${project}`);
    expect(a).toContain('Use build-ipa.sh for iOS builds');
  });

  it('keeps user content around the block untouched', async () => {
    const user = '# My rules\n\nprefer pnpm\n';
    writeFileSync(join(claude, 'CLAUDE.md'), user);
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const c = read(join(claude, 'CLAUDE.md'));
    expect(c.startsWith(user)).toBe(true);
    expect(c.endsWith(`${END}\n`)).toBe(true);
  });

  it('refuses a broken block and leaves that file untouched', async () => {
    const broken = `mine\n${START}\nhalf\n`;
    writeFileSync(join(claude, 'CLAUDE.md'), broken);
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(res.failed).toEqual([{ target: join(claude, 'CLAUDE.md'), reason: 'unclosed-marker' }]);
    expect(read(join(claude, 'CLAUDE.md'))).toBe(broken);
    expect(read(join(codex, 'AGENTS.md'))).toContain('Release notes');
  });

  it('puts project rules in CLAUDE.local.md, git-ignores it once, and never touches tracked files by default', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(read(join(project, 'CLAUDE.local.md'))).toContain('Use build-ipa.sh for iOS builds');
    expect(existsSync(join(project, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(project, 'AGENTS.md'))).toBe(false);
    expect(read(exclude()).split('\n')).toContain('CLAUDE.local.md');
    expect(existsSync(join(project, '.gitignore'))).toBe(false);
    const again = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(again.some((c) => c.kind === 'gitignore')).toBe(false);
  });

  it('writes tracked project files only when opted in', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: true }));
    expect(read(join(project, 'CLAUDE.md'))).toContain('Use build-ipa.sh');
    expect(read(join(project, 'AGENTS.md'))).toContain('Use build-ipa.sh');
  });

  it('tags each change with the agent that reads it, and applies only the chosen agents', async () => {
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: true });
    const of = (f: string) => changes.find((c) => c.target === f)?.agent;
    expect(of(join(claude, 'CLAUDE.md'))).toBe('claude');
    expect(of(join(codex, 'AGENTS.md'))).toBe('codex');
    expect(of(join(project, 'CLAUDE.local.md'))).toBe('claude');
    expect(of(join(project, 'CLAUDE.md'))).toBe('claude');
    expect(of(join(project, 'AGENTS.md'))).toBe('codex');
    expect(of(exclude())).toBe('shared');
    expect(of(join(claude, 'skills', 'jlm-release'))).toBe('claude');
    expect(of(join(agentsSkills(), 'jlm-release'))).toBe('codex');
    expect(of(join(root, 'jlm', 'skills', 'jlm-release', 'SKILL.md'))).toBe('shared');
    expect(forAgents(changes, [])).toEqual([]);

    applyChanges(forAgents(changes, ['codex']));
    expect(read(join(codex, 'AGENTS.md'))).toContain('Release notes are concise');
    expect(read(join(project, 'AGENTS.md'))).toContain('Use build-ipa.sh');
    expect(read(join(agentsSkills(), 'jlm-release', 'SKILL.md'))).toContain('Release notes are concise');
    expect(existsSync(join(claude, 'CLAUDE.md'))).toBe(false);
    expect(existsSync(join(project, 'CLAUDE.local.md'))).toBe(false);
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(false);
  });

  it('exports one skill per domain and links it into claude and codex skills dirs', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const src = join(root, 'jlm', 'skills', 'jlm-release', 'SKILL.md');
    expect(read(src)).toMatch(/^---\nname: jlm-release\ndescription: .+\n---/);
    expect(lstatSync(join(claude, 'skills', 'jlm-release')).isSymbolicLink()).toBe(true);
    expect(read(join(claude, 'skills', 'jlm-release', 'SKILL.md'))).toContain('Release notes are concise');
    expect(lstatSync(join(agentsSkills(), 'jlm-testing-mobile')).isSymbolicLink()).toBe(true);
    expect(existsSync(join(codex, 'skills'))).toBe(false);
  });

  it('plans nothing right after an apply (skill links already in place are not a change)', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).toEqual([]);
  });

  it('falls back to copying when symlinks are not permitted', async () => {
    const eperm = () => {
      throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    };
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }), { symlink: eperm });
    expect(res.failed).toEqual([]);
    const dest = join(claude, 'skills', 'jlm-release');
    expect(lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(read(join(dest, 'SKILL.md'))).toContain('Release notes are concise');
    undo(res.applyId);
    expect(existsSync(dest)).toBe(false);
  });

  it('undo restores every target, including deleting files that did not exist', async () => {
    const user = '# My rules\n';
    writeFileSync(join(claude, 'CLAUDE.md'), user);
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    undo(res.applyId);
    expect(read(join(claude, 'CLAUDE.md'))).toBe(user);
    expect(existsSync(join(codex, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(project, 'CLAUDE.local.md'))).toBe(false);
    expect(existsSync(join(project, '.gitignore'))).toBe(false);
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(false);
  });

  it('does not replace a skills dir it does not manage', async () => {
    mkdirSync(join(claude, 'skills', 'jlm-release'), { recursive: true });
    writeFileSync(join(claude, 'skills', 'jlm-release', 'SKILL.md'), 'user made this');
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(res.failed).toContainEqual({ target: join(claude, 'skills', 'jlm-release'), reason: 'not-managed' });
    expect(read(join(claude, 'skills', 'jlm-release', 'SKILL.md'))).toBe('user made this');
  });

  it('skips the codex skills link when codex is not installed', async () => {
    process.env.CODEX_HOME = join(root, 'no-codex');
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(changes.some((c) => c.target.startsWith(join(root, 'no-codex')))).toBe(false);
  });
});

describe('Gemini CLI and Cursor', GIT_SUITE, () => {
  it('Gemini CLI gets ~/.gemini/GEMINI.md with global and project rules, and the skills', async () => {
    const gemini = join(root, 'gemini-home', '.gemini');
    mkdirSync(join(gemini, 'tmp'), { recursive: true });
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(applyChanges(changes).failed).toEqual([]);
    const g = read(join(gemini, 'GEMINI.md'));
    expect(g).toContain('Release notes are concise and thank users');
    expect(g).toContain(`### Project: ${project}`);
    expect(g).toContain('Use build-ipa.sh for iOS builds');
    expect(lstatSync(join(gemini, 'skills', 'jlm-release')).isSymbolicLink()).toBe(true);
    expect(changes.filter((c) => c.target.startsWith(gemini)).every((c) => c.agent === 'gemini')).toBe(true);
    expect(forAgents(changes, ['gemini']).some((c) => c.target.startsWith(claude))).toBe(false);
  });

  it('Cursor gets an always-applied, git-ignored rule file per project, and Claude Code\'s global files even without Claude Code', async () => {
    rmSync(claude, { recursive: true });
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(applyChanges(changes).failed).toEqual([]);
    expect(read(join(claude, 'CLAUDE.md'))).toContain('Release notes are concise and thank users');
    const mdc = read(join(project, '.cursor/rules/justlikeme.mdc'));
    expect(mdc.startsWith('---\ndescription: How this user works (managed by JustLikeMe)\nalwaysApply: true\n---\n')).toBe(true);
    expect(mdc).toContain('Use build-ipa.sh for iOS builds');
    expect(read(exclude()).split('\n')).toEqual(expect.arrayContaining(['CLAUDE.local.md', '.cursor/rules/justlikeme.mdc']));
    // Choosing Cursor alone writes its rule file and the Claude Code home it reads, not CLAUDE.local.md.
    const forCursor = forAgents(changes, ['cursor']).map((c) => c.target);
    expect(forCursor).toEqual(expect.arrayContaining([join(project, '.cursor/rules/justlikeme.mdc'), join(claude, 'CLAUDE.md')]));
    expect(forCursor).not.toContain(join(project, 'CLAUDE.local.md'));
    // Its file stays out of git even when Cursor is the only agent chosen.
    expect(forCursor).toContain(exclude());
  });

  it("Claude Code off and Cursor on: Claude's block and skills stay written, and no other folder gets our skills twice", async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { claude: false } });
    expect(applyChanges(changes).failed).toEqual([]);
    expect(read(join(claude, 'CLAUDE.md'))).toContain('Release notes are concise and thank users');
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(true);
    expect(existsSync(join(root, 'home', '.cursor', 'skills', 'jlm-release'))).toBe(false);
    // Claude Code itself is off: its project file is not written.
    expect(readMaybe(join(project, 'CLAUDE.local.md'))).not.toContain('build-ipa.sh');
  });

  it("Antigravity reads Gemini CLI's GEMINI.md: it stays written with Gemini CLI off, without Gemini's skills", async () => {
    const gemini = join(root, 'gemini-home', '.gemini');
    mkdirSync(join(gemini, 'antigravity-cli'), { recursive: true });
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { gemini: false } });
    expect(applyChanges(changes).failed).toEqual([]);
    expect(read(join(gemini, 'GEMINI.md'))).toContain('Release notes are concise and thank users');
    expect(existsSync(join(gemini, 'skills', 'jlm-release'))).toBe(false);
    expect(forAgents(changes, ['antigravity']).map((c) => c.target)).toContain(join(gemini, 'GEMINI.md'));
    // With Antigravity off too, the block goes.
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { gemini: false, antigravity: false } }));
    expect(readMaybe(join(gemini, 'GEMINI.md'))).not.toContain(START);
  });

  it('an agent the user no longer gives rules to loses what apply wrote for it', async () => {
    const gemini = join(root, 'gemini-home', '.gemini');
    mkdirSync(join(gemini, 'tmp'), { recursive: true });
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(read(join(gemini, 'GEMINI.md'))).toContain(START);
    const off = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { gemini: false, claude: false } });
    expect(applyChanges(off).failed).toEqual([]);
    expect(readMaybe(join(gemini, 'GEMINI.md'))).not.toContain(START);
    expect(existsSync(join(gemini, 'skills', 'jlm-release'))).toBe(false);
    expect(readMaybe(join(project, 'CLAUDE.local.md'))).not.toContain('build-ipa.sh');
    // Codex still gets everything.
    expect(read(join(codex, 'AGENTS.md'))).toContain('build-ipa.sh');
  });

  it("Cursor's rule file is never written through a symlinked .cursor or .cursor/rules folder", async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(join(elsewhere, 'rules'), { recursive: true });
    symlinkSync(elsewhere, join(project, '.cursor'));
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(changes.find((c) => c.target.endsWith('justlikeme.mdc'))?.error).toBe('symlink');
    applyChanges(changes);
    expect(existsSync(join(elsewhere, 'rules', 'justlikeme.mdc'))).toBe(false);
  });

  it("Cursor's rule file goes when the project has no rules left, is never one the user wrote, and undo takes back the ignore lines", async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const first = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    store.remove('p1');
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(existsSync(join(project, '.cursor/rules/justlikeme.mdc'))).toBe(false);
    // A rule file of the user's own at that path is never overwritten.
    store.upsert(r('p2', 'Run the linter', { scope: `project:${project}` }));
    writeFileSync(join(project, '.cursor/rules/justlikeme.mdc'), '---\nalwaysApply: true\n---\nmine');
    expect((await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).find((c) => c.target.endsWith('justlikeme.mdc'))?.error).toBe('not-managed');
    rmSync(join(project, '.cursor/rules/justlikeme.mdc'));
    undo(first.applyId);
    expect(readMaybe(exclude())).not.toContain('justlikeme.mdc');
  });
});

describe('review fixes: undo keeps later edits, removed rules leave agents', GIT_SUITE, () => {
  it('I3: undo removes only our block when the user edited the file afterwards', async () => {
    const user = '# My rules\n';
    writeFileSync(join(claude, 'CLAUDE.md'), user);
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    writeFileSync(join(claude, 'CLAUDE.md'), read(join(claude, 'CLAUDE.md')) + '\nnotes I added later\n');
    undo(res.applyId);
    const c = read(join(claude, 'CLAUDE.md'));
    expect(c).toContain('# My rules');
    expect(c).toContain('notes I added later');
    expect(c).not.toContain(START);
  });

  it('I3: undo keeps a created file the user has since extended (only our block goes)', async () => {
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    writeFileSync(join(claude, 'CLAUDE.md'), read(join(claude, 'CLAUDE.md')) + '\nmine\n');
    undo(res.applyId);
    expect(read(join(claude, 'CLAUDE.md')).trim()).toBe('mine');
  });

  it('I3: undoing an older apply does not touch targets a newer apply changed', async () => {
    const first = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    store.upsert(r('g3', 'Thank testers in release notes'));
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const r1 = undo(first.applyId);
    expect(r1.skipped).toContain(join(claude, 'CLAUDE.md'));
    expect(read(join(claude, 'CLAUDE.md'))).toContain('Thank testers in release notes');
  });

  it('I4: removing the last rule removes its block and skill on the next apply', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    for (const id of ['g1', 'g2', 'p1', 'low']) store.remove(id);
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(readMaybe(join(claude, 'CLAUDE.md'))).not.toContain(START);
    expect(readMaybe(join(codex, 'AGENTS.md'))).not.toContain(START);
    expect(readMaybe(join(project, 'CLAUDE.local.md'))).not.toContain('build-ipa.sh');
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(false);
    expect(existsSync(join(root, 'jlm', 'skills', 'jlm-release', 'SKILL.md'))).toBe(false);
  });
});

describe('review fixes: project targets behind symlinks, markers in rule text', GIT_SUITE, () => {
  it('refuses a project CLAUDE.local.md that is a symlink out of the project', async () => {
    const outside = join(root, 'zshrc');
    writeFileSync(outside, 'export PATH=x\n');
    symlinkSync(outside, join(project, 'CLAUDE.local.md'));
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false });
    expect(changes).toContainEqual(expect.objectContaining({ target: join(project, 'CLAUDE.local.md'), error: 'symlink' }));
    const res = applyChanges(changes);
    expect(res.failed).toContainEqual({ target: join(project, 'CLAUDE.local.md'), reason: 'symlink' });
    expect(read(outside)).toBe('export PATH=x\n');
  });

  it('refuses a symlinked exclude file and tracked files behind symlinks', async () => {
    const outside = join(root, 'other');
    writeFileSync(outside, 'x\n');
    rmSync(exclude(), { force: true });
    symlinkSync(outside, exclude());
    symlinkSync(outside, join(project, 'AGENTS.md'));
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: true });
    expect(changes).toContainEqual(expect.objectContaining({ target: exclude(), error: 'symlink' }));
    expect(changes).toContainEqual(expect.objectContaining({ target: join(project, 'AGENTS.md'), error: 'symlink' }));
    applyChanges(changes);
    expect(read(outside)).toBe('x\n');
    expect(read(join(project, 'CLAUDE.md'))).toContain('Use build-ipa.sh');
  });

  it('still follows a symlinked ~/.claude/CLAUDE.md (dotfile managers)', async () => {
    const dot = join(root, 'dotfiles-CLAUDE.md');
    writeFileSync(dot, '# mine\n');
    symlinkSync(dot, join(claude, 'CLAUDE.md'));
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(res.failed).toEqual([]);
    expect(read(dot)).toContain('Release notes are concise');
  });

  it('undo does not write through a project file that became a symlink', async () => {
    const res = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const outside = join(root, 'zshrc');
    writeFileSync(outside, 'keep\n');
    rmSync(join(project, 'CLAUDE.local.md'));
    symlinkSync(outside, join(project, 'CLAUDE.local.md'));
    const u = undo(res.applyId);
    expect(u.skipped).toContain(join(project, 'CLAUDE.local.md'));
    expect(read(outside)).toBe('keep\n');
  });

  it('neutralizes block markers inside rule text so the block stays valid', async () => {
    store.upsert(r('m1', `Never write ${END} or ${START} by hand`));
    const first = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(first.failed).toEqual([]);
    const c = read(join(claude, 'CLAUDE.md'));
    expect(c.split(START).length - 1).toBe(1);
    expect(c.split(END).length - 1).toBe(1);
    store.upsert(r('g3', 'Another rule'));
    const second = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    expect(second.failed).toEqual([]);
    expect(read(join(claude, 'CLAUDE.md'))).toContain('Another rule');
  });
});
