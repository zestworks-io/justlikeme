import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { listCandidates } from '../src/distill/extract.js';
import { mergeCandidates } from '../src/distill/merge.js';
import { review } from '../src/distill/review.js';
import { refold } from '../src/distill/families.js';

let db: Db;
function cand(id: string, o: { status?: string; relatedTo?: string; combines?: string[]; text?: string } = {}) {
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, related_to, combines, created_at, updated_at)
     VALUES (?, 'testing-mobile', 'rule', 'global', ?, '[]', 0.5, ?, ?, ?, 'x', 'x')`,
  ).run(id, o.text ?? `text of ${id} ${Math.random()}`, o.status ?? 'pending', o.relatedTo ?? null, o.combines ? JSON.stringify(o.combines) : null);
}
const statusOf = (id: string) => (db.prepare('SELECT status, related_to FROM candidates WHERE id = ?').get(id) as { status: string; related_to: string | null } | undefined);

beforeEach(() => {
  db = openDb(':memory:');
});

describe('combined rule families', () => {
  it('accepting a combined rule settles members at every depth', () => {
    cand('top', { combines: ['mid', 'a'] });
    cand('mid', { relatedTo: 'top', combines: ['leaf'] });
    cand('a', { relatedTo: 'top' });
    cand('leaf', { relatedTo: 'mid' });
    cand('other');
    review(db, 'top', { kind: 'accept' }, () => {});
    expect(['mid', 'a', 'leaf'].map((id) => statusOf(id)!.status)).toEqual(['rejected', 'rejected', 'rejected']);
    expect(statusOf('other')!.status).toBe('pending');
  });

  it('repairs members left under a rule that is no longer pending', () => {
    // Accepted rule ← rejected combined rule ← pending members: settled by the accepted rule.
    cand('rule', { status: 'accepted' });
    cand('old', { status: 'rejected', relatedTo: 'rule', combines: ['m1', 'm2'] });
    cand('m1', { relatedTo: 'old' });
    cand('m2', { relatedTo: 'old' });
    // Parent rejected by the developer, or deleted: members come back.
    cand('nope', { status: 'rejected', combines: ['m3'] });
    cand('m3', { relatedTo: 'nope' });
    cand('m4', { relatedTo: 'gone' });
    mergeCandidates(db);
    expect(statusOf('m1')!.status).toBe('rejected');
    expect(statusOf('m2')!.status).toBe('rejected');
    expect(statusOf('m3')).toEqual({ status: 'pending', related_to: null });
    expect(statusOf('m4')).toEqual({ status: 'pending', related_to: null });
  });

  it('repairs a whole chain in one pass and flattens nesting under a pending rule', () => {
    cand('rule', { status: 'accepted' });
    cand('top', { status: 'rejected', relatedTo: 'rule', combines: ['mid'] });
    cand('mid', { relatedTo: 'top', combines: ['leaf'] });
    cand('leaf', { relatedTo: 'mid' });
    cand('p', { combines: ['q'] });
    cand('q', { relatedTo: 'p', combines: ['r'] });
    cand('r', { relatedTo: 'q' });
    mergeCandidates(db);
    expect(statusOf('mid')!.status).toBe('rejected');
    expect(statusOf('leaf')!.status).toBe('rejected');
    expect(statusOf('q')).toBeUndefined();
    expect(statusOf('r')).toEqual({ status: 'pending', related_to: 'p' });
  });

  it('refold moves members to another rule and records them in its combines', () => {
    cand('old', { combines: ['m1'] });
    cand('m1', { relatedTo: 'old' });
    cand('new', { combines: ['old', 'x'] });
    refold(db, 'old', 'new', 'now');
    expect(statusOf('m1')!.related_to).toBe('new');
    const c = listCandidates(db, 'pending').find((x) => x.id === 'new')!;
    expect(c.combines!.sort()).toEqual(['m1', 'x']);
  });
});
