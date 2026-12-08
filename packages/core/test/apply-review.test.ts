import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { plan, applyChanges, excludeLine } from '../src/apply/apply.js';
import { START } from '../src/apply/blocks.js';
import { acquireLock, withApplyLock } from '../src/apply/lock.js';
import { isDataFolder } from '../src/apply/uninstall.js';
import { ensureJlmHome, JLM_MARKER } from '../src/paths.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

let root: string;
let claude: string;
let project: string;
let jlm: string;
let home: string;
let store: PlaybookStore;
const saved = { ...process.env };

const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({
  id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o,
});
const read = (f: string) => readFileSync(f, 'utf8');
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd }).toString();

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-review-')));
  claude = join(root, 'claude');
  project = join(root, 'proj');
  jlm = join(root, 'jlm');
  home = join(root, 'home');
  mkdirSync(claude);
  mkdirSync(project);
  mkdirSync(home);
  git(project, 'init', '-q');
  Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, CODEX_HOME: join(root, 'codex'), JLM_HOME: jlm, GEMINI_CLI_HOME: join(root, 'gemini-home'), HOME: home });
  store = new PlaybookStore(openDb(':memory:'), join(jlm, 'playbooks'));
});

afterEach(() => {
  process.env = { ...saved };
});

describe('a repo no longer known', GIT_SUITE, () => {
  it('loses the block an earlier apply wrote there', async () => {
    const other = join(root, 'other');
    mkdirSync(other);
    git(other, 'init', '-q');
    store.upsert(r('p1', 'OLD TEXT', { scope: `project:${other}` }));
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [project, other] }));
    expect(read(join(other, 'CLAUDE.local.md'))).toContain('OLD TEXT');

    store.upsert(r('p1', 'NEW TEXT', { scope: `project:${other}` }));
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [project] });
    expect(changes).toContainEqual(expect.objectContaining({ target: join(other, 'CLAUDE.local.md'), error: 'unknown-project' }));
    applyChanges(changes);
    // The first apply made the file: emptied of our block, it goes.
    expect(existsSync(join(other, 'CLAUDE.local.md'))).toBe(false);
  });
});

describe('a project below its repo\'s top level', GIT_SUITE, () => {
  it('gets ignore lines anchored at its folder, which git then follows', async () => {
    // A known folder inside a bigger repo (the same happens for one in a dotfiles repo at the home folder).
    const mono = join(root, 'mono');
    const p = join(mono, 'work', 'proj');
    mkdirSync(p, { recursive: true });
    git(mono, 'init', '-q');
    writeFileSync(join(p, 'package.json'), '{}');
    store.upsert(r('p2', 'Proj rule', { scope: 'has:node', paths: ['src/**'] }));
    store.upsert(r('p3', 'Proj rule 2', { scope: 'has:node' }));
    const opts = { minConfidence: 0.5, writeTrackedFiles: false, projects: [p] };
    const changes = await plan(store, opts);
    const ig = changes.filter((c) => c.kind === 'gitignore');
    expect(ig).toHaveLength(1);
    expect(ig[0].target).toBe(join(mono, '.git', 'info', 'exclude'));
    expect(ig[0].lines).toEqual(expect.arrayContaining(['/work/proj/CLAUDE.local.md', '/work/proj/.claude/rules/jlm-release.md']));
    expect(applyChanges(changes).failed).toEqual([]);
    expect(existsSync(join(p, 'CLAUDE.local.md'))).toBe(true);
    expect(existsSync(join(p, '.claude', 'rules', 'jlm-release.md'))).toBe(true);
    expect(git(mono, 'status', '--porcelain', '-uall')).toBe('?? work/proj/package.json\n');
    // Checked relative to the project as before: nothing is missing the second time.
    expect((await plan(store, opts)).some((c) => c.kind === 'gitignore')).toBe(false);
  });

  it('escapes pattern characters in the folder name', () => {
    expect(excludeLine('', 'CLAUDE.local.md')).toBe('CLAUDE.local.md');
    expect(excludeLine('a [x]/b*/', 'CLAUDE.local.md')).toBe('/a \\[x\\]/b\\*/CLAUDE.local.md');
  });
});

