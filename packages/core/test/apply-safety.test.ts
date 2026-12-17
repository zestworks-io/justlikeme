import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { plan, applyChanges, undo, readManifests, replacements, excludeWithoutGit } from '../src/apply/apply.js';
import { resetExec, setExec } from '../src/exec.js';
import { START } from '../src/apply/blocks.js';
import { renderPathFile } from '../src/apply/pathrules.js';
import { withApplyLock } from '../src/apply/lock.js';
import { disableAutostart, uninstall } from '../src/apply/uninstall.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

let root: string;
let claude: string;
let codex: string;
let project: string;
let jlm: string;
let store: PlaybookStore;
const saved = { ...process.env };

const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({
  id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o,
});
const read = (f: string) => readFileSync(f, 'utf8');
const exclude = () => join(project, '.git', 'info', 'exclude');
const opts = () => ({ minConfidence: 0.5, writeTrackedFiles: false, projects: [project] });

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'jlm-safety-'));
  claude = join(root, 'claude');
  codex = join(root, 'codex');
  project = join(root, 'proj');
  jlm = join(root, 'jlm');
  mkdirSync(claude);
  mkdirSync(codex);
  mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  process.env.CLAUDE_CONFIG_DIR = claude;
  process.env.CODEX_HOME = codex;
  process.env.JLM_HOME = jlm;
  process.env.GEMINI_CLI_HOME = join(root, 'gemini-home');
  process.env.HOME = join(root, 'home');
  store = new PlaybookStore(openDb(':memory:'), join(jlm, 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise'));
  store.upsert(r('p1', 'Use build-ipa.sh', { scope: `project:${project}` }));
});

afterEach(() => {
  process.env = { ...saved };
});

describe('apply re-reads each target before writing', GIT_SUITE, () => {
  it('puts the block into a file edited since plan() and records what was really there', async () => {
    const changes = await plan(store, opts());
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, '# Mine, written after the preview\n');
    const res = applyChanges(changes);
    expect(res.failed).toEqual([]);
    const text = read(f);
    expect(text.startsWith('# Mine, written after the preview\n')).toBe(true);
    expect(text).toContain('Release notes are concise');
    const entry = readManifests().at(-1)!.entries.find((e) => e.target === f)!;
    expect(entry.before).toBe('# Mine, written after the preview\n');
    undo(res.applyId);
    expect(read(f)).toBe('# Mine, written after the preview\n');
  });

  it('skips a whole file of ours that changed since plan()', async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const changes = await plan(store, opts());
    const mdc = join(project, '.cursor', 'rules', 'justlikeme.mdc');
    expect(changes.some((c) => c.target === mdc)).toBe(true);
    mkdirSync(join(project, '.cursor', 'rules'), { recursive: true });
    writeFileSync(mdc, 'the user got there first\n');
    const res = applyChanges(changes);
    expect(res.failed).toContainEqual({ target: mdc, reason: 'changed-since-plan' });
    expect(read(mdc)).toBe('the user got there first\n');
  });

  it('adds only the ignore lines still missing when the exclude file changed', async () => {
    const changes = await plan(store, opts());
    writeFileSync(exclude(), read(exclude()) + 'build/\n');
    applyChanges(changes);
    const lines = read(exclude()).split('\n');
    expect(lines).toContain('build/');
    expect(lines.filter((l) => l === 'CLAUDE.local.md')).toHaveLength(1);
  });
});

describe('writes are atomic and keep links and modes', GIT_SUITE, () => {
  it('writes through a symlinked home file (dotfile managers) and keeps its mode', async () => {
    const real = join(root, 'dotfiles', 'CLAUDE.md');
    mkdirSync(join(root, 'dotfiles'));
    writeFileSync(real, '# dotfiles\n');
    chmodSync(real, 0o600);
    symlinkSync(real, join(claude, 'CLAUDE.md'));
    expect(applyChanges(await plan(store, opts())).failed).toEqual([]);
    expect(lstatSync(join(claude, 'CLAUDE.md')).isSymbolicLink()).toBe(true);
    expect(read(real)).toContain('Release notes are concise');
    if (process.platform !== 'win32') expect(statSync(real).mode & 0o777).toBe(0o600); // Windows has no POSIX modes
  });
});

