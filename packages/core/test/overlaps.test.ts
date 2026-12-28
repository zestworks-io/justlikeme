import { beforeEach, describe, expect, it } from 'vitest';
import { join } from 'node:path';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { openDb, setSetting, type Db } from '../src/db.js';
import { compareRules, mergedScope } from '../src/distill/overlaps.js';
import { sayWith } from '../src/distill/prompts.js';
import { suggestStronger } from '../src/health.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { listRuns } from '../src/runs.js';
import { startServer } from '../src/server.js';
import type { Runner } from '../src/runner/ask.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-overlaps-');
let db: Db;
let store: PlaybookStore;
let core: Core;
let sent: string[];
let reply: (prompt: string) => object;

const rule = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text, evidenceIds: [`${id}-e`], confidence: 0.9, updatedAt: '2026-12-01T00:00:00Z', ...o });
const run: Runner = async (req) => (sent.push(req.prompt), { ok: true, text: JSON.stringify(reply(req.prompt)), usage: {} });
/** The label a prompt gave the rule with this text. */
const label = (p: string, text: string) => (JSON.parse(p.split('\n').find((l) => l.startsWith('{"id"') && l.includes(JSON.stringify(text)))!) as { id: string }).id;
const find = (o: { merge?: [string[], string, string?][]; conflicts?: [string, string][] }) => (p: string) => ({
  merge: (o.merge ?? []).map(([ts, text, type = 'rule']) => ({ ids: ts.map((t) => label(p, t)), text, type })),
  conflicts: (o.conflicts ?? []).map((ts) => ({ ids: ts.map((t) => label(p, t)), why: 'Not both.' })),
});
const compare = () => compareRules(db, 'claude', run, () => store.list());

beforeEach(() => {
  db = openDb(':memory:');
  store = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
  core = new Core({ db, store, config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, run, clock: () => new Date('2026-12-27T12:00:00Z') });
  setSetting(db, 'onboarded', '1');
  sent = [];
  reply = find({});
  store.upsert(rule('a', 'Audit the change', { evidenceIds: ['e1'] }));
  store.upsert(rule('b', 'Audit after every change', { domain: 'review', evidenceIds: ['e2', 'e3'], scope: 'has:ios' }));
  store.upsert(rule('c', 'Never push unless told', { type: 'redline' }));
});

