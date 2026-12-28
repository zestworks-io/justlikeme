import { describe, it, expect, beforeEach } from 'vitest';
import { getSetting, openDb, type Db } from '../src/db.js';
import { combineAgain, dedupe, DEDUPE_SCHEMA } from '../src/distill/dedupe.js';
import { listCandidates } from '../src/distill/extract.js';
import { getEvidence } from '../src/evidence.js';
import { score } from '../src/distill/score.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import type { Rule } from '../src/types.js';

let db: Db;
let n = 0;
let calls: RunRequest[];
const NOW = new Date('2026-11-22T12:00:00Z');

function ev(id: string, project = '/p/a') {
  db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, ?, '2026-11-20T00:00:00Z', 'r', 'x')`).run(id, 'said ' + id, project);
}
function cand(text: string, evidenceIds: string[], o: Partial<{ domain: string; type: string; status: string; confidence: number }> = {}) {
  const id = `c${++n}`;
  const created = `2026-11-20T00:00:${String(n).padStart(2, '0')}Z`;
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, ?, 'global', ?, ?, ?, ?, ?, ?)`,
  ).run(id, o.domain ?? 'testing-mobile', o.type ?? 'environment', text, JSON.stringify(evidenceIds), o.confidence ?? 0.3, o.status ?? 'pending', created, created);
  return id;
}

/** Items in the prompt, by text: the fake model clusters by text, as a real one would by meaning. */
function itemsOf(prompt: string): Map<string, string> {
  const m = new Map<string, string>();
  for (const line of prompt.split('\n')) {
    if (!line.startsWith('{')) continue;
    const o = JSON.parse(line) as { id: string; text: string };
    m.set(o.text, o.id);
  }
  return m;
}

/** A runner that clusters the given texts (by their labels in the prompt). Extra raw ids pass through. */
function clusterRunner(clusters: string[][]) {
  return async (req: RunRequest): Promise<RunResult> => {
    calls.push(req);
    const items = itemsOf(req.prompt);
    const out = clusters
      .map((texts) => texts.map((t) => items.get(t) ?? t))
      .filter((ids) => ids.some((id) => [...items.values()].includes(id)));
    return { ok: true, text: JSON.stringify({ clusters: out.map((ids) => ({ ids })) }), usage: {} };
  };
}

const PHONE_A = 'An Android phone is connected over USB for testing';
const PHONE_B = 'Test on the physical Android device that is plugged in';

beforeEach(() => {
  db = openDb(':memory:');
  n = 0;
  calls = [];
  for (const id of ['e1', 'e2', 'e3', 'e4', 'e5']) ev(id);
});