describe('ignore lines go to info/exclude', GIT_SUITE, () => {
  it('never touches .gitignore, and a line an older version put there still counts', async () => {
    writeFileSync(join(project, '.gitignore'), 'node_modules\n');
    applyChanges(await plan(store, opts()));
    expect(read(join(project, '.gitignore'))).toBe('node_modules\n');
    expect(read(exclude()).split('\n')).toContain('CLAUDE.local.md');

    // An older version's line in .gitignore: nothing more to add.
    rmSync(join(root, 'jlm', 'apply'), { recursive: true, force: true });
    writeFileSync(exclude(), '');
    writeFileSync(join(project, '.gitignore'), 'CLAUDE.local.md\n');
    expect((await plan(store, opts())).some((c) => c.kind === 'gitignore')).toBe(false);
  });

  it("uses the main repo's exclude file from a worktree", async () => {
    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: project });
    const wt = join(root, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', wt], { cwd: project });
    store.upsert(r('p2', 'Worktree rule', { scope: `project:${wt}` }));
    const changes = await plan(store, { ...opts(), projects: [project, wt] });
    const ig = changes.filter((c) => c.kind === 'gitignore').map((c) => realpathSync.native(c.target));
    expect(ig).toEqual([realpathSync.native(exclude())]);
    // The worktree's rule goes to the main checkout, which may be spelled through a symlink (macOS /var → /private/var):
    // still one write of its CLAUDE.local.md, with both rules, not two that overwrite each other.
    const local = changes.filter((c) => c.kind === 'block' && basename(c.target) === 'CLAUDE.local.md');
    expect(local.map((c) => realpathSync.native(dirname(c.target)))).toEqual([realpathSync.native(project)]);
    expect(applyChanges(changes).failed).toEqual([]);
    expect(existsSync(join(wt, '.gitignore'))).toBe(false);
    expect(read(exclude()).split('\n').filter((l) => l === 'CLAUDE.local.md')).toHaveLength(1);
    expect(read(join(project, 'CLAUDE.local.md'))).toMatch(/Use build-ipa\.sh[\s\S]*Worktree rule|Worktree rule[\s\S]*Use build-ipa\.sh/);
  });

  it('without git (not installed, or it will not answer), the repo is found by its .git and the line still added', async () => {
    setExec(async () => { throw Object.assign(new Error('spawn git ENOENT'), { code: 'ENOENT' }); });
    try {
      applyChanges(await plan(store, opts()));
      expect(read(join(project, 'CLAUDE.local.md'))).toContain('Use build-ipa.sh');
      expect(read(exclude()).split('\n')).toContain('CLAUDE.local.md');
      // Already there: not added twice.
      expect((await plan(store, opts())).some((c) => c.kind === 'gitignore')).toBe(false);

      // The macOS stub without developer tools answers, but not as git.
      setExec(async () => ({ code: 1, stdout: '', stderr: 'xcrun: error: invalid active developer path' }));
      writeFileSync(exclude(), '');
      expect((await plan(store, opts())).find((c) => c.kind === 'gitignore')?.after).toBe('CLAUDE.local.md\n');
    } finally {
      resetExec();
    }
  });

  it('finds info/exclude without git from a folder below the top, and from a worktree', () => {
    const sub = join(project, 'apps', 'web');
    mkdirSync(sub, { recursive: true });
    expect(excludeWithoutGit(sub, ['CLAUDE.local.md'])).toEqual({ exclude: join(project, '.git', 'info', 'exclude'), missing: ['/apps/web/CLAUDE.local.md'] });
    expect(excludeWithoutGit(root, ['CLAUDE.local.md'])).toBeNull();

    execFileSync('git', ['-c', 'user.email=a@b', '-c', 'user.name=a', 'commit', '-q', '--allow-empty', '-m', 'x'], { cwd: project });
    const wt = join(root, 'wt');
    execFileSync('git', ['worktree', 'add', '-q', wt], { cwd: project });
    const found = excludeWithoutGit(wt, ['CLAUDE.local.md'])!;
    expect(realpathSync.native(found.exclude)).toBe(realpathSync.native(exclude()));
    expect(found.missing).toEqual(['CLAUDE.local.md']);
  });

  it('undo leaves a skill folder the user has since made their own, and says so', async () => {
    const { applyId } = applyChanges(await plan(store, opts()));
    const skill = join(claude, 'skills', 'jlm-release');
    expect(existsSync(join(skill, 'SKILL.md'))).toBe(true); // a link, or on Windows maybe a marked copy
    rmSync(skill, { recursive: true, force: true });
    mkdirSync(skill);
    writeFileSync(join(skill, 'SKILL.md'), 'my own skill\n');
    const { skipped } = undo(applyId);
    expect(skipped).toContain(skill);
    expect(read(join(skill, 'SKILL.md'))).toBe('my own skill\n');
  });

  it('undo of an apply from before still takes its lines out of .gitignore', async () => {
    const gi = join(project, '.gitignore');
    writeFileSync(gi, 'node_modules\nCLAUDE.local.md\n');
    const id = 'old-apply';
    mkdirSync(join(jlm, 'apply', id), { recursive: true });
    writeFileSync(join(jlm, 'apply', id, 'manifest.json'), JSON.stringify({ applyId: id, at: '2020-01-01T00:00:00.000Z', entries: [{ target: gi, kind: 'gitignore', before: 'node_modules\n', after: 'node_modules\nCLAUDE.local.md\n' }], failed: [] }));
    undo(id);
    expect(read(gi)).toBe('node_modules\n');
  });
});

