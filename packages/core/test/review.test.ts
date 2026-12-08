import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { review } from '../src/distill/review.js';
import { listCandidates } from '../src/distill/extract.js';
import { batches, learnCounts } from '../src/distill/batch.js';
import type { Rule } from '../src/types.js';

let db: Db;
let saved: Rule[];
const upsert = (r: Rule) => saved.push(r);

beforeEach(() => {
  db = openDb(':memory:');
  saved = [];
  db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e1', 'prompt', 'x', '/p/a', '2026-11-20', 'r', 'x')`).run();
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at)
     VALUES ('c1', 'release', 'rule', 'global', 'keep release notes concise', '["e1"]', 0.4, 'pending', 'x', 'x')`,
  ).run();
});

describe('review', () => {
  it('accept writes a rule and marks the candidate accepted', () => {
    const r = review(db, 'c1', { kind: 'accept' }, upsert)!;
    expect(r).toMatchObject({ domain: 'release', type: 'rule', scope: 'global', text: 'keep release notes concise', evidenceIds: ['e1'], confidence: 0.6 });
    expect(saved).toEqual([r]);
    expect(listCandidates(db)[0].status).toBe('accepted');
  });

  it('edit accepts the edited text and records the edit as evidence', () => {
    const r = review(db, 'c1', { kind: 'edit', text: 'release notes: concise, no internals, thank users' }, upsert)!;
    expect(r.text).toBe('release notes: concise, no internals, thank users');
    expect(r.evidenceIds).toHaveLength(2);
    const edit = db.prepare(`SELECT kind, text FROM evidence WHERE id = ?`).get(r.evidenceIds[1]) as { kind: string; text: string };
    expect(edit.kind).toBe('edit');
    expect(edit.text).toContain('thank users');
    // The edit only backs the rule as a quote: learning never reads it, even after its mark is cleared (rebuild).
    db.prepare("UPDATE evidence SET distilled_at = NULL").run();
    expect(batches(db, { since: '2000-01-01' }).flatMap((b) => b.evidence.map((e) => e.kind))).not.toContain('edit');
    expect(learnCounts(db, '2000-01-01').total).toBe(0);
  });

  it('scope changes the scope and keeps it pending', () => {
    expect(review(db, 'c1', { kind: 'scope', scope: 'has:ios' }, upsert)).toBeNull();
    expect(listCandidates(db)[0]).toMatchObject({ scope: 'has:ios', status: 'pending' });
    expect(saved).toHaveLength(0);
  });

  it('reject marks it rejected and writes nothing', () => {
    expect(review(db, 'c1', { kind: 'reject' }, upsert)).toBeNull();
    expect(listCandidates(db)[0].status).toBe('rejected');
    expect(saved).toHaveLength(0);
  });

  it('accepting a promotion of an existing rule keeps the rule id', () => {
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, promotion_of, created_at, updated_at)
       VALUES ('c2', 'release', 'rule', 'global', 'keep release notes concise', '["e1"]', 0.6, 'pending', 'rule-7', 'x', 'x')`,
    ).run();
    expect(review(db, 'c2', { kind: 'accept' }, upsert)!.id).toBe('rule-7');
  });

  it('returns null for an unknown or already-reviewed candidate', () => {
    expect(review(db, 'nope', { kind: 'accept' }, upsert)).toBeNull();
    review(db, 'c1', { kind: 'reject' }, upsert);
    expect(review(db, 'c1', { kind: 'accept' }, upsert)).toBeNull();
  });
});

describe('review fixes: accepted rules are applied', () => {
  it('accepting lifts confidence to at least 0.6 so the rule clears the apply threshold', () => {
    db.prepare("UPDATE candidates SET confidence = 0.39 WHERE id = 'c1'").run();
    expect(review(db, 'c1', { kind: 'accept' }, upsert)!.confidence).toBe(0.6);
  });
});

describe('review fixes: promotion of a pending candidate', () => {
  beforeEach(() => {
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e2', 'prompt', 'y', '/p/b', '2026-11-21', 'r', 'x')`).run();
    db.prepare("UPDATE candidates SET scope = 'project:/p/a', evidence_ids = '[\"e1\",\"e2\"]' WHERE id = 'c1'").run();
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, promotion_of, created_at, updated_at)
       VALUES ('c2', 'release', 'rule', 'global', 'keep release notes concise', '["e1"]', 0.6, 'pending', 'c1', 'x', 'x')`,
    ).run();
  });

  it('accepting the promotion folds the pending source into it, so the source cannot later demote the rule', () => {
    const r = review(db, 'c2', { kind: 'accept' }, upsert)!;
    expect(r).toMatchObject({ id: 'c1', scope: 'global' });
    expect(r.evidenceIds.sort()).toEqual(['e1', 'e2']);
    expect(listCandidates(db, 'pending')).toEqual([]);
    expect(review(db, 'c1', { kind: 'accept' }, upsert)).toBeNull();
    expect(saved.map((s) => s.scope)).toEqual(['global']);
  });

  it('accepting the source first and then the promotion makes the rule global (promotion of an existing rule)', () => {
    review(db, 'c1', { kind: 'accept' }, upsert);
    const r = review(db, 'c2', { kind: 'accept' }, upsert)!;
    expect(r).toMatchObject({ id: 'c1', scope: 'global' });
  });
});