describe('dedupe', () => {
  it('merges paraphrases the model clusters: best-supported text, all evidence, recomputed confidence', async () => {
    const a = cand(PHONE_A, ['e1', 'e2']);
    cand(PHONE_B, ['e3']);
    cand('Use a fresh test account on the phone', ['e4']);
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B]]), { now: NOW });
    expect(r).toMatchObject({ merged: 1, attached: 0, suppressed: 0, errors: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ agent: 'claude', jsonSchema: DEDUPE_SCHEMA });
    const pending = listCandidates(db, 'pending');
    expect(pending).toHaveLength(2);
    const kept = pending.find((c) => c.id === a)!;
    expect(kept.text).toBe(PHONE_A);
    expect(kept.evidenceIds.sort()).toEqual(['e1', 'e2', 'e3']);
    expect(kept.confidence).toBe(score(getEvidence(db, ['e1', 'e2', 'e3']), NOW));
  });

  it('only merges the same type and polarity', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2'], { type: 'rule' });
    cand('Never test on the Android emulator', ['e3'], { type: 'rule' });
    cand('Prefer the Android emulator for tests', ['e4'], { type: 'rule' });
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B], ['Never test on the Android emulator', 'Prefer the Android emulator for tests']]), { now: NOW });
    expect(r.merged).toBe(0);
    expect(listCandidates(db, 'pending')).toHaveLength(4);
  });

  it('merges a rule with a procedure that says the same thing, keeping the better-supported one', async () => {
    const SPLIT_P = 'When releasing, commit the feature first, then make a separate commit that only bumps the version.';
    const SPLIT_R = 'Commit the feature and the version bump as two separate commits.';
    const keep = cand(SPLIT_P, ['e1', 'e2'], { domain: 'release', type: 'procedure' });
    cand(SPLIT_R, ['e3'], { domain: 'release', type: 'rule' });
    const r = await dedupe(db, 'claude', clusterRunner([[SPLIT_P, SPLIT_R]]), { now: NOW });
    expect(r.merged).toBe(1);
    expect(listCandidates(db, 'pending').map((c) => [c.id, c.type])).toEqual([[keep, 'procedure']]);
  });

  it('attaches a paraphrase of an accepted rule to that rule as evidence', async () => {
    const rules: Rule[] = [{ id: 'r1', domain: 'testing-mobile', type: 'environment', scope: 'global', text: PHONE_A, evidenceIds: ['e1'], confidence: 0.6, updatedAt: 'x' }];
    cand(PHONE_B, ['e2', 'e3']);
    cand('Use a fresh test account on the phone', ['e4']);
    const got: [string, string[]][] = [];
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B]]), { rules: () => rules, onRuleEvidence: (id, ids) => got.push([id, ids]), now: NOW });
    expect(r.attached).toBe(1);
    expect(got).toEqual([['r1', ['e2', 'e3']]]);
    expect(listCandidates(db, 'pending').map((c) => c.text)).toEqual(['Use a fresh test account on the phone']);
  });

  it('keeps a paraphrase of a rejected rule suppressed', async () => {
    cand(PHONE_A, ['e1'], { status: 'rejected' });
    const again = cand(PHONE_B, ['e2']);
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B]]), { now: NOW });
    expect(r.suppressed).toBe(1);
    expect(listCandidates(db).find((c) => c.id === again)!.status).toBe('rejected');
    expect(listCandidates(db, 'pending')).toHaveLength(0);
  });

  it('ignores clusters with ids that are not in the batch', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    cand('Release notes thank users', ['e3'], { domain: 'release' });
    cand('Bump the build number', ['e4'], { domain: 'release' });
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, 'made-up-id'], [PHONE_B, 'c3'], [PHONE_A]]), { now: NOW });
    expect(r.merged).toBe(0);
    expect(listCandidates(db, 'pending')).toHaveLength(4);
  });

  it('an item claimed by two clusters only merges in the first', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    cand('Android testing uses the connected phone', ['e3']);
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B], [PHONE_B, 'Android testing uses the connected phone']]), { now: NOW });
    expect(r.merged).toBe(1);
    expect(listCandidates(db, 'pending')).toHaveLength(2);
  });

  it('keeps every candidate when the runner fails, throws or returns junk', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    const before = listCandidates(db);
    const failing = [
      async (): Promise<RunResult> => ({ ok: false, error: 'failed', message: 'boom' }),
      async (): Promise<RunResult> => {
        throw new Error('spawn failed');
      },
      async (): Promise<RunResult> => ({ ok: true, text: 'not json', usage: {} }),
      async (): Promise<RunResult> => ({ ok: true, text: '{"clusters":"nope"}', usage: {} }),
    ];
    for (const run of failing) {
      combineAgain(db); // a pass that failed twice rests
      const r = await dedupe(db, 'claude', run, { now: NOW });
      expect(r.errors).toHaveLength(1);
      expect(listCandidates(db)).toEqual(before);
    }
  });

  it('skips domains with fewer than two items and domains unchanged since the last pass', async () => {
    cand(PHONE_A, ['e1']);
    cand('Release notes thank users', ['e2'], { domain: 'release' });
    cand('Bump the build number', ['e3'], { domain: 'release' });
    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    // The release pass, then the pass across areas (two areas are pending).
    expect(calls).toHaveLength(2);
    expect(calls[0].prompt).toContain('Bump the build number');
    expect(calls[0].prompt).not.toContain(PHONE_A);
    expect(calls[1].prompt).toContain(PHONE_A);

    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    expect(calls).toHaveLength(2);

    cand('Write release notes in English', ['e4'], { domain: 'release' });
    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    expect(calls).toHaveLength(4);
  });

  it('retries a domain whose pass failed', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    await dedupe(db, 'claude', async () => ({ ok: false, error: 'failed', message: 'boom' }), { now: NOW });
    await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B]]), { now: NOW });
    expect(calls).toHaveLength(1);
    expect(listCandidates(db, 'pending')).toHaveLength(1);
  });

  it('stops after a quota error instead of calling for every domain', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    cand('Release notes thank users', ['e3'], { domain: 'release' });
    cand('Bump the build number', ['e4'], { domain: 'release' });
    let n = 0;
    const r = await dedupe(db, 'claude', async () => (n++, { ok: false, error: 'quota', message: 'limit' }), { now: NOW });
    expect(n).toBe(1);
    expect(r.errors).toHaveLength(1);
  });
});

