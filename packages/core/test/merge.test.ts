import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { similar, mergeCandidates, conflictPairs, negated } from '../src/distill/merge.js';
import { listCandidates } from '../src/distill/extract.js';
import type { Rule } from '../src/types.js';

let db: Db;
let n = 0;

function ev(id: string, project = '/p/a', ts = '2026-11-20T00:00:00Z') {
  db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, ?, ?, ?, 'x')`).run(id, 'said ' + id, project, ts, 'r');
}
function cand(text: string, evidenceIds: string[], o: Partial<{ domain: string; scope: string; status: string; created: string }> = {}) {
  const id = `c${++n}`;
  const created = o.created ?? `2026-11-20T00:00:${String(n).padStart(2, '0')}Z`;
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, 'rule', ?, ?, ?, 0.3, ?, ?, ?)`,
  ).run(id, o.domain ?? 'release', o.scope ?? 'global', text, JSON.stringify(evidenceIds), o.status ?? 'pending', created, created);
  return id;
}

beforeEach(() => {
  db = openDb(':memory:');
  n = 0;
  for (const id of ['e1', 'e2', 'e3', 'e4']) ev(id);
});

describe('similar', () => {
  it('scores paraphrases in the same language high', () => {
    expect(similar('release notes should be concise and not expose internals', 'keep release notes concise and do not expose internals')).toBeGreaterThanOrEqual(0.6);
    expect(similar('release note 要简洁，不暴露细节', 'release note 要简洁，不要暴露细节')).toBeGreaterThanOrEqual(0.6);
  });
  it('scores unrelated rules low', () => {
    expect(similar('release notes should be concise', 'test on a real android phone')).toBeLessThan(0.3);
  });
});