describe('comparing accepted rules', () => {
  it('finds merges and contradictions, once: only a new or changed rule is compared again', async () => {
    reply = find({ merge: [[['Audit the change', 'Audit after every change'], 'After every change, audit it']], conflicts: [['Audit the change', 'Never push unless told']] });
    expect(await compare()).toEqual({ found: 2 });
    expect(core.ruleOverlaps()).toMatchObject({ merges: [{ text: 'After every change, audit it', scope: 'global', rules: [{ id: 'a' }, { id: 'b' }] }], clashes: [{ why: 'Not both.', rules: [{ id: 'a' }, { id: 'c' }] }], uncompared: 0 });
    expect(await compare()).toEqual({ found: 0 });
    expect(sent).toHaveLength(1);
    // New quotes are not a change; new wording is, and drops what was found about the old one.
    store.addEvidence('a', ['e9']);
    await compare();
    expect(sent).toHaveLength(1);
    core.editRule('a', { text: 'Audit it' });
    expect(core.ruleOverlaps()).toEqual({ merges: [], clashes: [], uncompared: 1 });
    reply = find({});
    await compare();
    expect(sent).toHaveLength(2);
  });

  it('ignores answers it cannot use: unknown ids, a red line merged with a rule, text too long, a merge of two that contradict', async () => {
    const long = 'word '.repeat(80);
    for (const answer of [
      () => ({ merge: [{ ids: ['a1', 'zz'], text: 'x', type: 'rule' }], conflicts: [{ ids: ['a1'], why: 'x' }] }),
      find({ merge: [[['Audit the change', 'Never push unless told'], 'x']] }),
      find({ merge: [[['Audit the change', 'Audit after every change'], long]] }),
    ]) {
      reply = answer;
      core.lookAgain('comparing');
      expect(await compare()).toEqual({ found: 0 });
    }
    reply = find({ merge: [[['Audit the change', 'Audit after every change'], 'x']], conflicts: [['Audit the change', 'Audit after every change']] });
    core.lookAgain('comparing');
    await compare();
    expect(core.ruleOverlaps()).toMatchObject({ merges: [], clashes: [{ rules: [{ id: 'a' }, { id: 'b' }] }] });
  });

  it('a failed call or a bad answer finds nothing and is tried again', async () => {
    const fail: Runner = async () => ({ ok: false, error: 'quota', message: 'limit' });
    expect(await compareRules(db, 'claude', fail, () => store.list())).toEqual({ found: 0, error: 'quota: limit' });
    reply = () => ({ merge: 'no' });
    expect((await compare()).error).toContain('bad-output');
    expect(core.ruleOverlaps().uncompared).toBe(3);
  });

  it('rests after failing twice over the same rules, unless the developer asks, or the prompt was edited', async () => {
    reply = () => ({ merge: 'no' });
    const now = new Date('2026-12-27T12:00:00Z');
    const learn = () => compareRules(db, 'claude', run, () => store.list(), { now });
    for (let i = 0; i < 4; i++) await learn();
    expect(sent).toHaveLength(2);
    expect(await compareRules(db, 'claude', run, () => store.list(), { now, asked: true })).toMatchObject({ error: expect.stringContaining('bad-output') });
    expect(sent).toHaveLength(3);
    await learn();
    expect(sent).toHaveLength(3);
    core.lookAgain('comparing');
    await learn();
    expect(sent).toHaveLength(4);
  });

  it('cut short, it goes on from the rules it had not reached', async () => {
    for (let i = 0; i < 70; i++) store.upsert(rule(`m${i}`, `Habit ${i} about the linter and topic${i % 7}`));
    let n = 0;
    const limited: Runner = async (req) => (++n === 3 ? { ok: false, error: 'quota', message: 'limit' } : run(req));
    await compareRules(db, 'claude', limited, () => store.list());
    expect(core.ruleOverlaps().uncompared).toBe(73 - 40);
    await compareRules(db, 'claude', limited, () => store.list());
    expect(core.ruleOverlaps().uncompared).toBe(0);
    expect(n).toBe(5); // four prompts, one of them asked twice
  });

  it('a rule reworded while the model answers takes what was found about it along, and is compared next time', async () => {
    const slow: Runner = async (req) => {
      const text = JSON.stringify(find({ conflicts: [['Audit the change', 'Never push unless told']] })(req.prompt));
      core.editRule('a', { text: 'Reworded meanwhile' });
      return { ok: true, text, usage: {} };
    };
    await compareRules(db, 'claude', slow, () => store.list());
    expect(core.ruleOverlaps()).toEqual({ merges: [], clashes: [], uncompared: 1 });
  });

  it('turned off in Settings → Prompts, it asks nothing and offers no comparison', async () => {
    core.putConfig({ prompts: { 'comparing.merge': '', 'comparing.conflicts': '' } });
    expect(await compareRules(db, 'claude', run, () => store.list(), { say: sayWith(core.config.prompts) })).toEqual({ found: 0 });
    expect(sent).toEqual([]);
    expect(core.ruleOverlaps().uncompared).toBe(0);
  });

  it("a merged rule never reaches further than the project its rules are for", () => {
    const p = rule('p', 'x', { scope: 'project:/w/shop' });
    expect(mergedScope([p, rule('q', 'y')])).toBeNull();
    expect(mergedScope([p, { ...p, id: 'q' }])).toBe('project:/w/shop');
    expect(mergedScope([rule('p', 'x', { scope: 'has:ios' }), rule('q', 'y', { scope: 'has:web' })])).toBeNull();
    expect(mergedScope([rule('p', 'x', { paths: ['src/**'] }), rule('q', 'y')])).toBeNull();
  });
});