describe('dedupe: across areas', () => {
  const PHOTOS_TEST = 'Never delete photos on a connected test phone';
  const PHOTOS_DESIGN = 'Never delete real photos on the test phone';
  it('merges the same rule filed under two areas, keeping the best-supported one', async () => {
    const keep = cand(PHOTOS_TEST, ['e1', 'e2'], { domain: 'testing-mobile', type: 'redline' });
    cand(PHOTOS_DESIGN, ['e3'], { domain: 'design', type: 'redline' });
    cand('Bump the build number', ['e4'], { domain: 'release', type: 'rule' });
    const r = await dedupe(db, 'claude', clusterRunner([[PHOTOS_TEST, PHOTOS_DESIGN]]), { now: NOW });
    expect(r.merged).toBe(1);
    expect(calls.at(-1)!.prompt).toContain('every area');
    const pending = listCandidates(db, 'pending');
    expect(pending.map((c) => c.id)).toContain(keep);
    expect(pending.find((c) => c.id === keep)!.evidenceIds.sort()).toEqual(['e1', 'e2', 'e3']);
    expect(pending).toHaveLength(2);
  });

  it('leaves same-area groups and different types alone, and is skipped when only one area is pending', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    // One area only: the per-domain pass ran and declined; no pass across areas.
    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    expect(calls).toHaveLength(1);

    calls = [];
    // Another area than the phone pair's (Testing — Mobile), so this is the pass across areas.
    cand(PHOTOS_TEST, ['e3'], { domain: 'testing-web', type: 'redline' });
    cand(PHOTOS_DESIGN, ['e4'], { domain: 'design', type: 'rule' });
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B], [PHOTOS_TEST, PHOTOS_DESIGN]]), { now: NOW });
    // The pass across areas sees the same-area group again but only acts on ones spanning areas; the photo pair differs in type.
    expect(r.merged).toBe(0);
    expect(listCandidates(db, 'pending')).toHaveLength(4);
  });
});

describe('dedupe: accepted rules across areas', () => {
  const SIM_RULE = 'Verify features end to end in the iOS simulator, not just unit tests';
  const SIM_WORK = 'Verify new code yourself on a simulator before reporting it done';
  const rules: Rule[] = [{ id: 'r1', domain: 'testing-mobile', type: 'rule', scope: 'global', text: SIM_RULE, evidenceIds: ['e1'], confidence: 0.8, updatedAt: 'x' }];

  it('attaches a suggestion in another area that restates an accepted rule', async () => {
    cand(SIM_WORK, ['e2'], { domain: 'workstyle', type: 'rule' });
    const got: [string, string[]][] = [];
    const r = await dedupe(db, 'claude', clusterRunner([[SIM_RULE, SIM_WORK]]), { rules: () => rules, onRuleEvidence: (id, ids) => got.push([id, ids]), now: NOW });
    expect(calls.at(-1)!.prompt).toContain('every area');
    expect(calls.at(-1)!.prompt).toContain(SIM_RULE);
    expect(r.attached).toBe(1);
    expect(got).toEqual([['r1', ['e2']]]);
    expect(listCandidates(db, 'pending')).toHaveLength(0);
  });

  it('looks again when a rule is accepted, even if no suggestion is new', async () => {
    cand(SIM_WORK, ['e2'], { domain: 'workstyle', type: 'rule' });
    cand('Bump the build number', ['e3'], { domain: 'release', type: 'rule' });
    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    const before = calls.length;
    await dedupe(db, 'claude', clusterRunner([]), { now: NOW });
    expect(calls).toHaveLength(before);
    await dedupe(db, 'claude', clusterRunner([[SIM_RULE, SIM_WORK]]), { rules: () => rules, now: NOW });
    expect(calls.length).toBeGreaterThan(before);
    expect(listCandidates(db, 'pending').map((c) => c.text)).toEqual(['Bump the build number']);
  });
});

describe('dedupe: restatements it cannot attach', () => {
  it('marks a suggestion the model grouped with an accepted rule of another type, instead of dropping the match', async () => {
    const rules: Rule[] = [{ id: 'r1', domain: 'testing-mobile', type: 'environment', scope: 'global', text: 'A physical iPhone is connected for testing', evidenceIds: ['e1'], confidence: 0.8, updatedAt: 'x' }];
    const id = cand('Install builds on the connected iPhone and test there', ['e2'], { domain: 'testing-mobile', type: 'procedure' });
    await dedupe(db, 'claude', clusterRunner([['A physical iPhone is connected for testing', 'Install builds on the connected iPhone and test there']]), { rules: () => rules, now: NOW, domains: ['testing-mobile'] });
    const c = listCandidates(db, 'pending').find((x) => x.id === id)!;
    expect(c.similarTo).toBe('r1');
  });
});