describe('only one apply at a time', () => {
  it('waits for a live owner, then gives up; a dead owner is taken over', () => {
    mkdirSync(join(jlm, 'apply'), { recursive: true });
    const lock = join(jlm, 'apply', 'apply.lock');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'ignore' });
    try {
      writeFileSync(lock, String(child.pid));
      expect(() => withApplyLock(() => 1, { waitMs: 150 })).toThrow(/another apply is running/);
      expect(read(lock)).toBe(String(child.pid));
    } finally {
      child.kill();
    }
    writeFileSync(lock, '2147483646');
    expect(withApplyLock(() => 'ran')).toBe('ran');
    expect(existsSync(lock)).toBe(false);
  });

  it('refuses a nested apply in the same process', () => {
    expect(() => withApplyLock(() => withApplyLock(() => 1))).toThrow(/in this process/);
    expect(withApplyLock(() => 2)).toBe(2);
  });
});

describe('plan safety', GIT_SUITE, () => {
  it('reports a project: rule for a folder JustLikeMe does not know, and writes nothing there', async () => {
    const elsewhere = join(root, 'elsewhere');
    mkdirSync(elsewhere);
    store.upsert(r('x', 'Somewhere else', { scope: `project:${elsewhere}` }));
    const changes = await plan(store, opts());
    expect(changes).toContainEqual(expect.objectContaining({ target: join(elsewhere, 'CLAUDE.local.md'), error: 'unknown-project' }));
    applyChanges(changes);
    expect(existsSync(join(elsewhere, 'CLAUDE.local.md'))).toBe(false);
    expect(read(join(codex, 'AGENTS.md'))).not.toContain('Somewhere else');
    expect(read(join(project, 'CLAUDE.local.md'))).toContain('Use build-ipa.sh');
  });

  it('quotes frontmatter values', async () => {
    const fake = {
      list: () => [r('q', 'Quoted', { paths: ['src/**'] })],
      playbooks: () => [{ id: 'release', title: 'Ship: "it"', when: 'shipping: a "release"' }],
    } as unknown as PlaybookStore;
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const changes = await plan(fake, opts());
    const skill = changes.find((c) => c.target.endsWith(join('jlm-release', 'SKILL.md')))!;
    expect(skill.after).toContain(`description: ${JSON.stringify("The user's own standards for shipping: a \"release\". Use when shipping: a \"release\".")}\n`);
    const mdc = renderPathFile('cursor-globs', { domain: 'release', paths: ['src/**'], rules: [], file: 'jlm-release' }, 'Ship: "it"', '- x');
    expect(mdc).toContain(`description: ${JSON.stringify('Ship: "it" — how this user works (managed by JustLikeMe)')}\n`);
  });

  it("never replaces someone else's jlm-<playbook> link", async () => {
    const theirs = join(root, 'theirs');
    mkdirSync(theirs);
    mkdirSync(join(claude, 'skills'));
    symlinkSync(theirs, join(claude, 'skills', 'jlm-release'));
    const changes = await plan(store, opts());
    expect(changes).toContainEqual(expect.objectContaining({ target: join(claude, 'skills', 'jlm-release'), error: 'not-managed' }));
    applyChanges(changes);
    expect(readlinkSync(join(claude, 'skills', 'jlm-release'))).toBe(theirs);
  });

  it('replaces a skill in the way when asked: ours goes in, undo brings the old one back whole', async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(join(dest, 'notes'), { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'old install');
    writeFileSync(join(dest, 'notes', 'mine.md'), 'my notes');
    applyChanges(await plan(store, opts()));
    const left = await plan(store, opts());
    expect(left).toEqual([expect.objectContaining({ target: dest, error: 'not-managed' })]);
    const res = applyChanges(replacements(left, [dest]));
    expect(res.failed).toEqual([]);
    expect(readlinkSync(dest)).toBe(join(jlm, 'skills', 'jlm-release'));
    expect(await plan(store, opts())).toEqual([]);
    expect(undo(res.applyId)).toEqual({ skipped: [] });
    expect(lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(read(join(dest, 'SKILL.md'))).toBe('old install');
    expect(read(join(dest, 'notes', 'mine.md'))).toBe('my notes');
  });

  it('replaces a link of theirs without touching what it points to; undo links it again', async () => {
    const theirs = join(root, 'theirs');
    mkdirSync(theirs);
    writeFileSync(join(theirs, 'SKILL.md'), 'old');
    mkdirSync(join(claude, 'skills'));
    const dest = join(claude, 'skills', 'jlm-release');
    symlinkSync(theirs, dest);
    // Before any apply: our skill source is written along with it, and nothing else.
    const res = applyChanges(replacements(await plan(store, opts()), [dest]));
    expect(res.failed).toEqual([]);
    expect(read(join(dest, 'SKILL.md'))).toContain('Release notes are concise');
    expect(existsSync(join(claude, 'CLAUDE.md'))).toBe(false);
    expect(read(join(theirs, 'SKILL.md'))).toBe('old');
    undo(res.applyId);
    expect(readlinkSync(dest)).toBe(theirs);
  });

  it('a replacement that cannot be put in leaves the old folder where it was', async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'old install');
    const res = applyChanges(replacements(await plan(store, opts()), [dest]), { symlink: () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); } });
    expect(res.failed).toEqual([{ target: dest, reason: 'disk full' }]);
    expect(read(join(dest, 'SKILL.md'))).toBe('old install');
  });

  it('replaces only what the plan skipped as not ours', async () => {
    const changes = await plan(store, opts());
    expect(() => replacements(changes, [join(claude, 'CLAUDE.md')])).toThrow(/nothing to replace/);
    expect(() => replacements(changes, [join(root, 'home')])).toThrow(/nothing to replace/);
    expect(() => replacements(changes, [])).toThrow(/nothing to replace/);
  });

  it('uninstall puts a replaced folder back', async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'mine');
    applyChanges(replacements(await plan(store, opts()), [dest]));
    uninstall({ env: { HOME: join(root, 'home') }, platform: 'darwin' });
    expect(existsSync(jlm)).toBe(false);
    expect(lstatSync(dest).isSymbolicLink()).toBe(false);
    expect(read(join(dest, 'SKILL.md'))).toBe('mine');
  });

  it('reports an apply record it cannot read', async () => {
    mkdirSync(join(jlm, 'apply', 'broken'), { recursive: true });
    writeFileSync(join(jlm, 'apply', 'broken', 'manifest.json'), '{"applyId": ');
    const changes = await plan(store, opts());
    const bad = changes.find((c) => c.error === 'unreadable-manifest');
    expect(bad).toMatchObject({ target: join(jlm, 'apply', 'broken', 'manifest.json'), agent: 'shared' });
  });

  it("links Codex skills into ~/.agents/skills and takes ours out of ~/.codex/skills", async () => {
    // An older version's link.
    mkdirSync(join(jlm, 'skills', 'jlm-release'), { recursive: true });
    mkdirSync(join(codex, 'skills'));
    symlinkSync(join(jlm, 'skills', 'jlm-release'), join(codex, 'skills', 'jlm-release'));
    // A skill of the user's own there stays.
    mkdirSync(join(codex, 'skills', 'jlm-mine'));
    const res = applyChanges(await plan(store, opts()));
    expect(res.failed).toEqual([]);
    expect(existsSync(join(codex, 'skills', 'jlm-release'))).toBe(false);
    expect(existsSync(join(codex, 'skills', 'jlm-mine'))).toBe(true);
    expect(lstatSync(join(root, 'home', '.agents', 'skills', 'jlm-release')).isSymbolicLink()).toBe(true);
  });
});