describe('the answers', () => {
  const found = async () => {
    reply = find({ merge: [[['Audit the change', 'Audit after every change'], 'After every change, audit it', 'procedure']], conflicts: [['Audit the change', 'Never push unless told']] });
    await compare();
    return core.ruleOverlaps();
  };

  it('merging keeps every quote, blocks nothing, and carries a contradiction over to the merged rule', async () => {
    db.prepare(`INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, promotion_of, similar_to, created_at, updated_at) VALUES
      ('promo', 'review', 'rule', 'global', 'Audit after every change', '[]', 0.9, 'pending', 'b', NULL, 'x', 'x'), ('sim', 'review', 'rule', 'global', 'Audit it all', '["e7"]', 0.9, 'pending', NULL, 'a', 'x', 'x')`).run();
    const { merges } = await found();
    const merged = core.mergeRules(merges[0]!.id, 'After every change, audit it, then fix it');
    expect(merged).toMatchObject({ id: 'b', domain: 'review', type: 'procedure', scope: 'global', text: 'After every change, audit it, then fix it' });
    expect([...merged.evidenceIds].sort()).toEqual(['e1', 'e2', 'e3']);
    expect(store.list().map((r) => r.id).sort()).toEqual(['b', 'c']);
    // Not remembered as rejected, so the habit can still be learned; the suggestions follow the merged rule.
    expect(db.prepare("SELECT id FROM candidates WHERE status = 'rejected'").all()).toEqual([]);
    expect(db.prepare('SELECT id, similar_to FROM candidates').all()).toEqual([{ id: 'sim', similar_to: 'b' }]);
    expect(core.ruleOverlaps()).toMatchObject({ merges: [], clashes: [{ rules: [{ id: 'b' }, { id: 'c' }] }] });
    expect((await core.status()).counts.overlaps).toBe(1);
    expect(() => core.mergeRules(merges[0]!.id, 'x')).toThrow('changed since');
  });

  it('a contradiction carried over to a merged rule stays only if the next comparison finds it again', async () => {
    const text = 'After every change, audit it';
    core.mergeRules((await found()).merges[0]!.id, text);
    const again = { conflicts: [[text, 'Never push unless told']] as [string, string][] };
    reply = find(again);
    await compare();
    expect(core.ruleOverlaps().clashes).toHaveLength(1);
    // Found before and neither rule changed since: an answer that misses it does not drop it.
    store.upsert(rule('d', 'Something new'));
    reply = find({});
    await compare();
    expect(core.ruleOverlaps().clashes).toHaveLength(1);
  });

  it('a merge worded so that nothing clashes any more settles the contradiction at the next comparison', async () => {
    core.mergeRules((await found()).merges[0]!.id, 'Audit, never push');
    expect(core.ruleOverlaps().clashes).toHaveLength(1);
    reply = find({});
    await compare();
    expect(core.ruleOverlaps().clashes).toEqual([]);
  });

  it('kept apart, they are not offered again; a contradiction is, once a rule in it is reworded', async () => {
    const o = await found();
    core.keepRulesApart(o.merges[0]!.id);
    core.keepRulesApart(o.clashes[0]!.id);
    core.lookAgain('comparing');
    expect(await found()).toMatchObject({ merges: [], clashes: [] });
    core.editRule('c', { text: 'Never ever push unless told' });
    reply = find({ conflicts: [['Audit the change', 'Never ever push unless told']] });
    await compare();
    expect(core.ruleOverlaps().clashes).toHaveLength(1);
  });

  it('over HTTP: compare now (recorded in Activity), merge, keep', async () => {
    const srv = await startServer(core, { port: 0 });
    const api = async (path: string, body?: object) => {
      const r = await fetch(`http://127.0.0.1:${srv.port}${path}`, { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { 'content-type': 'application/json', 'x-jlm-token': srv.token } });
      return { status: r.status, body: await r.json() };
    };
    try {
      expect((await api('/api/overlaps')).body).toMatchObject({ uncompared: 3 });
      reply = find({ merge: [[['Audit the change', 'Audit after every change'], 'Audit it']], conflicts: [['Audit the change', 'Never push unless told']] });
      expect((await api('/api/overlaps/compare', {})).body).toEqual({ ok: true });
      expect(listRuns(db, 5, 'compare-rules')).toMatchObject([{ status: 'done' }]);
      const { merges, clashes } = (await api('/api/overlaps')).body;
      expect((await api(`/api/overlaps/${merges[0].id}/merge`, { text: ' ' })).status).toBe(400);
      expect((await api(`/api/overlaps/${clashes[0].id}/merge`, { text: 'x' })).status).toBe(400);
      expect((await api(`/api/overlaps/${clashes[0].id}/keep`, {})).status).toBe(200);
      expect((await api(`/api/overlaps/${merges[0].id}/merge`, { text: 'Audit it' })).body).toMatchObject({ text: 'Audit it' });
      expect((await api('/api/overlaps/nope/keep', {})).status).toBe(404);
    } finally {
      await srv.close();
    }
  });
});

describe('firmer wording against the other rules', () => {
  const flagged = [{ ruleId: 'a', evidenceIds: [] }] as never;
  const ask = (conflicts: string[]) => {
    reply = (p) => (p.includes('New wordings:') ? { conflicts } : { rules: [{ id: 'a', text: 'Audit, then push' }] });
    return suggestStronger(db, 'claude', run, store.list(), flagged, () => []);
  };

  it('is written with them in view, and one that contradicts them is not offered or asked for again', async () => {
    expect(await ask(['a'])).toEqual({ suggested: 0 });
    expect(sent[0]!.split('Their other rules:\n')[1]).toBe('- [rule, has:ios] Audit after every change\n- [redline, global] Never push unless told');
    expect(sent[1]).toContain('id a: Audit, then push');
    expect(await ask([])).toEqual({ suggested: 0 });
    expect(sent).toHaveLength(2);
  });

  it('is offered when it holds together with them; unchecked, it is asked for again', async () => {
    const failing: Runner = async (req) => (req.prompt.includes('New wordings:') ? { ok: false, error: 'quota', message: 'limit' } : run(req));
    reply = () => ({ rules: [{ id: 'a', text: 'Audit, then push' }] });
    expect(await suggestStronger(db, 'claude', failing, store.list(), flagged, () => [])).toEqual({ suggested: 0, error: 'quota: limit' });
    expect(await ask([])).toEqual({ suggested: 1 });
  });
});