describe('dedupe: same-habit groups and contradictions', () => {
  const AUDIT_PROC = 'After finishing a change: audit, fix every issue, then verify';
  const AUDIT_RULE = 'When an audit finds issues, fix all of them';
  const NO_PUSH = 'Commit when asked but never push unless told';
  const PUSH = 'Commit and push straight to main';
  /** Answers the pass across areas with these groups (by text); per-domain passes get nothing. */
  const COMBINED = 'After finishing a change: audit it, fix every issue the audit finds, then verify';
  const groupRunner = (related: string[][], conflicts: string[][]) => async (req: RunRequest): Promise<RunResult> => {
    calls.push(req);
    const items = itemsOf(req.prompt);
    const ids = (g: string[][]) => g.map((texts) => ({ ids: texts.map((t) => items.get(t) ?? t) }));
    const cross = req.prompt.includes('every area');
    const rel = ids(related).map((g) => ({ ...g, text: COMBINED, type: 'procedure' }));
    return { ok: true, text: JSON.stringify(cross ? { clusters: [], related: rel, conflicts: ids(conflicts) } : { clusters: [] }), usage: {} };
  };

  it('never writes a combined rule whose text holds a secret', async () => {
    cand(AUDIT_PROC, ['e1', 'e2'], { domain: 'workstyle', type: 'procedure' });
    cand(AUDIT_RULE, ['e4'], { domain: 'review', type: 'rule' });
    const leaky = async (req: RunRequest): Promise<RunResult> => {
      const items = itemsOf(req.prompt);
      const rel = [{ ids: [AUDIT_PROC, AUDIT_RULE].map((t) => items.get(t)!), text: 'Audit, fix, then mail ops@example.com', type: 'procedure' }];
      return { ok: true, text: JSON.stringify({ clusters: [], related: req.prompt.includes('every area') ? rel : [], conflicts: [] }), usage: {} };
    };
    const r = await dedupe(db, 'claude', leaky, { now: NOW });
    expect(r.combined).toBe(0);
    expect(listCandidates(db, 'pending').some((c) => c.combines)).toBe(false);
  });

  it('writes one combined rule per same-habit group, across types, and marks contradictions on both sides', async () => {
    const proc = cand(AUDIT_PROC, ['e1', 'e2', 'e3'], { domain: 'workstyle', type: 'procedure' });
    const rule = cand(AUDIT_RULE, ['e4'], { domain: 'review', type: 'rule' });
    const a = cand(NO_PUSH, ['e5'], { domain: 'workstyle', type: 'rule' });
    const b = cand(PUSH, ['e1'], { domain: 'workstyle', type: 'rule' });
    const r = await dedupe(db, 'claude', groupRunner([[AUDIT_RULE, AUDIT_PROC]], [[NO_PUSH, PUSH]]), { now: NOW });
    expect(calls.at(-1)!.jsonSchema).toBe(DEDUPE_SCHEMA);
    expect(r).toMatchObject({ combined: 1, related: 2, conflicts: 1, merged: 0 });
    const pending = listCandidates(db, 'pending');
    const combined = pending.find((c) => c.combines)!;
    expect(combined).toMatchObject({ text: COMBINED, type: 'procedure', domain: 'workstyle' });
    expect(combined.combines!.sort()).toEqual([proc, rule].sort());
    expect(combined.evidenceIds.sort()).toEqual(['e1', 'e2', 'e3', 'e4']);
    const byId = new Map(pending.map((c) => [c.id, c]));
    expect(byId.get(proc)!.relatedTo).toBe(combined.id);
    expect(byId.get(rule)!.relatedTo).toBe(combined.id);
    expect(byId.get(a)!.conflictsWith).toBe(b);
    expect(byId.get(b)!.conflictsWith).toBe(a);
  });

  it('a combined rule from suggestions with different paths has no path limit', async () => {
    const proc = cand(AUDIT_PROC, ['e1', 'e2', 'e3'], { domain: 'workstyle', type: 'procedure' });
    const rule = cand(AUDIT_RULE, ['e4'], { domain: 'review', type: 'rule' });
    db.prepare('UPDATE candidates SET paths = ? WHERE id = ?').run(JSON.stringify(['apps/**']), proc);
    db.prepare('UPDATE candidates SET paths = ? WHERE id = ?').run(JSON.stringify(['packages/**']), rule);
    await dedupe(db, 'claude', groupRunner([[AUDIT_RULE, AUDIT_PROC]], []), { now: NOW });
    expect(listCandidates(db, 'pending').find((c) => c.combines)!.paths).toBeUndefined();
  });

  it('suggestions for folders that never meet are not marked as contradicting, even when the model says so', async () => {
    const a = cand(NO_PUSH, ['e5'], { domain: 'workstyle', type: 'rule' });
    const b = cand(PUSH, ['e1'], { domain: 'release', type: 'rule' });
    db.prepare('UPDATE candidates SET paths = ? WHERE id = ?').run(JSON.stringify(['apps/web/**']), a);
    db.prepare('UPDATE candidates SET paths = ? WHERE id = ?').run(JSON.stringify(['packages/core/**']), b);
    const r = await dedupe(db, 'claude', groupRunner([], [[NO_PUSH, PUSH]]), { now: NOW });
    expect(r.conflicts).toBe(0);
    expect(listCandidates(db, 'pending').every((c) => !c.conflictsWith)).toBe(true);
  });

  it('a suggestion contradicting an accepted rule is marked with that rule; one overlapping it is offered as a merge', async () => {
    const accepted: Rule = { id: 'r1', domain: 'workstyle', type: 'redline', scope: 'global', text: NO_PUSH, evidenceIds: ['e1'], confidence: 0.9, updatedAt: 'x' };
    const audit: Rule = { id: 'r2', domain: 'review', type: 'procedure', scope: 'global', text: AUDIT_PROC, evidenceIds: ['e2'], confidence: 0.9, updatedAt: 'x' };
    db.prepare("INSERT INTO settings (key, value) VALUES ('dedupe:workstyle', '[]')").run();
    const push = cand(PUSH, ['e3'], { domain: 'release', type: 'rule' });
    const part = cand(AUDIT_RULE, ['e4'], { domain: 'workstyle', type: 'rule' });
    const r = await dedupe(db, 'claude', groupRunner([[AUDIT_PROC, AUDIT_RULE]], [[NO_PUSH, PUSH]]), { now: NOW, rules: () => [accepted, audit] });
    expect(calls.at(-1)!.prompt).toMatch(/overlap/);
    // Markers of the older prompt are gone; this version's are written.
    expect(db.prepare("SELECT key FROM settings WHERE key = 'dedupe:workstyle'").get()).toBeUndefined();
    expect(db.prepare("SELECT key FROM settings WHERE key = 'dedupe:v4:all'").get()).toBeTruthy();
    expect(r).toMatchObject({ conflicts: 1, combined: 0 });
    const byId = new Map(listCandidates(db, 'pending').map((c) => [c.id, c]));
    expect(byId.get(push)!.conflictsWith).toBe('r1');
    expect(byId.get(part)!.similarTo).toBe('r2');
  });

  it('folding a combined rule into a new one moves its members up instead of nesting', async () => {
    const proc = cand(AUDIT_PROC, ['e1'], { domain: 'workstyle', type: 'procedure' });
    const old = cand(AUDIT_RULE, ['e2'], { domain: 'review', type: 'rule' });
    const leaf = cand('Audit the diff before every commit', ['e3'], { domain: 'review', type: 'rule' });
    db.prepare('UPDATE candidates SET combines = ? WHERE id = ?').run(JSON.stringify([leaf]), old);
    db.prepare('UPDATE candidates SET related_to = ? WHERE id = ?').run(old, leaf);
    await dedupe(db, 'claude', groupRunner([[AUDIT_RULE, AUDIT_PROC]], []), { now: NOW });
    const pending = listCandidates(db, 'pending');
    const combined = pending.find((c) => c.text === COMBINED)!;
    expect(pending.some((c) => c.id === old)).toBe(false);
    expect(combined.combines!.sort()).toEqual([proc, leaf].sort());
    expect(pending.find((c) => c.id === leaf)!.relatedTo).toBe(combined.id);
    expect(pending.find((c) => c.id === proc)!.relatedTo).toBe(combined.id);
  });

  it('skips a related group the model wrote no text for', async () => {
    cand(AUDIT_PROC, ['e1'], { domain: 'workstyle', type: 'procedure' });
    cand(AUDIT_RULE, ['e2'], { domain: 'review' });
    const run = async (req: RunRequest): Promise<RunResult> => {
      const items = itemsOf(req.prompt);
      const cross = req.prompt.includes('every area');
      return { ok: true, text: JSON.stringify(cross ? { clusters: [], related: [{ ids: [items.get(AUDIT_PROC), items.get(AUDIT_RULE)], text: ' ', type: 'rule' }], conflicts: [] } : { clusters: [] }), usage: {} };
    };
    const r = await dedupe(db, 'claude', run, { now: NOW });
    expect(r.combined).toBe(0);
    expect(listCandidates(db, 'pending').every((c) => !c.relatedTo && !c.combines)).toBe(true);
  });

  it('ignores a conflict that is not exactly two items, and an answer without the new keys', async () => {
    cand(NO_PUSH, ['e1'], { domain: 'workstyle' });
    cand(PUSH, ['e2'], { domain: 'release' });
    cand(AUDIT_RULE, ['e3'], { domain: 'review' });
    const r = await dedupe(db, 'claude', groupRunner([], [[NO_PUSH, PUSH, AUDIT_RULE]]), { now: NOW });
    expect(r.conflicts).toBe(0);
    expect(listCandidates(db, 'pending').every((c) => !c.conflictsWith)).toBe(true);
  });
});