describe('nothing that can be written', () => {
  it('makes no apply: no manifest folder, the errors returned', () => {
    const r = applyChanges([{ target: join(project, 'CLAUDE.local.md'), kind: 'block', before: null, after: '', error: 'unknown-project', agent: 'claude' }]);
    expect(r).toEqual({ applyId: '', failed: [{ target: join(project, 'CLAUDE.local.md'), reason: 'unknown-project' }] });
    expect(applyChanges([])).toEqual({ applyId: '', failed: [] });
    expect(existsSync(join(jlm, 'apply')) ? readdirSync(join(jlm, 'apply')) : []).toEqual([]);
  });
});

describe('the apply lock', () => {
  const lockFile = () => join(jlm, 'apply', 'apply.lock');
  beforeEach(() => mkdirSync(join(jlm, 'apply'), { recursive: true }));

  it('takes over a lock older than two minutes even when its pid is alive (reused)', () => {
    writeFileSync(lockFile(), `${process.ppid} ${Date.now() - 3 * 60_000} tag`);
    expect(withApplyLock(() => 'ran', { waitMs: 300 })).toBe('ran');
    expect(existsSync(lockFile())).toBe(false);
  });

  it('takes over an old pid-only lock by its age; a fresh one of a live pid is waited for', () => {
    writeFileSync(lockFile(), String(process.ppid));
    expect(() => withApplyLock(() => 1, { waitMs: 150 })).toThrow(/another apply is running/);
    const old = (Date.now() - 3 * 60_000) / 1000;
    utimesSync(lockFile(), old, old);
    expect(withApplyLock(() => 'ran', { waitMs: 300 })).toBe('ran');
  });

  it('never takes a lock another waiter took over first', () => {
    writeFileSync(lockFile(), `${process.ppid} ${Date.now() - 3 * 60_000} stale`);
    const theirs = `${process.ppid} ${Date.now()} theirs`;
    let once = false;
    // The other waiter takes the stale lock over between our read and our takeover.
    const hooks = {
      beforeTakeover: () => {
        if (once) return;
        once = true;
        writeFileSync(lockFile(), theirs);
      },
    };
    expect(() => acquireLock(lockFile(), 200, hooks)).toThrow(/another apply is running/);
    expect(read(lockFile())).toBe(theirs);
  });
});

describe('the data folder', () => {
  it('is marked when JustLikeMe makes it, and only then', () => {
    const fresh = join(root, 'fresh');
    ensureJlmHome(fresh);
    expect(existsSync(join(fresh, JLM_MARKER))).toBe(true);
    const foreign = join(root, 'precious');
    mkdirSync(foreign);
    writeFileSync(join(foreign, 'thesis.txt'), 'x');
    ensureJlmHome(foreign);
    expect(existsSync(join(foreign, JLM_MARKER))).toBe(false);
  });

  it('counts as ours with the marker, or a database with settings; never a home or an agent home', () => {
    const env = { HOME: home };
    const d = (name: string, files: string[]) => {
      const dir = join(root, name);
      mkdirSync(dir, { recursive: true });
      for (const f of files) writeFileSync(join(dir, f), '');
      return dir;
    };
    expect(isDataFolder(join(root, 'missing'), env)).toBe(null);
    expect(isDataFolder(d('m', [JLM_MARKER]), env)).toBe(true);
    expect(isDataFolder(d('old', ['jlm.db', 'config.json']), env)).toBe(true);
    expect(isDataFolder(d('old2', ['jlm.db', 'daemon.json']), env)).toBe(true);
    expect(isDataFolder(d('dbonly', ['jlm.db', 'thesis.txt']), env)).toBe(false);
    expect(isDataFolder(d('generic', ['skills', 'config.json', 'runs']), env)).toBe(false);
    writeFileSync(join(claude, JLM_MARKER), '');
    writeFileSync(join(claude, 'jlm.db'), '');
    writeFileSync(join(claude, 'config.json'), '');
    expect(isDataFolder(claude, env)).toBe(false);
    writeFileSync(join(home, JLM_MARKER), '');
    expect(isDataFolder(home, env)).toBe(false);
    expect(isDataFolder(root, env)).toBe(false); // holds the home folder
    expect(isDataFolder('/', env)).toBe(false);
  });
});
