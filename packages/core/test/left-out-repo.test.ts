import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { plan, applyChanges } from '../src/apply/apply.js';
import { START } from '../src/apply/blocks.js';
import { addExclusion, leftOutBy, leftOutRoots, projectLeftOut, removeExclusion } from '../src/indexer.js';
import { listSessions } from '../src/sessions.js';
import { pruneRuleEvidence } from '../src/evidence.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

let root: string;
let repo: string;
let db: Db;
let store: PlaybookStore;
const saved = { ...process.env };
const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });
const quote = (id: string, project: string) =>
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', 'q', ?, '2026-11-20', 'r', 'x')").run(id, project);

beforeEach(() => {
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-leftout-'))); // long names on Windows, as agents record
  repo = join(root, 'repo');
  mkdirSync(join(repo, 'app'), { recursive: true });
  execFileSync('git', ['init', '-q'], { cwd: repo });
  Object.assign(process.env, {
    JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'),
    GEMINI_CLI_HOME: join(root, 'gemini'), HOME: join(root, 'home'),
  });
  mkdirSync(join(root, 'claude'));
  db = openDb(':memory:');
  store = new PlaybookStore(db, join(root, 'jlm', 'playbooks'));
});
afterEach(() => {
  process.env = { ...saved };
});

describe('leaving a repo out', GIT_SUITE, () => {
  it('covers the whole repo: its other folders, and ones first used later', () => {
    addExclusion(db, 'project', join(repo, 'app'));
    expect([...leftOutRoots(db)]).toEqual([repo]);
    expect(projectLeftOut(db, repo)).toBe(true);
    expect(projectLeftOut(db, join(repo, 'later', 'folder'))).toBe(true);
    expect(projectLeftOut(db, join(root, 'elsewhere'))).toBe(false);
    // Added back from any folder of it: the whole repo comes back.
    removeExclusion(db, 'project', repo);
    expect(projectLeftOut(db, join(repo, 'app'))).toBe(false);
  });

  it('a plain folder left out covers everything inside it, git repos in it too; adding one back adds the folder back', () => {
    const work = join(root, 'work');
    const nested = join(work, 'client', 'site');
    mkdirSync(join(work, 'notes'), { recursive: true });
    mkdirSync(nested, { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: nested });
    addExclusion(db, 'project', work);
    expect(projectLeftOut(db, join(work, 'notes'))).toBe(true);
    expect(leftOutBy(db, join(nested, 'src'))).toBe(work);
    expect(projectLeftOut(db, repo)).toBe(false);
    // The nested repo is left out whole, so it is in the repos nothing is written into once it has sessions.
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at) VALUES ('s1', 'claude', '/f', ?, '2026-11-20')").run(nested);
    expect(leftOutRoots(db).has(nested)).toBe(true);
    // Sessions shows it left out, and with which folder; adding it back adds that folder back.
    const pg = listSessions(db, {});
    expect(pg.sessions[0].leftOut).toBe('project');
    expect(pg.projects.find((x) => x.project === nested)).toMatchObject({ leftOut: true, leftOutWith: work });
    removeExclusion(db, 'project', nested);
    expect(projectLeftOut(db, join(work, 'notes'))).toBe(false);
  });

  it('added back, every folder of it is read again, not only the one named', () => {
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at) VALUES ('s1', 'claude', '/f1', ?, '2026-11-20'), ('s2', 'claude', '/f2', ?, '2026-11-20')").run(join(repo, 'app'), repo);
    db.prepare("INSERT INTO files (path, mtime, size, scanned_at) VALUES ('/f1', 1, 1, 'x'), ('/f2', 1, 1, 'x')").run();
    addExclusion(db, 'project', repo);
    removeExclusion(db, 'project', repo);
    expect(db.prepare('SELECT path FROM files').all()).toEqual([]);
  });

  it("covers the repo's GitHub review comments too", () => {
    execFileSync('git', ['remote', 'add', 'origin', 'https://github.com/Owner/Repo.git'], { cwd: repo });
    quote('rc', 'github:owner/repo');
    addExclusion(db, 'project', repo);
    expect(leftOutBy(db, 'github:owner/repo')).toBe(repo);
    expect(db.prepare("SELECT id FROM evidence WHERE id = 'rc'").all()).toEqual([]);
  });

  it('forgets what was said anywhere in it, from suggestions and from the quotes of accepted rules (the rules stay)', () => {
    quote('a', repo);
    quote('b', join(repo, 'app'));
    quote('c', join(root, 'other'));
    store.upsert(r('keep', 'Release notes are concise', { evidenceIds: ['a', 'b', 'c'] }));
    addExclusion(db, 'project', repo);
    expect(db.prepare('SELECT id FROM evidence').all()).toEqual([{ id: 'c' }]);
    expect(store.list().find((x) => x.id === 'keep')!.evidenceIds).toEqual(['c']);
  });

  it('quotes an older version forgot without telling the rules are dropped from them', () => {
    quote('c', repo);
    store.upsert(r('keep', 'Release notes are concise', { evidenceIds: ['gone', 'c'] }));
    expect(pruneRuleEvidence(db)).toBe(1);
    expect(store.list()[0].evidenceIds).toEqual(['c']);
  });

  it('stops rules being written into it, and the next apply takes out what was written there', async () => {
    store.upsert(r('p1', 'Use build-ipa.sh', { scope: `project:${repo}` }));
    store.upsert(r('g1', 'Release notes are concise'));
    const local = join(repo, 'CLAUDE.local.md');
    await applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [repo] }));
    expect(readFileSync(local, 'utf8')).toContain('Use build-ipa.sh');
    // Left out: the repo is no longer a known one, and is named as left out.
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, projects: [], leftOut: (root) => root === repo });
    expect(changes.filter((c) => c.target.startsWith(repo) && c.after.includes('Use build-ipa.sh'))).toEqual([]);
    expect(changes.some((c) => c.error === 'unknown-project')).toBe(false);
    await applyChanges(changes);
    expect(existsSync(local) ? readFileSync(local, 'utf8') : '').not.toContain(START);
    // The rule itself stays, and the global files keep the rest.
    expect(store.list().map((x) => x.id).sort()).toEqual(['g1', 'p1']);
    expect(readFileSync(join(root, 'claude', 'CLAUDE.md'), 'utf8')).toContain('Release notes are concise');
  });
});