describe('dedupe: decisions made while the model runs', () => {
  const setStatus = (id: string, status: string) => db.prepare('UPDATE candidates SET status = ? WHERE id = ?').run(status, id);
  /** Runs `during` while the model "thinks", then returns the clusters. */
  const racingRunner = (clusters: string[][], during: () => void) => {
    const inner = clusterRunner(clusters);
    return async (req: RunRequest): Promise<RunResult> => {
      const r = await inner(req);
      during();
      return r;
    };
  };

  it('does not delete a candidate the user accepted during the run', async () => {
    cand(PHONE_A, ['e1', 'e2']);
    const b = cand(PHONE_B, ['e3']);
    const a = 'c1';
    const r = await dedupe(db, 'claude', racingRunner([[PHONE_A, PHONE_B]], () => setStatus(b, 'accepted')), { now: NOW });
    expect(r.merged).toBe(0);
    expect(db.prepare('SELECT status FROM candidates WHERE id = ?').get(b)).toEqual({ status: 'accepted' });
    expect(listCandidates(db, 'pending').map((c) => c.id)).toEqual([a]);
  });

  it('does not delete the kept candidate the user rejected, nor its merged duplicates', async () => {
    const a = cand(PHONE_A, ['e1', 'e2']);
    const b = cand(PHONE_B, ['e3']);
    await dedupe(db, 'claude', racingRunner([[PHONE_A, PHONE_B]], () => setStatus(a, 'rejected')), { now: NOW });
    expect(db.prepare('SELECT status, evidence_ids FROM candidates WHERE id = ?').get(a)).toEqual({ status: 'rejected', evidence_ids: '["e1","e2"]' });
    expect(listCandidates(db, 'pending').map((c) => c.id)).toEqual([b]);
  });

  it('does not flip a candidate accepted during the run to rejected', async () => {
    cand(PHONE_A, ['e1'], { status: 'rejected' });
    const b = cand(PHONE_B, ['e3']);
    const r = await dedupe(db, 'claude', racingRunner([[PHONE_A, PHONE_B]], () => setStatus(b, 'accepted')), { now: NOW });
    expect(r.suppressed).toBe(0);
    expect(db.prepare('SELECT status FROM candidates WHERE id = ?').get(b)).toEqual({ status: 'accepted' });
  });

  it('does not attach (delete) a candidate accepted during the run', async () => {
    const b = cand(PHONE_B, ['e3']);
    const rule: Rule = { id: 'r1', domain: 'testing-mobile', type: 'environment', scope: 'global', text: PHONE_A, evidenceIds: [], confidence: 0.8, updatedAt: 'x' };
    const got: string[] = [];
    const r = await dedupe(db, 'claude', racingRunner([[PHONE_A, PHONE_B]], () => setStatus(b, 'accepted')), {
      now: NOW, rules: () => [rule], onRuleEvidence: (id) => got.push(id),
    });
    expect(r.attached).toBe(0);
    expect(got).toEqual([]);
    expect(db.prepare('SELECT status FROM candidates WHERE id = ?').get(b)).toEqual({ status: 'accepted' });
  });
});