describe('mergeCandidates', () => {
  it('merges similar pending candidates in the same domain, keeping the newest text and all evidence', () => {
    cand('release notes should be concise and not expose internals', ['e1']);
    cand('keep release notes concise and do not expose internals', ['e2']);
    cand('keep release notes concise and do not expose internals', ['e3'], { domain: 'voice' });
    const r = mergeCandidates(db);
    expect(r.merged).toBe(1);
    const release = listCandidates(db, 'pending').filter((c) => c.domain === 'release');
    expect(release).toHaveLength(1);
    expect(release[0].text).toBe('keep release notes concise and do not expose internals');
    expect(release[0].evidenceIds.sort()).toEqual(['e1', 'e2']);
    expect(listCandidates(db, 'pending').filter((c) => c.domain === 'voice')).toHaveLength(1);
  });

  it('keeps a re-extracted rule rejected', () => {
    cand('always bump the build number', ['e1'], { status: 'rejected' });
    const again = cand('always bump the build number', ['e2']);
    mergeCandidates(db);
    expect(listCandidates(db).find((c) => c.id === again)!.status).toBe('rejected');
  });

  it('keeps a rejected global rule rejected when it comes back scoped to a platform, but not its opposite', () => {
    cand('always bump the build number', ['e1'], { status: 'rejected' });
    const scoped = cand('always bump the build number', ['e2'], { scope: 'has:web' });
    const opposite = cand('never bump the build number', ['e3'], { scope: 'has:web' });
    mergeCandidates(db);
    expect(listCandidates(db).find((c) => c.id === scoped)!.status).toBe('rejected');
    expect(listCandidates(db).find((c) => c.id === opposite)!.status).toBe('pending');
  });

  it('adds evidence to a matching accepted rule instead of proposing it again', () => {
    const rules: Rule[] = [{ id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'keep release notes concise and do not expose internals', evidenceIds: ['e1'], confidence: 0.4, updatedAt: 'x' }];
    const added: [string, string[]][] = [];
    cand('release notes should be concise and not expose internals', ['e2']);
    mergeCandidates(db, { rules, onRuleEvidence: (id, ids) => added.push([id, ids]) });
    expect(added).toEqual([['r1', ['e2']]]);
    expect(listCandidates(db, 'pending')).toHaveLength(0);
  });

  it('flags opposite-polarity candidates as conflicts on both sides, newer first', () => {
    const older = cand('run the tests on a real device', ['e1']);
    const newer = cand('never run the tests on a real device', ['e2']);
    const r = mergeCandidates(db);
    expect(r.conflicts).toBe(1);
    const all = listCandidates(db, 'pending');
    expect(all).toHaveLength(2);
    expect(all.find((c) => c.id === older)!.conflictsWith).toBe(newer);
    expect(all.find((c) => c.id === newer)!.conflictsWith).toBe(older);
    expect(conflictPairs(db).map(([a, b]) => [a.id, b.id])).toEqual([[newer, older]]);
  });

  it('reads a rule as negative only by how it starts, so "…and no internal details" is not the opposite of "leave out…"', () => {
    expect(negated('Never run the tests on a real device')).toBe(true);
    expect(negated("Don't stop to ask questions")).toBe(true);
    expect(negated('Do not push')).toBe(true);
    expect(negated('不要删照片')).toBe(true);
    expect(negated('Keep release notes concise, with no internal details')).toBe(false);
    expect(negated('Commit when asked but never push')).toBe(false);
    expect(negated("When running end-to-end tests on the user's phone, never delete any photos.")).toBe(true);
    expect(negated('When rebuilding a test package, do not bump the version unless asked.')).toBe(true);
    expect(negated('测试的时候，不要删照片')).toBe(true);
    expect(negated('For pre-launch testing, build the release first')).toBe(false);
    const a = cand('update the release notes, keep them concise, no internal details', ['e1']);
    const b = cand('update the release notes, keep them concise, leave out internal details', ['e2']);
    expect(mergeCandidates(db).conflicts).toBe(0);
    expect(listCandidates(db, 'pending').every((c) => !c.conflictsWith)).toBe(true);
    void a;
    void b;
  });

  it('unflags an earlier conflict between two rules that point the same way', () => {
    const a = cand('keep release notes short and thank users', ['e1']);
    const b = cand('keep the release notes short and thank the users', ['e2']);
    db.prepare('UPDATE candidates SET conflicts_with = ? WHERE id = ?').run(b, a);
    db.prepare('UPDATE candidates SET conflicts_with = ? WHERE id = ?').run(a, b);
    mergeCandidates(db);
    expect(conflictPairs(db)).toEqual([]);
  });

  it('widens a pending suggestion to all projects once when its evidence spans 3 projects, with no second card', () => {
    ev('pa', '/p/a');
    ev('pb', '/p/b');
    ev('pc', '/p/c');
    const src = cand('clean up test data after testing', ['pa', 'pb', 'pc'], { scope: 'project:/p/a' });
    expect(mergeCandidates(db).promotions).toBe(1);
    expect(listCandidates(db, 'pending').map((c) => [c.id, c.scope])).toEqual([[src, 'global']]);
    // Narrowed again by the developer: it stays narrowed.
    db.prepare('UPDATE candidates SET scope = ? WHERE id = ?').run('project:/p/a', src);
    expect(mergeCandidates(db).promotions).toBe(0);
    expect(listCandidates(db, 'pending')[0].scope).toBe('project:/p/a');
  });

  it('proposes promotion of an accepted project rule exactly once when its evidence spans 3 projects', () => {
    ev('pa', '/p/a');
    ev('pb', '/p/b');
    ev('pc', '/p/c');
    const rule = { id: 'r1', domain: 'release', type: 'rule', scope: 'project:/p/a', text: 'clean up test data after testing', evidenceIds: ['pa', 'pb', 'pc'], confidence: 0.8, updatedAt: 'x' } as Rule;
    expect(mergeCandidates(db, { rules: [rule] }).promotions).toBe(1);
    expect(mergeCandidates(db, { rules: [rule] }).promotions).toBe(0);
    const promo = listCandidates(db, 'pending').filter((c) => c.promotionOf === 'r1');
    expect(promo).toHaveLength(1);
    expect(promo[0].scope).toBe('global');
  });

  it('clears promotions that went stale', () => {
    const promo = (of: string) => {
      const id = cand('same text', ['e1']);
      db.prepare('UPDATE candidates SET promotion_of = ? WHERE id = ?').run(of, id);
      return id;
    };
    // Source pending and now global: folded into the source.
    const src = cand('verify on the simulator', ['e2'], { domain: 'testing-mobile' });
    promo(src);
    // Source merged away.
    promo('gone');
    // Source is an accepted rule that is already global: its evidence goes to the rule.
    promo('r-global');
    // Source is a project rule: kept.
    const kept = promo('r-proj');
    const added: string[][] = [];
    const rules = [
      { id: 'r-global', domain: 'release', type: 'rule', scope: 'global', text: 'a', evidenceIds: ['e3'], confidence: 0.8, updatedAt: 'x' },
      { id: 'r-proj', domain: 'release', type: 'rule', scope: 'project:/p/a', text: 'b', evidenceIds: ['e1'], confidence: 0.8, updatedAt: 'x' },
    ] as Rule[];
    mergeCandidates(db, { rules, onRuleEvidence: (_id, ids) => added.push(ids) });
    const left = listCandidates(db, 'pending');
    expect(left.map((c) => c.id).sort()).toEqual([src, kept].sort());
    expect(left.find((c) => c.id === src)!.evidenceIds.sort()).toEqual(['e1', 'e2']);
    expect(added).toContainEqual(['e1']);
  });

  it('recomputes confidence after merging', () => {
    cand('keep release notes concise', ['e1']);
    cand('keep the release notes concise', ['e2']);
    mergeCandidates(db, { now: new Date('2026-11-22T00:00:00Z') });
    expect(listCandidates(db, 'pending')[0].confidence).toBeGreaterThan(0.3);
  });
});

describe('a combined rule that restates an accepted one', () => {
  it('goes with everything folded under it: nothing comes back to the Inbox one by one', () => {
    const rule: Rule = { id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Keep release notes concise and short', evidenceIds: [], confidence: 0.8, updatedAt: 'x' };
    const whole = cand('Keep release notes concise and short.', ['e1', 'e2']);
    const parts = [cand('Notes for a release are brief', ['e1']), cand('No long changelogs', ['e2'])];
    db.prepare('UPDATE candidates SET combines = ? WHERE id = ?').run(JSON.stringify(parts), whole);
    for (const p of parts) db.prepare('UPDATE candidates SET related_to = ? WHERE id = ?').run(whole, p);
    const got: string[] = [];
    expect(mergeCandidates(db, { rules: [rule], onRuleEvidence: (_, ids) => got.push(...ids) }).merged).toBe(1);
    mergeCandidates(db, { rules: [rule] });
    expect(got).toEqual(['e1', 'e2']);
    expect(listCandidates(db, 'pending')).toEqual([]);
    expect(listCandidates(db, 'rejected').map((c) => c.id)).toEqual(parts);
  });
});
