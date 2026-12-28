import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { forgetApply, forgetRules, keepRule, keepWatching, markApplied, notFollowed, stale, suggestStronger } from '../src/health.js';
import { clearProjectCache } from '../src/projects.js';
import { clearTraitCache } from '../src/traits.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import type { Rule } from '../src/types.js';
import { G, put } from './helpers/git.js';

let tmp: string;
let db: Db;
let app: string;
let web: string;
beforeEach(() => {
  clearProjectCache();
  clearTraitCache();
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-health-')));
  db = openDb(':memory:');
  app = repo('app', { 'android/build.gradle': '' });
  web = repo('site', { 'package.json': JSON.stringify({ dependencies: { next: '1' } }) });
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

function repo(name: string, files: Record<string, string>) {
  const root = join(tmp, name);
  for (const [f, c] of Object.entries(files)) put(root, f, c);
  G(root, 'init', '-q');
  return root;
}
const rule = (id: string, over: Partial<Rule> = {}): Rule => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text: `rule ${id}`, evidenceIds: [], confidence: 0.9, updatedAt: '2026-01-01T00:00:00Z', ...over });
/** One message the user typed, in a session that started at `at` in `project`. */
function said(id: string, session: string, at: string, project = app, agent = 'claude-code') {
  db.prepare('INSERT OR IGNORE INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(session, agent, `/f/${session}`, project, at, at);
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', ?, ?, ?, 'r', ?, 'x')").run(id, `quote ${id}`, project, at, session);
  return id;
}
const APPLIED = new Date('2026-11-01T00:00:00Z');
const ALL = ['claude-code', 'codex', 'gemini', 'cursor'] as const;

describe('not followed', () => {
  it('flags an applied rule said again in two sessions after it was applied, in a project where it applies', () => {
    const ids = [said('e0', 's0', '2026-10-01T00:00:00Z'), said('e1', 's1', '2026-11-05T00:00:00Z'), said('e2', 's1', '2026-11-05T01:00:00Z'), said('e3', 's2', '2026-11-09T00:00:00Z')];
    const r = rule('r1', { evidenceIds: ids });
    markApplied(db, [r], 'a1', APPLIED, ALL);
    const [f] = notFollowed(db, [r], new Map(), ALL);
    // e0 came before it was applied; e1 and e2 are one session.
    expect(f).toMatchObject({ ruleId: 'r1', sessions: 2, since: APPLIED.toISOString(), lastSaidAt: '2026-11-09T00:00:00Z', evidenceIds: ['e3', 'e2', 'e1'] });
  });

  it('one session, a rule never applied, or quotes from projects it does not reach are not enough', () => {
    const one = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z')] });
    const never = rule('r2', { evidenceIds: [said('e2', 's2', '2026-11-05T00:00:00Z'), said('e3', 's3', '2026-11-06T00:00:00Z')] });
    const elsewhere = rule('r3', { scope: 'has:android', evidenceIds: [said('e4', 's4', '2026-11-05T00:00:00Z', web), said('e5', 's5', '2026-11-06T00:00:00Z', web)] });
    markApplied(db, [one, elsewhere], 'a1', APPLIED, ALL);
    expect(notFollowed(db, [one, never, elsewhere], new Map(), ALL)).toEqual([]);
  });

  it('prompts to any agent that gets the rules count (Gemini CLI, Cursor too); review comments do not', () => {
    db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('rc', 'review-comment', 'q', 'github:a/b', '2026-11-07T00:00:00Z', 'u', 'x')").run();
    const r = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z', app, 'gemini'), 'rc'] });
    markApplied(db, [r], 'a1', APPLIED, ALL);
    expect(notFollowed(db, [r], new Map(), ALL)).toEqual([]);
    expect(notFollowed(db, [{ ...r, evidenceIds: [...r.evidenceIds, said('e2', 's2', '2026-11-08T00:00:00Z', app, 'cursor')] }], new Map(), ALL)).toMatchObject([{ sessions: 2, evidenceIds: ['e2', 'e1'] }]);
  });

  it('only prompts to agents the rule reached, among those still given rules, count', () => {
    const r = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z', app, 'gemini'), said('e2', 's2', '2026-11-06T00:00:00Z', app, 'gemini')] });
    // Applied to Claude Code only: what was typed to Gemini CLI says nothing.
    markApplied(db, [r], 'a1', APPLIED, ['claude-code']);
    expect(notFollowed(db, [r], new Map(), ALL)).toEqual([]);
    // Applied to Gemini CLI too, but the user turned its rules off since: still nothing.
    markApplied(db, [r], 'a2', new Date('2026-11-02T00:00:00Z'), ['gemini']);
    expect(notFollowed(db, [r], new Map(), ['claude-code'])).toEqual([]);
    expect(notFollowed(db, [r], new Map(), ALL)).toHaveLength(1);
  });

  it('counts the suggestions it already covers, waiting in the Inbox', () => {
    const r = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z')] });
    said('e2', 's2', '2026-11-06T00:00:00Z');
    markApplied(db, [r], 'a1', APPLIED, ALL);
    expect(notFollowed(db, [r], new Map([['r1', ['e2']]]), ALL)[0]?.sessions).toBe(2);
  });

  it('starts over when the rule is reworded, the apply is undone, or the user keeps watching', () => {
    const r = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z'), said('e2', 's2', '2026-11-06T00:00:00Z')] });
    markApplied(db, [r], 'a1', APPLIED, ALL);
    expect(notFollowed(db, [{ ...r, text: 'Firmer rule' }], new Map(), ALL)).toEqual([]);
    expect(notFollowed(db, [{ ...r, type: 'redline' }], new Map(), ALL)).toEqual([]);
    keepWatching(db, 'r1', new Date('2026-11-07T00:00:00Z'));
    expect(notFollowed(db, [r], new Map(), ALL)).toEqual([]);
    keepWatching(db, 'r1', new Date('2026-11-02T00:00:00Z'));
    expect(notFollowed(db, [r], new Map(), ALL)).toHaveLength(1);
    // Applying again in the same form keeps the first apply time; undoing the first apply forgets it.
    markApplied(db, [r], 'a2', new Date('2026-11-20T00:00:00Z'), ALL);
    expect(notFollowed(db, [r], new Map(), ALL)).toHaveLength(1);
    forgetApply(db, 'a1');
    expect(notFollowed(db, [r], new Map(), ALL)).toEqual([]);
  });
});

describe('stale', () => {
  const now = new Date('2026-11-28T00:00:00Z');
  const repos = (appAt: string, webAt = '2026-11-27T00:00:00Z') => [
    { root: app, traits: ['android', 'mobile'], lastAt: appAt },
    { root: web, traits: ['web', 'nextjs'], lastAt: webAt },
  ];

  it('offers a platform rule whose projects went quiet and that nobody said in 90 days; a global one only after 120', () => {
    const old = said('e1', 's1', '2026-06-01T00:00:00Z');
    const android = rule('r1', { scope: 'has:android', evidenceIds: [old] });
    const global = rule('r2', { evidenceIds: [said('e3', 's3', '2026-08-15T00:00:00Z')] });
    expect(stale(db, [android, global], repos('2026-07-01T00:00:00Z'), now)).toEqual([{ ruleId: 'r1', reason: 'quiet', lastWorkedAt: '2026-07-01T00:00:00Z' }]);
    // A global rule nobody said in 120 days is offered with when it was last said; one written by hand never is.
    const quietGlobal = rule('r4', { evidenceIds: [old] });
    const [g] = stale(db, [quietGlobal, rule('r5', { evidenceIds: [] })], repos('2026-11-20T00:00:00Z'), now);
    expect(g).toMatchObject({ ruleId: 'r4', reason: 'unsaid', lastSaidAt: '2026-06-01T00:00:00Z' });
    expect(g.detail).toMatch(/180 days/);
    keepRule(db, 'r4', now);
    expect(stale(db, [quietGlobal], repos('2026-11-20T00:00:00Z'), now)).toEqual([]);
    // Recent Android work, or saying it lately, keeps it.
    expect(stale(db, [android], repos('2026-11-20T00:00:00Z'), now)).toEqual([]);
    const recent = rule('r3', { scope: 'has:android', evidenceIds: [said('e2', 's2', '2026-11-10T00:00:00Z')] });
    expect(stale(db, [recent], repos('2026-07-01T00:00:00Z'), now)).toEqual([]);
  });

  it('a global rule learned from old history counts its silence from when it was accepted or applied, not its quote', () => {
    const old = said('e1', 's1', '2026-03-01T00:00:00Z');
    const r = rule('r1', { evidenceIds: [old] });
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES ('r1', 'workstyle', 'rule', 'global', 'rule r1', '["e1"]', 0.5, 'accepted', '2026-03-02T00:00:00Z', '2026-11-20T00:00:00Z')`,
    ).run();
    expect(stale(db, [r], repos('2026-11-20T00:00:00Z'), now)).toEqual([]);
    // Accepted long ago, but applied in its current form lately: still not offered.
    db.prepare("UPDATE candidates SET updated_at = '2026-04-01T00:00:00Z' WHERE id = 'r1'").run();
    markApplied(db, [r], 'a1', new Date('2026-11-01T00:00:00Z'), ['claude-code']);
    expect(stale(db, [r], repos('2026-11-20T00:00:00Z'), now)).toEqual([]);
    // Neither recent: offered, with when it was last said.
    forgetApply(db, 'a1');
    expect(stale(db, [r], repos('2026-11-20T00:00:00Z'), now)).toMatchObject([{ ruleId: 'r1', reason: 'unsaid', lastSaidAt: '2026-03-01T00:00:00Z' }]);
  });

  it('a project rule whose folder is gone, and keeping a rule hides it for another 90 days', () => {
    const gone = rule('r1', { scope: `project:${join(tmp, 'deleted-app')}`, evidenceIds: [said('e1', 's1', '2026-06-01T00:00:00Z')] });
    expect(stale(db, [gone], repos('2026-11-20T00:00:00Z'), now)).toEqual([{ ruleId: 'r1', reason: 'gone' }]);
    keepRule(db, 'r1', new Date('2026-11-01T00:00:00Z'));
    expect(stale(db, [gone], repos('2026-11-20T00:00:00Z'), now)).toEqual([]);
    expect(stale(db, [gone], repos('2026-11-20T00:00:00Z'), new Date('2027-02-15T00:00:00Z'))).toHaveLength(1);
  });

  it('forgets what it recorded about deleted rules', () => {
    const r = rule('r1', { evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z'), said('e2', 's2', '2026-11-06T00:00:00Z')] });
    markApplied(db, [r], 'a1', APPLIED, ALL);
    forgetRules(db, ['r1']);
    expect(notFollowed(db, [r], new Map(), ALL)).toEqual([]);
  });
});

describe('firmer wording', () => {
  it('asks once per wording, keeps the meaning in the prompt, and attaches the suggestion to that exact text', async () => {
    const r = rule('r1', { text: 'Test on the simulator first', evidenceIds: [said('e1', 's1', '2026-11-05T00:00:00Z'), said('e2', 's2', '2026-11-06T00:00:00Z')] });
    markApplied(db, [r], 'a1', APPLIED, ALL);
    const prompts: string[] = [];
    const run = async (req: RunRequest): Promise<RunResult> => {
      prompts.push(req.prompt);
      return { ok: true, text: JSON.stringify({ rules: [{ id: 'r1', text: 'Before any device install, run the whole flow in the iOS simulator.' }, { id: 'nope', text: 'x' }] }), usage: {} };
    };
    const quote = (ids: string[]) => ids.map((id) => `quote ${id}`);
    expect(await suggestStronger(db, 'claude', run, [r], notFollowed(db, [r], new Map(), ALL), quote)).toEqual({ suggested: 1 });
    expect(prompts[0]).toContain('id r1: Test on the simulator first');
    expect(prompts[0]).toContain('said again: quote e2');
    expect(notFollowed(db, [r], new Map(), ALL)[0]?.stronger).toBe('Before any device install, run the whole flow in the iOS simulator.');
    // Not asked again for the same wording.
    await suggestStronger(db, 'claude', run, [r], notFollowed(db, [r], new Map(), ALL), quote);
    expect(prompts).toHaveLength(1);
    // A failed call suggests nothing and says why.
    const r2 = rule('r2', { evidenceIds: r.evidenceIds });
    markApplied(db, [r2], 'a1', APPLIED, ALL);
    const fail = async (): Promise<RunResult> => ({ ok: false, error: 'quota', message: 'limit' });
    expect(await suggestStronger(db, 'claude', fail, [r, r2], notFollowed(db, [r, r2], new Map(), ALL), quote)).toEqual({ suggested: 0, error: 'quota: limit' });
    // Answers that never parse are not paid for on every run: after two, it rests for a day.
    const at = (h: number) => new Date(APPLIED.getTime() + h * 3_600_000);
    let calls = 0;
    const junk = async (): Promise<RunResult> => (calls++, { ok: true, text: 'no', usage: {} });
    for (const h of [0, 1, 2, 3]) await suggestStronger(db, 'claude', junk, [r, r2], notFollowed(db, [r, r2], new Map(), ALL), quote, undefined, undefined, at(h));
    expect(calls).toBe(2);
    await suggestStronger(db, 'claude', junk, [r, r2], notFollowed(db, [r, r2], new Map(), ALL), quote, undefined, undefined, at(26));
    expect(calls).toBe(3);
  });
});