describe('dedupe: each area finds overlaps and contradictions itself', () => {
  const SHOTS_A = 'Keep only clean store-ready screenshots in the repo';
  const SHOTS_B = 'Retake the store screenshots when the default theme changes';
  const BOTH = 'Keep only clean store-ready screenshots, and retake them when the default theme changes';
  const NO_PUSH = 'Never push without approval';
  const PUSH = 'Push straight to origin after each commit';

  it('writes a combined rule and marks a conflict with an accepted rule from the area pass, before the pass across areas', async () => {
    const a = cand(SHOTS_A, ['e1'], { domain: 'release', type: 'rule' });
    const b = cand(SHOTS_B, ['e2'], { domain: 'release', type: 'rule' });
    const push = cand(PUSH, ['e3'], { domain: 'release', type: 'rule' });
    const accepted: Rule = { id: 'r1', domain: 'release', type: 'redline', scope: 'global', text: NO_PUSH, evidenceIds: ['e4'], confidence: 0.9, updatedAt: 'x' };
    const run = async (req: RunRequest): Promise<RunResult> => {
      calls.push(req);
      if (req.prompt.includes('every area')) return { ok: true, text: JSON.stringify({ clusters: [], related: [], conflicts: [] }), usage: {} };
      const items = itemsOf(req.prompt);
      expect(req.prompt).toMatch(/"related"/);
      return {
        ok: true,
        text: JSON.stringify({ clusters: [], related: [{ ids: [items.get(SHOTS_A), items.get(SHOTS_B)], text: BOTH, type: 'rule' }], conflicts: [{ ids: [items.get(PUSH), items.get(NO_PUSH)] }] }),
        usage: {},
      };
    };
    const r = await dedupe(db, 'claude', run, { now: NOW, rules: () => [accepted] });
    expect(calls[0]).toMatchObject({ jsonSchema: DEDUPE_SCHEMA });
    expect(r).toMatchObject({ combined: 1, related: 2, conflicts: 1 });
    const byId = new Map(listCandidates(db, 'pending').map((c) => [c.id, c]));
    const combined = [...byId.values()].find((c) => c.combines)!;
    expect(combined.text).toBe(BOTH);
    expect(byId.get(a)!.relatedTo).toBe(combined.id);
    expect(byId.get(b)!.relatedTo).toBe(combined.id);
    expect(byId.get(push)!.conflictsWith).toBe('r1');
  });
});

