import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { extract, listCandidates } from '../src/distill/extract.js';
import { getEvidence } from '../src/evidence.js';
import { canonicalProject, clearProjectCache, projectKey, projectOf, sameProject } from '../src/projects.js';
import { commitAll, G, put } from './helpers/git.js';
import { plan } from '../src/apply/apply.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import type { Rule } from '../src/types.js';

let tmp: string;
let repo: string;

beforeEach(() => {
  clearProjectCache();
  tmp = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-proj-'))); // native: long names on Windows, as git gives
  repo = join(tmp, 'shop');
  mkdirSync(join(repo, 'packages/ui'), { recursive: true });
  G(repo, 'init', '-q');
  G(repo, 'remote', 'add', 'origin', 'git@github.com:Acme/Shop.git');
  put(repo, 'packages/ui/a.txt', 'a');
  commitAll(repo, 'init');
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

describe('projectOf: a project is a git repo', () => {
  it('a subfolder resolves to the repo root and its GitHub repo', () => {
    expect(projectOf(join(repo, 'packages/ui'))).toEqual({ root: repo, github: 'acme/shop' });
    expect(sameProject(join(repo, 'packages/ui'), repo)).toBe(true);
  });

  it('a linked worktree resolves to the main checkout', () => {
    const wt = join(tmp, 'shop-wt');
    G(repo, 'worktree', 'add', '-q', wt);
    expect(projectOf(wt)).toEqual({ root: repo, github: 'acme/shop' });
    // A worktree that was deleted inside the repo folder still resolves to the repo.
    expect(projectOf(join(repo, '.claude/worktrees/gone')).root).toBe(repo);
  });

  it('two clones of one GitHub repo are the same project; github: refs too', () => {
    const clone = join(tmp, 'shop-2');
    G(tmp, 'clone', '-q', repo, clone);
    G(clone, 'remote', 'set-url', 'origin', 'https://github.com/acme/shop');
    expect(sameProject(clone, repo)).toBe(true);
    expect(sameProject('github:Acme/Shop', repo)).toBe(true);
    expect(projectKey(clone)).toBe(projectKey('github:acme/shop'));
  });

  it('a folder outside git is its own project; different repos differ', () => {
    const plain = join(tmp, 'plain');
    mkdirSync(plain);
    expect(projectOf(plain)).toEqual({ root: plain });
    expect(sameProject(plain, repo)).toBe(false);
  });

  it('canonicalProject stores the repo root, maps github: to a known checkout, and keeps typed names', () => {
    expect(canonicalProject(join(repo, 'packages/ui'))).toBe(repo);
    expect(canonicalProject('github:acme/shop', [join(tmp, 'elsewhere'), join(repo, 'packages')])).toBe(repo);
    expect(canonicalProject('github:acme/other', [repo])).toBe('github:acme/other');
    expect(canonicalProject('shop')).toBe('shop');
  });
});


describe('extract files project scopes under the repo', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });

  it('stores the repo root for a subfolder session, and a local checkout for github: evidence', async () => {
    const ins = db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at) VALUES (?, 'prompt', ?, ?, '2026-11-20T00:00:00Z', ?, 's1', NULL, 'now')`);
    ins.run('e1', 'use the ui build script', join(repo, 'packages/ui'), 'f#1');
    ins.run('e2', 'keep PR titles short', 'github:acme/shop', 'f#2');
    db.prepare('INSERT INTO sessions (id, agent, file, project, started_at) VALUES (?,?,?,?,?)').run('s1', 'claude-code', 'f', join(repo, 'packages/ui'), '2026-11-20T00:00:00Z');
    const out = {
      candidates: [
        { domain: 'release', type: 'environment', scope: `project:${join(repo, 'packages/ui')}`, text: 'a', evidenceIds: ['e1'] },
        { domain: 'review', type: 'rule', scope: 'project:github:acme/shop', text: 'b', evidenceIds: ['e2'] },
        // Evidence from this repo cannot scope a rule to another one.
        { domain: 'review', type: 'rule', scope: `project:${tmp}`, text: 'c', evidenceIds: ['e1'] },
      ],
    };
    const res = await extract(db, { evidence: getEvidence(db, ['e1', 'e2']), context: {} }, 'claude', async () => ({ ok: true, text: JSON.stringify(out), usage: {} }));
    expect(res.dropped).toBe(1);
    expect(listCandidates(db, 'pending').map((c) => c.scope).sort()).toEqual([`project:${repo}`, `project:${repo}`]);
  });
});

const rule = (id: string, scope: string): Rule => ({ id, domain: 'release', type: 'rule', scope: scope as Rule['scope'], text: `rule ${id}`, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });

describe('apply uses the repo root', () => {
  const saved = { ...process.env };
  afterEach(() => {
    process.env = { ...saved };
  });

  it('a rule saved for a subfolder is written to the repo root CLAUDE.local.md', async () => {
    process.env.CLAUDE_CONFIG_DIR = join(tmp, 'claude');
    process.env.CODEX_HOME = join(tmp, 'codex');
    process.env.JLM_HOME = join(tmp, 'jlm');
    const store = new PlaybookStore(openDb(':memory:'), join(tmp, 'jlm', 'playbooks'));
    store.upsert(rule('a', `project:${join(repo, 'packages/ui')}`));
    store.upsert(rule('b', `project:${repo}`));
    const targets = (await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).map((c) => c.target);
    expect(targets).toContain(join(repo, 'CLAUDE.local.md'));
    expect(targets).not.toContain(join(repo, 'packages/ui/CLAUDE.local.md'));
  });

});