describe('uninstall', GIT_SUITE, () => {
  it('takes out what apply wrote where our marker is still there, and deletes the data folder', async () => {
    writeFileSync(join(claude, 'CLAUDE.md'), '# Mine\n');
    applyChanges(await plan(store, opts()));
    expect(read(join(project, 'CLAUDE.local.md'))).toContain(START);

    const res = uninstall({ planned: await plan(store, opts()), env: { HOME: join(root, 'home') }, platform: 'darwin' });
    expect(read(join(claude, 'CLAUDE.md'))).toBe('# Mine\n');
    expect(existsSync(join(codex, 'AGENTS.md'))).toBe(false);
    expect(existsSync(join(project, 'CLAUDE.local.md'))).toBe(false);
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(false);
    expect(existsSync(join(root, 'home', '.agents', 'skills', 'jlm-release'))).toBe(false);
    expect(read(exclude()).split('\n')).not.toContain('CLAUDE.local.md');
    expect(res.removed.map((x) => x.target)).toEqual(expect.arrayContaining([join(claude, 'CLAUDE.md'), exclude()]));
    expect(existsSync(jlm)).toBe(false);
    expect(res.data).toEqual({ path: jlm, deleted: true });
  });

  it('leaves files the user took over, and keeps the data folder with --keep-data', async () => {
    store.upsert(r('pr', 'Paths rule', { paths: ['src/**'], scope: `project:${project}` }));
    applyChanges(await plan(store, opts()));
    const ruleFile = join(project, '.claude', 'rules', 'jlm-release.md');
    expect(existsSync(ruleFile)).toBe(true);
    writeFileSync(ruleFile, 'mine now\n');
    const res = uninstall({ keepData: true, env: { HOME: join(root, 'home') }, platform: 'darwin' });
    expect(read(ruleFile)).toBe('mine now\n');
    expect(res.left).toContainEqual(expect.objectContaining({ target: ruleFile }));
    expect(res.left).toContainEqual(expect.objectContaining({ target: jlm }));
    expect(existsSync(join(jlm, 'apply'))).toBe(true);
  });

  it('removes the login item on macOS and Linux, and says what to do on Windows', () => {
    const home = join(root, 'home');
    const plist = join(home, 'Library', 'LaunchAgents', 'JustLikeMe.plist');
    mkdirSync(join(home, 'Library', 'LaunchAgents'), { recursive: true });
    writeFileSync(plist, '<plist><string>JustLikeMe</string></plist>');
    expect(disableAutostart({ platform: 'darwin', env: { HOME: home } })).toEqual({ removed: plist });
    expect(existsSync(plist)).toBe(false);
    const desktop = join(home, '.config', 'autostart', 'JustLikeMe.desktop');
    mkdirSync(join(home, '.config', 'autostart'), { recursive: true });
    writeFileSync(desktop, '[Desktop Entry]\nName=JustLikeMe\n');
    expect(disableAutostart({ platform: 'linux', env: { HOME: home } })).toEqual({ removed: desktop });
    expect(disableAutostart({ platform: 'win32', env: { HOME: home } }).instructions).toMatch(/log in/);
  });

  it('refuses to delete a data folder that is not JustLikeMe\'s', () => {
    const other = join(root, 'not-ours');
    mkdirSync(other);
    writeFileSync(join(other, 'keep.txt'), 'x');
    process.env.JLM_HOME = other;
    const res = uninstall({ env: { HOME: join(root, 'home') }, platform: 'darwin' });
    expect(res.data.deleted).toBe(false);
    expect(read(join(other, 'keep.txt'))).toBe('x');
  });
});