describe('dedupe: product decisions and long combined rules', () => {
  /** Answers every pass with these product ids and related groups, by text. */
  const runner = (o: { product?: string[]; related?: { texts: string[]; text: string }[] }) => async (req: RunRequest): Promise<RunResult> => {
    calls.push(req);
    const items = itemsOf(req.prompt);
    const product = (o.product ?? []).flatMap((t) => (items.has(t) ? [items.get(t)!] : []));
    const related = (o.related ?? []).filter((g) => g.texts.every((t) => items.has(t))).map((g) => ({ ids: g.texts.map((t) => items.get(t)!), text: g.text, type: 'rule' }));
    return { ok: true, text: JSON.stringify({ clusters: [], related, conflicts: [], product }), usage: {} };
  };

  it('asks for product decisions and drops them, with anything folded under them; their quotes stay', async () => {
    const pricing = cand('Use a one-time purchase with a free tier', ['e1', 'e2'], { domain: 'design', type: 'rule' });
    const member = cand('Charge once, no subscription', ['e3'], { domain: 'design', type: 'rule' });
    db.prepare('UPDATE candidates SET related_to = ? WHERE id = ?').run(pricing, member);
    const keep = cand('Keep sibling screens consistent', ['e4', 'e5'], { domain: 'design', type: 'rule' });
    const r = await dedupe(db, 'claude', runner({ product: ['Use a one-time purchase with a free tier'] }), { now: NOW, domains: ['design'] });
    expect(calls[0].prompt).toMatch(/"product"/);
    expect(r.products).toBe(2);
    expect(listCandidates(db, 'pending').map((c) => c.id)).toEqual([keep]);
    expect(getEvidence(db, ['e1', 'e2', 'e3'])).toHaveLength(3);
  });

  it('never writes a combined rule too long to decide as one, and takes apart one written before', async () => {
    const a = cand('Keep sibling screens consistent', ['e1', 'e2'], { domain: 'design', type: 'rule' });
    const b = cand('Keep Settings to system options', ['e3', 'e4'], { domain: 'design', type: 'rule' });
    const long = Array.from({ length: 45 }, (_, i) => `word${i}`).join(' ');
    const r = await dedupe(db, 'claude', runner({ related: [{ texts: ['Keep sibling screens consistent', 'Keep Settings to system options'], text: long }] }), { now: NOW, domains: ['design'] });
    expect(r.combined).toBe(0);
    expect(listCandidates(db, 'pending').every((c) => !c.relatedTo && !c.combines)).toBe(true);

    // One written by an older version: it goes, and what it folded comes back to be reviewed (and looked at again).
    const old = cand(long, ['e1', 'e2', 'e3', 'e4'], { domain: 'design', type: 'rule' });
    db.prepare('UPDATE candidates SET combines = ? WHERE id = ?').run(JSON.stringify([a, b]), old);
    db.prepare('UPDATE candidates SET related_to = ? WHERE id IN (?, ?)').run(old, a, b);
    calls = [];
    await dedupe(db, 'claude', runner({}), { now: NOW, domains: ['design'] });
    expect(listCandidates(db, 'pending').map((c) => c.id).sort()).toEqual([a, b].sort());
    expect(listCandidates(db, 'pending').every((c) => !c.relatedTo)).toBe(true);
    expect(calls).toHaveLength(1);
  });
});

