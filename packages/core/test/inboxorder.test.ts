import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { inboxGroups, reviewOrder, type Orderable } from '../src/inboxorder.js';

const s = (id: string, o: Partial<Orderable> = {}): Orderable => ({ id, type: 'rule', confidence: 0.8, evidenceCount: 4, createdAt: '2026-12-01T00:00:00Z', ...o });
const ids = (l: readonly Orderable[]) => l.map((c) => c.id);

describe('inbox order', () => {
  it('imports nothing: the UI bundles it', () => {
    expect(readFileSync(join(__dirname, '..', 'src', 'inboxorder.ts'), 'utf8')).not.toMatch(/^import |\brequire\(|\bimport\(/m);
  });

  it('a batch of ten has at most three red lines while others are left, and no short batch when they run out', () => {
    const reds = Array.from({ length: 5 }, (_, i) => s(`red${i}`, { type: 'redline', confidence: 0.9 - i / 100 }));
    const rules = Array.from({ length: 8 }, (_, i) => s(`rule${i}`, { confidence: 0.5 - i / 100 }));
    expect(ids(reviewOrder([...rules, ...reds]))).toEqual(['red0', 'red1', 'red2', 'rule0', 'rule1', 'rule2', 'rule3', 'rule4', 'rule5', 'rule6', 'red3', 'red4', 'rule7']);
    expect(ids(reviewOrder(reds))).toEqual(['red0', 'red1', 'red2', 'red3', 'red4']);
  });

  it('ties go to the most quotes (counted or listed), then the newest', () => {
    const list = [s('few', { evidenceCount: 2 }), s('old', { evidenceCount: 5 }), s('new', { evidenceCount: 5, createdAt: '2026-12-02T00:00:00Z' }), s('ids', { evidenceCount: undefined, evidenceIds: ['a', 'b', 'c'] })];
    expect(ids(reviewOrder(list))).toEqual(['new', 'old', 'ids', 'few']);
  });

  it('groups what is asked, imported rules apart; members and covered ones are no decisions', () => {
    const g = inboxGroups({
      pending: [
        s('learned', { confidence: 1 }), s('imported', { confidence: 0.4, imported: 'release.md' }), s('clash', { conflictsRule: { id: 'r' } }), s('covered', { similar: { id: 'r' } }),
        s('combined', { combines: ['m1'] }), s('m1', { relatedTo: 'combined' }), s('m2', { relatedTo: 'waiting-combined' }), s('own', { relatedTo: 'waiting-lead' }), s('n'), s('o'),
      ],
      waiting: [s('waiting-combined', { combines: ['m2'] }), s('waiting-lead')],
      conflicts: [['n', 'o'], ['gone', 'o']],
    });
    expect(g.pairs.map(ids)).toEqual([['n', 'o']]);
    expect(ids(g.clashes)).toEqual(['clash']);
    expect(ids(g.imported)).toEqual(['imported']);
    expect(ids(g.learned)).toEqual(['learned', 'combined', 'own']);
    expect(ids(g.covered)).toEqual(['covered']);
    expect([...g.members].map(([k, v]) => [k, ids(v)])).toEqual([['combined', ['m1']], ['waiting-combined', ['m2']]]);
  });
});
