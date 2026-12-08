import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openDb } from '../src/db.js';
import { parsePlaybook, renderPlaybook } from '../src/playbooks/format.js';
import { normalizePaths, pathsOverlap, validPaths } from '../src/playbooks/scope.js';
import { markApplied, notFollowed } from '../src/health.js';
import type { Rule } from '../src/types.js';

const rule = (o: Partial<Rule> = {}): Rule => ({
  id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Use the design tokens', evidenceIds: [], confidence: 0.9, updatedAt: 'x', ...o,
});

describe('path patterns', () => {
  it('accepts project-relative patterns, at most five', () => {
    expect(validPaths(['packages/ui/**', '**/*.test.ts'])).toBe(true);
    expect(validPaths([])).toBe(false);
    expect(validPaths(['/abs/**'])).toBe(false);
    expect(validPaths(['../x'])).toBe(false);
    expect(validPaths(['a/../b'])).toBe(false);
    expect(validPaths(['a\\b'])).toBe(false);
    expect(validPaths(['a,b'])).toBe(false);
    expect(validPaths([' '])).toBe(false);
    expect(validPaths(['My Docs/**'])).toBe(false);
    expect(validPaths(['a', 'b', 'c', 'd', 'e', 'f'])).toBe(false);
    expect(validPaths('src/**')).toBe(false);
  });

  it('normalizes: trimmed, deduped, sorted; empty is no limit', () => {
    expect(normalizePaths([' b/** ', 'a/**', 'a/**'])).toEqual(['a/**', 'b/**']);
    expect(normalizePaths([])).toBeUndefined();
    expect(normalizePaths(undefined)).toBeUndefined();
  });

  it('overlap: no limit overlaps everything; disjoint folders do not', () => {
    expect(pathsOverlap(undefined, ['a/**'])).toBe(true);
    expect(pathsOverlap(['packages/ui/**'], ['packages/ui/**'])).toBe(true);
    expect(pathsOverlap(['packages/**'], ['packages/ui/**'])).toBe(true);
    expect(pathsOverlap(['packages/ui/**'], ['packages/core/**'])).toBe(false);
    expect(pathsOverlap(['**/*.test.ts'], ['packages/ui/**'])).toBe(true);
  });
});

describe('paths in playbook files', () => {
  it('round-trips paths in the id comment', () => {
    const r = rule({ paths: ['**/*.test.ts', 'packages/ui/**'] });
    const md = renderPlaybook('release', 'Release', [r]);
    expect(md).toContain('<!-- jlm:r1 scope=global paths=**/*.test.ts,packages/ui/** -->');
    expect(parsePlaybook(md).rules[0]).toMatchObject({ id: 'r1', scope: 'global', paths: ['**/*.test.ts', 'packages/ui/**'] });
  });

  it('a rule without paths writes and reads no limit (older files too)', () => {
    const md = renderPlaybook('release', 'Release', [rule()]);
    expect(md).toContain('<!-- jlm:r1 scope=global -->');
    expect(parsePlaybook(md).rules[0].paths).toBeUndefined();
  });

  it('a hand-edited bad pattern is read as no limit, keeping the rule', () => {
    const md = '## Rules\n\n- Keep it <!-- jlm:r9 scope=has:ios paths=../x,/abs -->\n';
    const [r] = parsePlaybook(md).rules;
    expect(r).toMatchObject({ id: 'r9', scope: 'has:ios', text: 'Keep it' });
    expect(r.paths).toBeUndefined();
  });
});