describe('dedupe: a pass that keeps failing, or is cut short', () => {
  const junk = async (req: RunRequest): Promise<RunResult> => (calls.push(req), { ok: true, text: 'not json', usage: {} });
  const HOUR = 3_600_000;
  const at = (hours: number) => new Date(NOW.getTime() + hours * HOUR);

  it('rests after failing twice over the same items: asked again a day later, for something new, or by another model', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    for (let h = 0; h < 5; h++) await dedupe(db, 'claude', junk, { now: at(h) });
    expect(calls).toHaveLength(2);
    // Another model may manage.
    await dedupe(db, 'claude', junk, { now: at(5), model: 'opus' });
    expect(calls).toHaveLength(3);
    for (const h of [6, 7]) await dedupe(db, 'claude', junk, { now: at(h) });
    expect(calls).toHaveLength(5);
    await dedupe(db, 'claude', junk, { now: at(8) });
    expect(calls).toHaveLength(5);
    await dedupe(db, 'claude', junk, { now: at(32) });
    expect(calls).toHaveLength(6);
    cand('Install builds on the phone', ['e3']);
    const r = await dedupe(db, 'claude', clusterRunner([[PHONE_A, PHONE_B]]), { now: at(33) });
    expect(calls).toHaveLength(7);
    expect(r.merged).toBe(1);
    expect(getSetting(db, 'dedupe:v4:testing-mobile:failed')).toBeUndefined();
  });

  it('a limit or an outage is not the pass failing: it is tried on every run', async () => {
    cand(PHONE_A, ['e1']);
    cand(PHONE_B, ['e2']);
    let n = 0;
    for (const error of ['quota', 'unavailable', 'quota', 'not-logged-in'] as const) await dedupe(db, 'claude', async () => (n++, { ok: false, error, message: 'x' }), { now: NOW });
    expect(n).toBe(4);
  });

  it('goes on from the last chunk that went through, and looks at every item once', async () => {
    for (let i = 0; i < 100; i++) cand(`habit ${i} about the linter and topic${i % 7}`, ['e1'], { type: 'rule' });
    let ok = 0;
    let n = 0;
    // The limit is hit on every third call.
    const limited = async (): Promise<RunResult> => (++n % 3 === 0 ? { ok: false, error: 'quota', message: 'limit' } : (ok++, { ok: true, text: '{"clusters":[]}', usage: {} }));
    const errors: number[] = [];
    for (let run = 0; run < 4; run++) errors.push((await dedupe(db, 'claude', limited, { now: NOW })).errors.length);
    expect(ok).toBe(5); // 100 new items, 20 per prompt
    expect(errors).toEqual([1, 1, 0, 0]);
  });
});

describe('dedupe: an accepted rule deleted or reworded during the call', () => {
  const rule: Rule = { id: 'r1', domain: 'testing-mobile', type: 'environment', scope: 'global', text: PHONE_A, evidenceIds: [], confidence: 0.8, updatedAt: 'x' };

  for (const [name, after] of [['deleted', []], ['reworded', [{ ...rule, text: 'Use the emulator' }]]] as [string, Rule[]][])
    it(`${name}: the suggestion that restated it stays`, async () => {
      cand(PHONE_B, ['e3']);
      let rules = [rule];
      const got: string[] = [];
      const inner = clusterRunner([[PHONE_A, PHONE_B]]);
      const run = async (req: RunRequest) => {
        const r = await inner(req);
        rules = after;
        return r;
      };
      const r = await dedupe(db, 'claude', run, { now: NOW, rules: () => rules, onRuleEvidence: (id) => got.push(id) });
      expect(r.attached).toBe(0);
      expect(got).toEqual([]);
      expect(listCandidates(db, 'pending')).toMatchObject([{ text: PHONE_B }]);
      expect(listCandidates(db, 'pending')[0]!.similarTo).toBeUndefined();
    });
});
