import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { plan, applyChanges, undo, readManifests, replacements, excludeWithoutGit, listApplies, MANAGED } from '../src/apply/apply.js';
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
/** Windows has no POSIX modes, and root reads and writes whatever they say. */
const noModes = process.platform === 'win32' || process.getuid?.() === 0;
/** Bytes that are not UTF-8: UTF-16 with a byte order mark (PowerShell's `>`), and "规则\n" in GBK, "café\n" in Latin-1. */
const FOREIGN: [string, Buffer][] = [
  ['UTF-16', Buffer.from('\ufeff# Mine\n', 'utf16le')],
  ['UTF-16 without a byte order mark', Buffer.from('# Mine\n', 'utf16le')],
  ['GBK', Buffer.from([0xb9, 0xe6, 0xd4, 0xf2, 0x0a])],
  ['Latin-1', Buffer.from('caf\xe9\n', 'latin1')],
];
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

describe('files that cannot be written back exactly are left alone', GIT_SUITE, () => {
  it.each(FOREIGN)('%s: reported in the plan, never written, and the other files still are', async (_, bytes) => {
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, bytes);
    const changes = await plan(store, opts());
    expect(changes.filter((c) => c.target === f)).toEqual([expect.objectContaining({ error: 'not-utf8' })]);
    const res = applyChanges(changes);
    expect(res.failed).toEqual([{ target: f, reason: 'not-utf8' }]);
    expect(readFileSync(f)).toEqual(bytes);
    expect(read(join(codex, 'AGENTS.md'))).toContain('Release notes are concise');
    expect(undo(res.applyId).skipped).toEqual([]);
    expect(readFileSync(f)).toEqual(bytes);
  });

  it('a file saved in another encoding after the preview, or after the apply', async () => {
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, '# Mine\n');
    const changes = await plan(store, opts());
    const utf16 = FOREIGN[0][1];
    writeFileSync(f, utf16);
    expect(applyChanges(changes).failed).toEqual([{ target: f, reason: 'not-utf8' }]);
    expect(readFileSync(f)).toEqual(utf16);

    writeFileSync(f, '# Mine\n');
    const { applyId } = applyChanges(await plan(store, opts()));
    const saved16 = Buffer.from('\ufeff' + read(f), 'utf16le');
    writeFileSync(f, saved16);
    expect(undo(applyId).skipped).toEqual([f]);
    expect(readFileSync(f)).toEqual(saved16);
    // Our block may still be in it: said on the next plan even with no rules left, and by uninstall.
    store.remove('g1');
    expect((await plan(store, opts())).filter((c) => c.target === f)).toEqual([expect.objectContaining({ error: 'not-utf8' })]);
    expect(uninstall({ env: { HOME: join(root, 'home') }, platform: 'darwin' }).left).toContainEqual({ target: f, reason: 'not-utf8' });
    expect(readFileSync(f)).toEqual(saved16);
  });

  it.each([['a byte order mark and CRLF', '\ufeff# Mine\r\n\r\ntext\r\n'], ['no newline at the end', '# Mine'], ['blank lines around', '\n\n# Mine \n\n\n'], ['nothing in it', '']])('UTF-8 with %s comes back byte for byte', async (_, text) => {
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, text);
    const { applyId, failed } = applyChanges(await plan(store, opts()));
    expect(failed).toEqual([]);
    expect(read(f)).toContain('Release notes are concise');
    expect(undo(applyId).skipped).toEqual([]);
    expect(readFileSync(f)).toEqual(Buffer.from(text));
  });

  it.skipIf(noModes)('one that cannot be read is not taken for a missing one', async () => {
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, '# Mine\n');
    const before = await plan(store, opts());
    chmodSync(f, 0);
    const changes = await plan(store, opts());
    expect(changes.filter((c) => c.target === f)).toEqual([expect.objectContaining({ error: 'cannot-read' })]);
    // Also when it became unreadable after the preview.
    for (const cs of [changes, before]) {
      const res = applyChanges(cs);
      expect(res.failed).toContainEqual({ target: f, reason: 'cannot-read' });
      expect(undo(res.applyId).skipped).toEqual([]);
    }
    chmodSync(f, 0o644);
    expect(read(f)).toBe('# Mine\n');

    const { applyId } = applyChanges(await plan(store, opts()));
    const written = read(f);
    chmodSync(f, 0);
    expect(undo(applyId).skipped).toEqual([f]);
    expect(uninstall({ keepData: true, env: { HOME: join(root, 'home') }, platform: 'darwin' }).left).toContainEqual({ target: f, reason: 'cannot-read' });
    chmodSync(f, 0o644);
    expect(read(f)).toBe(written);
  });

  it('a symlink to a file that does not exist yet stays when the file we made goes', async () => {
    const f = join(claude, 'CLAUDE.md');
    const real = join(root, 'dotfiles', 'CLAUDE.md');
    mkdirSync(join(root, 'dotfiles'));
    symlinkSync(real, f);
    const { applyId } = applyChanges(await plan(store, opts()));
    expect(read(real)).toContain('Release notes are concise');
    expect(undo(applyId).skipped).toEqual([]);
    expect(readlinkSync(f)).toBe(real);
    expect(existsSync(real)).toBe(false);
  });
});