describe('database columns added in place', () => {
  it('a database from before paths gets the new columns and keeps its rows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-db-'));
    const file = join(dir, 'jlm.db');
    const old = new DatabaseSync(file);
    old.exec(`CREATE TABLE files (path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL, scanned_at TEXT NOT NULL);
      CREATE TABLE sessions (id TEXT PRIMARY KEY, agent TEXT NOT NULL, file TEXT NOT NULL, project TEXT NOT NULL, started_at TEXT, ended_at TEXT);
      CREATE TABLE evidence (id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, project TEXT NOT NULL, ts TEXT NOT NULL, ref TEXT NOT NULL, session_id TEXT, context TEXT, created_at TEXT NOT NULL, distilled_at TEXT);
      CREATE TABLE candidates (id TEXT PRIMARY KEY, domain TEXT NOT NULL, type TEXT NOT NULL, scope TEXT NOT NULL, text TEXT NOT NULL, evidence_ids TEXT NOT NULL, confidence REAL NOT NULL, status TEXT NOT NULL, conflicts_with TEXT, promotion_of TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, related_to TEXT, combines TEXT, similar_to TEXT, not_similar TEXT);
      CREATE TABLE rules_meta (id TEXT PRIMARY KEY, domain TEXT NOT NULL, evidence_ids TEXT NOT NULL, confidence REAL NOT NULL, updated_at TEXT NOT NULL, orphan INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'rule', scope TEXT NOT NULL DEFAULT 'global');
      CREATE TABLE runs (id TEXT PRIMARY KEY, task TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL, record TEXT NOT NULL);
      CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE exclusions (kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, value));
      INSERT INTO settings (key, value) VALUES ('keep', 'me');
      PRAGMA user_version = 1;`);
    old.close();
    const db = openDb(file);
    const cols = (t: string) => (db.prepare(`PRAGMA table_info(${t})`).all() as { name: string }[]).map((c) => c.name);
    expect(cols('candidates')).toContain('paths');
    expect(cols('rules_meta')).toContain('paths');
    expect(cols('evidence')).toContain('files');
    expect(db.prepare("SELECT value FROM settings WHERE key = 'keep'").get()).toEqual({ value: 'me' });
    db.close();
    // Opening again is a no-op.
    openDb(file).close();
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('paths and rule health', () => {
  it('changing only the paths makes an applied rule count as not applied in that form', () => {
    const db = openDb(':memory:');
    const said = (id: string, s: string, at: string) => {
      db.prepare('INSERT OR IGNORE INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(s, 'claude-code', `/f/${s}`, '/p', at, at);
      db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', 'q', '/p', ?, 'r', ?, 'x')").run(id, at, s);
      return id;
    };
    const r = rule({ evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z'), said('e2', 's2', '2026-11-06T00:00:00Z')] });
    markApplied(db, [r], 'a1', new Date('2026-11-01T00:00:00Z'), ['claude-code']);
    expect(notFollowed(db, [r], new Map(), ['claude-code'])).toHaveLength(1);
    expect(notFollowed(db, [{ ...r, paths: ['packages/ui/**'] }], new Map(), ['claude-code'])).toHaveLength(0);
  });
});

describe('paths through suggestions, merging and the store', () => {
  const insert = (db: ReturnType<typeof openDb>, id: string, text: string, paths?: string[], created = '2026-11-01T00:00:00Z') => {
    db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', 'q', '/p', ?, 'r', NULL, 'x')").run(`ev-${id}`, created);
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, paths)
       VALUES (?, 'release', 'rule', 'global', ?, ?, 0.7, 'pending', ?, ?, ?)`,
    ).run(id, text, JSON.stringify([`ev-${id}`]), created, created, paths ? JSON.stringify(paths) : null);
  };

  it('suggestions with the same words but different paths are not merged', async () => {
    const { mergeCandidates } = await import('../src/distill/merge.js');
    const { listCandidates } = await import('../src/distill/extract.js');
    const db = openDb(':memory:');
    insert(db, 'a', 'Use the design tokens for colors', ['packages/ui/**']);
    insert(db, 'b', 'Use the design tokens for colors', ['apps/web/**']);
    insert(db, 'c', 'Use the design tokens for colors', ['packages/ui/**']);
    mergeCandidates(db);
    const left = listCandidates(db, 'pending');
    expect(left.map((c) => c.paths)).toEqual(expect.arrayContaining([['apps/web/**'], ['packages/ui/**']]));
    expect(left).toHaveLength(2);
  });

  it('opposite suggestions for folders that never meet are not a contradiction', async () => {
    const { mergeCandidates } = await import('../src/distill/merge.js');
    const db = openDb(':memory:');
    insert(db, 'a', 'Write comments in the code', ['packages/ui/**']);
    insert(db, 'b', 'Never write comments in the code', ['packages/core/**']);
    expect(mergeCandidates(db).conflicts).toBe(0);
  });

  it('a suggestion matches an accepted rule only with the same paths', async () => {
    const { mergeCandidates } = await import('../src/distill/merge.js');
    const db = openDb(':memory:');
    insert(db, 'a', 'Use the design tokens for colors', ['packages/ui/**']);
    const got: string[] = [];
    mergeCandidates(db, { rules: [rule({ text: 'Use the design tokens for colors' })], onRuleEvidence: (id) => got.push(id) });
    expect(got).toEqual([]);
  });

  it('a scope change with paths, then accepting, gives the rule those paths', async () => {
    const { review } = await import('../src/distill/review.js');
    const db = openDb(':memory:');
    insert(db, 'a', 'Use the design tokens for colors');
    review(db, 'a', { kind: 'scope', scope: 'global', paths: ['packages/ui/**'] }, () => {});
    let saved: Rule | undefined;
    review(db, 'a', { kind: 'accept' }, (r) => (saved = r));
    expect(saved?.paths).toEqual(['packages/ui/**']);
  });

  it('the store keeps paths through upsert and section saves', async () => {
    const { PlaybookStore } = await import('../src/playbooks/store.js');
    const dir = mkdtempSync(join(tmpdir(), 'jlm-pb-'));
    const store = new PlaybookStore(openDb(':memory:'), dir);
    store.upsert(rule({ paths: ['packages/ui/**'] }));
    expect(store.list()[0].paths).toEqual(['packages/ui/**']);
    store.setSection('release', 'rule', [{ id: 'r1', text: 'Use the design tokens', scope: 'global', paths: ['apps/**'] }]);
    expect(store.list()[0].paths).toEqual(['apps/**']);
    store.setSection('release', 'rule', [{ id: 'r1', text: 'Use the design tokens', scope: 'global' }]);
    expect(store.list()[0].paths).toBeUndefined();
    rmSync(dir, { recursive: true, force: true });
  });
});
