import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { learnedNow, learnedSince, snapshot, type Clash } from '../src/distill/learned.js';
import { saveSuggestions, type PlaybookSuggestion } from '../src/distill/suggest.js';
import { finishRun, listRuns, startRun } from '../src/runs.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-learned-');
let db: Db;
beforeEach(() => {
  db = openDb(':memory:');
});

const add = (id: string, quotes: number, over: { status?: string; related?: string; combines?: string[]; promotion?: string } = {}) =>
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, related_to, combines, promotion_of)
     VALUES (?, 'release', 'rule', 'global', ?, ?, 0.5, ?, 'x', 'x', ?, ?, ?)`,
  ).run(id, `text ${id}`, JSON.stringify(Array.from({ length: quotes }, (_, i) => `${id}-${i}`)), over.status ?? 'pending', over.related ?? null, over.combines ? JSON.stringify(over.combines) : null, over.promotion ?? null);
const rule = (id: string, quotes: number) => ({ id, domain: 'release', type: 'rule', scope: 'global', text: `text ${id}`, evidenceIds: Array.from({ length: quotes }, (_, i) => `${i}`) }) as unknown as Rule;

describe('what a learning run learned', () => {
  it('is the suggestions it added, and the rules and suggestions that gained quotes', () => {
    add('old', 1);
    add('same', 1);
    const before = snapshot(db, [rule('r1', 2), rule('r2', 2)], []);
    db.prepare(`UPDATE candidates SET evidence_ids = '["a","b"]' WHERE id = 'old'`).run();
    add('ready', 4);
    add('few', 1);
    add('turned-down', 4, { status: 'rejected' });
    const got = learnedSince(before, db, [rule('r1', 3), rule('r2', 2), rule('accepted-meanwhile', 1)], []);
    expect(got.new.map((r) => r.id)).toEqual(['ready', 'few']);
    expect(got.more.map((r) => r.id)).toEqual(['r1', 'old']);
  });

  it('shows a combined rule for its members, and not one made only of suggestions from before', () => {
    add('a', 1);
    add('b', 1);
    const before = snapshot(db, [], []);
    add('regrouped', 4, { combines: ['a', 'b'] });
    add('n1', 2, { related: 'combined' });
    add('combined', 4, { combines: ['a', 'n1'] });
    add('everywhere', 4, { promotion: 'r1' });
    expect(learnedSince(before, db, [], []).new.map((r) => r.id)).toEqual(['combined']);
  });

  it('has the contradictions and playbooks that came up, not those there before', () => {
    const clash = (id: string, againstId: string): Clash => ({ id, text: id, againstId, against: againstId });
    const playbook = (id: string, title: string): PlaybookSuggestion => ({ id, title, covers: '', when: '', items: [], status: 'pending', createdAt: 'x' });
    saveSuggestions(db, [playbook('p1', 'Payments')]);
    const before = snapshot(db, [], [clash('a', 'b')]);
    expect(learnedSince(before, db, [], [clash('b', 'a')])).toEqual({ new: [], more: [] });
    // A new look writes the open ones again under new ids.
    saveSuggestions(db, [playbook('p2', 'Payments'), playbook('p3', 'Data')]);
    expect(learnedSince(before, db, [], [clash('b', 'a'), clash('c', 'a')])).toMatchObject({ clashes: [{ id: 'c' }], playbooks: [{ id: 'p3', title: 'Data' }] });
  });

  it('says what became of each since', () => {
    for (const [id, status] of [['in', 'pending'], ['few', 'pending'], ['no', 'rejected'], ['skip', 'dismissed'], ['old', 'expired'], ['dropped', 'accepted']]) add(id, 1, { status });
    add('part', 1, { status: 'rejected', related: 'in' });
    const ids = ['in', 'few', 'no', 'skip', 'old', 'dropped', 'part', 'yes', 'merged'];
    const now = learnedNow({ new: ids.map((id) => rule(id, 1)), more: [] }, db, [rule('yes', 1)], new Set(['few']));
    expect(ids.map((id) => now[id].state)).toEqual(['inbox', 'waiting', 'rejected', 'skipped', 'cleared', 'deleted', 'combined', 'accepted', 'gone']);
    expect(now.yes.domain).toBe('release');
  });

  it('is kept with the run, and search finds it', async () => {
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at) VALUES ('m1','prompt','always write the release notes before the build','/p','2026-11-20T00:00:00Z','r','s1',NULL,'x')`).run();
    const text = JSON.stringify({ candidates: [{ domain: 'release', type: 'redline', scope: 'global', text: 'Write release notes before building', evidenceIds: ['m1'] }] });
    const config = { ...defaultConfig(), scan: { since: '2026-01-01' }, github: { enabled: false, limit: 0 } };
    const core = new Core({ db, store: new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks')), config, run: async () => ({ ok: true, text, usage: {} }), clock: () => new Date('2026-11-22T12:00:00Z') });
    await core.distill();
    const [run] = core.runs(1, 'learn');
    expect(run.learned?.new.map((r) => r.text)).toEqual(['Write release notes before building']);
    const id = run.learned!.new[0].id;
    expect(core.getRun(run.id)?.now).toEqual({ [id]: { state: 'inbox' } });
    finishRun(db, startRun(db, 'learn').id, { status: 'done', learned: { new: [], more: [] } });
    expect(listRuns(db, 10, undefined, { q: 'notes building' }).map((r) => r.id)).toEqual([run.id]);
    // Only the rules' text is searched, not the names of the fields around it.
    expect(listRuns(db, 10, undefined, { q: 'domain' })).toEqual([]);
    // Leaving the project out forgets what was said there, here too.
    core.exclude('project', '/p', true);
    expect(core.getRun(run.id)?.learned).toEqual({ new: [], more: [] });
    expect(readFileSync(join(home.root(), 'jlm', 'runs', run.id, 'record.json'), 'utf8')).not.toContain('release notes');
  });
});