describe('what an apply did is recorded before it does it', GIT_SUITE, () => {
  /** The plan with the skill links first, so their symlink hook runs before the other files are written. */
  const linksFirst = async () => (await plan(store, opts())).sort((a, b) => Number(b.kind === 'skill-link') - Number(a.kind === 'skill-link'));

  it('a link, and a folder set aside, are in the record when they are made', async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'mine');
    const seen: unknown[] = [];
    const res = applyChanges(replacements(await plan(store, opts()), [dest]), {
      symlink: (t, p, type) => {
        seen.push(readManifests().at(-1)!.entries.find((e) => e.target === p));
        symlinkSync(t, p, type);
      },
    });
    expect(seen).toEqual([expect.objectContaining({ target: dest, before: expect.stringMatching(/^moved:/) })]);
    expect(undo(res.applyId).skipped).toEqual([]);
    expect(read(join(dest, 'SKILL.md'))).toBe('mine');
  });

  it.skipIf(noModes)('when the record cannot be written, the file is not touched and the apply goes on', async () => {
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, '# Mine\n');
    let dir = '';
    const res = applyChanges(await linksFirst(), {
      symlink: (t, p, type) => {
        symlinkSync(t, p, type);
        dir = join(jlm, 'apply', readdirSync(join(jlm, 'apply')).find((n) => n !== 'apply.lock')!);
        chmodSync(dir, 0o500); // stands in for a full disk, from the first link on
      },
    });
    chmodSync(dir, 0o700);
    const link = join(claude, 'skills', 'jlm-release');
    expect(readManifests().at(-1)!.entries.map((e) => e.target)).toEqual([link]);
    expect(lstatSync(link).isSymbolicLink()).toBe(true);
    expect(read(f)).toBe('# Mine\n');
    expect(existsSync(join(codex, 'AGENTS.md'))).toBe(false);
    expect(res.failed.map((x) => x.target)).toEqual(expect.arrayContaining([f, join(codex, 'AGENTS.md')]));
    expect(undo(res.applyId).skipped).toEqual([]);
    expect(lstatSync(link, { throwIfNoEntry: false })).toBeUndefined();
  });

  it('undo of a record whose changes never happened changes nothing', async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'mine');
    const f = join(claude, 'CLAUDE.md');
    writeFileSync(f, '# Mine\n');
    const dir = join(jlm, 'apply', 'crashed');
    mkdirSync(dir, { recursive: true });
    const gone = join(claude, 'rules', 'jlm-release.md');
    const entries = [
      { target: f, kind: 'block', before: '# Mine\n', after: '# Mine\n\nours' },
      { target: gone, kind: 'rule-file', before: null, after: 'managed by JustLikeMe' },
      { target: dest, kind: 'skill-link', before: `moved:${join(dir, 'replaced', '2', 'jlm-release')}`, after: join(jlm, 'skills', 'jlm-release') },
    ];
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify({ applyId: 'crashed', at: '2026-01-01T00:00:00.000Z', entries, failed: [] }));
    expect(undo('crashed')).toEqual({ skipped: [] });
    expect(read(f)).toBe('# Mine\n');
    expect(read(join(dest, 'SKILL.md'))).toBe('mine');
    expect(existsSync(gone)).toBe(false);
  });

  it('every kind of change goes in and comes back', async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    store.upsert(r('pp', 'Paths rule', { scope: `project:${project}`, paths: ['src/**'] }));
    store.upsert(r('gp', 'Paths everywhere', { paths: ['docs/**'] }));
    writeFileSync(join(claude, 'CLAUDE.md'), '# Mine\n');
    const files = () => (readdirSync(root, { recursive: true }) as string[]).filter((n) => !n.startsWith('jlm') && lstatSync(join(root, n)).isFile()).sort().map((n) => [n, read(join(root, n))]);
    const links = () => (readdirSync(root, { recursive: true }) as string[]).filter((n) => !n.startsWith('jlm') && lstatSync(join(root, n)).isSymbolicLink()).sort();
    const start = files();
    const first = applyChanges(await plan(store, opts()));
    expect(first.failed).toEqual([]);
    const applied = [files(), links()];
    // Everything out again: blocks emptied or deleted, rule files and skill links removed.
    for (const id of ['g1', 'p1', 'pp', 'gp']) store.remove(id);
    const second = applyChanges(await plan(store, opts()));
    expect(second.failed).toEqual([]);
    const kinds = new Set(readManifests().flatMap((m) => m.entries.map((e) => e.kind)));
    expect([...kinds].sort()).toEqual(['block', 'file', 'gitignore', 'project-file', 'rule-file', 'skill-link', 'skill-unlink']);
    expect(undo(second.applyId).skipped).toEqual([]);
    expect([files(), links()]).toEqual(applied);
    expect(undo(first.applyId).skipped).toEqual([]);
    expect([files(), links()]).toEqual([start, []]);
  });

  it.skipIf(noModes)('when no file at all can be written, there is no apply', async () => {
    const f = join(claude, 'CLAUDE.md');
    const changes = (await plan(store, opts())).filter((c) => c.target === f);
    chmodSync(claude, 0o500);
    const res = applyChanges(changes);
    chmodSync(claude, 0o700);
    expect(res).toEqual({ applyId: '', failed: [{ target: f, reason: expect.stringContaining('EACCES') }] });
    expect(listApplies()).toEqual([]);
  });

  it('a skill copy of ours the user added files to is theirs: never deleted', async () => {
    const eperm = { symlink: () => { throw Object.assign(new Error('EPERM'), { code: 'EPERM' }); } };
    const first = applyChanges(await plan(store, opts()), eperm);
    const copy = join(claude, 'skills', 'jlm-release');
    expect(existsSync(join(copy, MANAGED))).toBe(true);
    writeFileSync(join(copy, 'notes.md'), 'my notes');
    const again = await plan(store, opts());
    expect(again.find((c) => c.target === copy)).toMatchObject({ error: 'not-managed' });
    applyChanges(again, eperm);
    expect(undo(first.applyId).skipped).toContain(copy);
    uninstall({ env: { HOME: join(root, 'home') }, platform: 'darwin' });
    expect(read(join(copy, 'notes.md'))).toBe('my notes');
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
  /** A skill of the user's that Replace set aside, with ours in its place. */
  const replaced = async () => {
    const dest = join(claude, 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'mine');
    applyChanges(replacements(await plan(store, opts()), [dest]));
    const kept = readManifests().at(-1)!.entries.find((e) => e.target === dest)!.before!.slice('moved:'.length);
    return { dest, kept };
  };
  const run = () => uninstall({ env: { HOME: join(root, 'home') }, platform: 'darwin' });

  it.skipIf(noModes)('keeps its data folder while a skill set aside cannot be put back, and says where it is', async () => {
    const { dest, kept } = await replaced();
    chmodSync(dirname(dest), 0o500);
    const res = run();
    chmodSync(dirname(dest), 0o700);
    expect(res.data).toEqual({ path: jlm, deleted: false });
    expect(res.left).toContainEqual({ target: kept, reason: expect.stringContaining('your own skill') });
    expect(read(join(kept, 'SKILL.md'))).toBe('mine');
    // Once it can be written, uninstalling again finishes.
    expect(run().data.deleted).toBe(true);
    expect(read(join(dest, 'SKILL.md'))).toBe('mine');
  });

  it('keeps its data folder when no record names the skill set aside', async () => {
    const { kept } = await replaced();
    rmSync(join(dirname(dirname(dirname(kept))), 'manifest.json'));
    expect(run().data.deleted).toBe(false);
    expect(read(join(kept, 'SKILL.md'))).toBe('mine');
  });

  it('puts back every skill set aside, each under a free name', async () => {
    const { dest } = await replaced();
    // The user puts another one of their own there, replaced as well, and has the next name taken.
    rmSync(dest, { recursive: true, force: true });
    mkdirSync(dest);
    writeFileSync(join(dest, 'SKILL.md'), 'mine too');
    applyChanges(replacements(await plan(store, opts()), [dest]));
    mkdirSync(`${dest}-before-justlikeme`);
    writeFileSync(join(`${dest}-before-justlikeme`, 'SKILL.md'), 'taken');
    expect(run().data.deleted).toBe(true);
    expect(['', '-before-justlikeme', '-before-justlikeme-2'].map((n) => read(join(dest + n, 'SKILL.md')))).toEqual(['mine too', 'taken', 'mine']);
  });

  it.skipIf(noModes)('goes on past a skills folder it cannot list', async () => {
    applyChanges(await plan(store, opts()));
    chmodSync(join(claude, 'skills'), 0);
    const res = run();
    chmodSync(join(claude, 'skills'), 0o700);
    expect(res.removed.map((x) => x.target)).toContain(join(codex, 'AGENTS.md'));
  });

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
