import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb, PlaybookStore } from '@justlikeme/core';
import { decideOne, decisions, interactive, type Listing, type ReviewService, type Suggestion } from '../src/review.js';
import { script } from './script.js';

const s = (id: string, o: Partial<Suggestion> = {}): Suggestion => ({
  id, domain: 'testing', type: 'rule', scope: 'global', text: `text ${id}`, confidence: 0.8, evidenceCount: 4, createdAt: '2026-12-01T00:00:00Z', ...o,
});

describe('decisions', () => {
  it('asks pairs, then contradictions of your rules, then new rules (red lines first); members and covered ones are not asked', () => {
    const l: Listing = {
      pending: [
        s('new-low', { confidence: 0.5 }), s('new-high', { confidence: 0.9 }), s('red', { type: 'redline', confidence: 0.4 }),
        s('clash', { conflictsRule: { id: 'r1', text: 'old rule' } }), s('covered', { similar: { id: 'r2', text: 'same' } }),
        s('combined', { combines: ['m1', 'm2'] }), s('m1', { relatedTo: 'combined' }), s('m2', { relatedTo: 'combined' }),
        s('p-new'), s('p-old'),
      ],
      waiting: [s('later', { evidenceCount: 1 })],
      conflicts: [['p-new', 'p-old']],
    };
    const ds = decisions(l);
    expect(ds.map((d) => (d.kind === 'pair' ? `pair:${d.newer.id}/${d.older.id}` : d.c.id))).toEqual(['pair:p-new/p-old', 'clash', 'red', 'new-high', 'combined', 'new-low']);
    const combined = ds.find((d) => d.kind === 'rule' && d.c.id === 'combined');
    expect(combined?.kind === 'rule' && combined.members.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('imported rules come first among the new ones, as in the app', () => {
    const ds = decisions({ pending: [s('sure', { confidence: 1 }), s('imported', { confidence: 0.4, imported: 'release.md' })], waiting: [], conflicts: [] });
    expect(ds.map((d) => d.kind === 'rule' && d.c.id)).toEqual(['imported', 'sure']);
  });
});

/** An Inbox in memory that records every decision and drops what was decided. */
function memoryInbox(l: Listing) {
  const calls: [string, Record<string, unknown>][] = [];
  const inbox: ReviewService = {
    candidates: async () => l,
    status: async () => ({ playbooks: [{ id: 'testing', title: 'Testing' }], onboarded: true, counts: { rules: 0, pending: 0, evidence: 0, playbooks: 1 } }),
    review: async (id, action) => {
      calls.push([id, action]);
      l = { ...l, pending: l.pending.filter((c) => c.id !== id), conflicts: l.conflicts.filter((p) => !p.includes(id)) };
    },
  };
  return { inbox, calls };
}

describe('interactive review', () => {
  it('accepts, edits, skips, rejects with members, and leaves the rest after q', async () => {
    const { inbox, calls } = memoryInbox({
      pending: [s('a', { confidence: 0.99 }), s('b', { confidence: 0.98 }), s('c', { confidence: 0.97 }), s('d', { confidence: 0.96, combines: ['m'] }), s('m', { relatedTo: 'd' }), s('e', { confidence: 0.5 })],
      waiting: [],
      conflicts: [],
    });
    const io = script(['a', 'e', 's', 'r', 'q'], ['Edited text']);
    const tally = await interactive(inbox, io);
    expect(calls).toEqual([
      ['a', { kind: 'accept' }],
      ['b', { kind: 'edit', text: 'Edited text' }],
      ['c', { kind: 'dismiss' }],
      ['d', { kind: 'reject' }],
      ['m', { kind: 'reject' }],
    ]);
    expect(tally).toEqual({ accepted: 2, skipped: 1, rejected: 1, left: 1 });
    expect(io.text()).toContain('1 decision left for next time');
    expect(io.text()).toContain('Also in the app (jlm ui): 1 suggested playbook.');
  });

  it('an edit given up asks again; n leaves it for next time', async () => {
    const { inbox, calls } = memoryInbox({ pending: [s('a')], waiting: [], conflicts: [] });
    const tally = await interactive(inbox, script(['e', 'n'], ['']));
    expect(calls).toEqual([]);
    expect(tally.left).toBe(1);
  });

  it('accepting what contradicts your rule asks to replace it or keep both; cancel asks again', async () => {
    const { inbox, calls } = memoryInbox({ pending: [s('a', { conflictsRule: { id: 'r1', text: 'old' } })], waiting: [], conflicts: [] });
    const io = script(['a', 'c', 'a', 'r']);
    await interactive(inbox, io);
    expect(io.text()).toContain('Contradicts your rule: old');
    expect(calls).toEqual([['a', { kind: 'accept', resolve: 'replace' }]]);
  });

  it('a pair: keep the older rejects the newer; keep both accepts the second as keep-both', async () => {
    const pair = () => memoryInbox({ pending: [s('n'), s('o')], waiting: [], conflicts: [['n', 'o']] });
    const one = pair();
    await interactive(one.inbox, script(['2']));
    expect(one.calls).toEqual([['o', { kind: 'accept' }], ['n', { kind: 'reject' }]]);
    const both = pair();
    await interactive(both.inbox, script(['b']));
    expect(both.calls).toEqual([['n', { kind: 'accept' }], ['o', { kind: 'accept', resolve: 'keep-both' }]]);
  });

  it('skips what was decided meanwhile', async () => {
    const m = memoryInbox({ pending: [s('a', { confidence: 0.9 }), s('b', { confidence: 0.5 })], waiting: [], conflicts: [] });
    const decide = m.inbox.review;
    // Accepting a also settles b, as a decision in the app would.
    m.inbox.review = async (id, action) => {
      await decide(id, action);
      await decide('b', { kind: 'accept' });
    };
    const tally = await interactive(m.inbox, script(['a']));
    expect(tally).toEqual({ accepted: 1, skipped: 0, rejected: 0, left: 0 });
  });
});

describe('a decision that comes too late', () => {
  it('says so and goes on with the next one; another error stops the review', async () => {
    const m = memoryInbox({ pending: [s('a', { confidence: 0.9 }), s('b', { confidence: 0.5 })], waiting: [], conflicts: [] });
    const decide = m.inbox.review;
    m.inbox.review = async (id, action) => {
      if (id === 'a') throw Object.assign(new Error('already decided'), { status: 409 });
      await decide(id, action);
    };
    const io = script(['a', 'a']);
    expect(await interactive(m.inbox, io)).toEqual({ accepted: 1, skipped: 0, rejected: 0, left: 0 });
    expect(io.text()).toContain('Not saved: it was decided meanwhile');
    await expect(decideOne(m.inbox, 'accept', 'a')).rejects.toThrow('was decided meanwhile');
    m.inbox.review = async () => {
      throw new Error('disk full');
    };
    await expect(interactive(m.inbox, script(['a']))).rejects.toThrow('disk full');
  });

  /** The Inbox, except that deciding `id` is refused with `message`. */
  const refusing = (l: Listing, id: string, message: string) => {
    const { inbox, calls } = memoryInbox(l);
    const decide = inbox.review;
    inbox.review = async (x, action) => {
      if (x === id) throw Object.assign(new Error(message), { status: 409 });
      await decide(x, action);
    };
    return { inbox, calls };
  };

  it('an edit too, and one that now contradicts a rule is left for next time', async () => {
    const l = { pending: [s('a', { confidence: 0.9 }), s('b', { confidence: 0.5 })], waiting: [], conflicts: [] };
    const late = script(['e', 'a'], ['Edited']);
    expect(await interactive(refusing(l, 'a', 'already decided').inbox, late)).toEqual({ accepted: 1, skipped: 0, rejected: 0, left: 0 });
    const io = script(['a', 'a']);
    expect(await interactive(refusing(l, 'a', 'contradicts an accepted rule: Old').inbox, io)).toEqual({ accepted: 1, skipped: 0, rejected: 0, left: 1 });
    expect(io.text()).toContain('Not saved: it contradicts an accepted rule: Old');
  });

  it('a pair: what was saved counts, and nothing is rejected for a rule that was not kept', async () => {
    const l: Listing = { pending: [s('new'), s('old')], waiting: [], conflicts: [['new', 'old']] };
    const both = refusing(l, 'old', 'already decided');
    expect((await interactive(both.inbox, script(['b']))).accepted).toBe(1);
    const keep = refusing(l, 'new', 'already decided');
    expect(await interactive(keep.inbox, script(['1']))).toEqual({ accepted: 0, skipped: 0, rejected: 0, left: 0 });
    expect(keep.calls).toEqual([]);
  });
});

describe('jlm review', { timeout: 30_000 }, () => {
  const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
  let env: Record<string, string>;
  const jlm = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const ID = (n: number) => `${n}0000000-0000-4000-8000-000000000000`;

  beforeEach(() => {
    const root = mkdtempSync(join(tmpdir(), 'jlm-review-'));
    env = { PATH: '', HOME: root, JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')).upsert({
      id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Bump the version before a release', evidenceIds: [], confidence: 0.9, updatedAt: 'x',
    });
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e1','prompt','please run the tests first','/p/a','2026-12-01','r','x'), ('e2','prompt','run tests','/p/a','2026-12-01','r','x'), ('e3','prompt','tests!','/p/a','2026-12-01','r','x'), ('e4','prompt','tests again','/p/a','2026-12-01','r','x')`).run();
    const add = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, conflicts_with, created_at, updated_at) VALUES (?, 'testing', ?, ?, ?, '["e1","e2","e3","e4"]', ?, 'pending', ?, '2026-12-01T00:00:00Z', '2026-12-01T00:00:00Z')`,
    );
    add.run(ID(1), 'rule', 'global', 'Run the tests before reporting done', 0.9, null);
    add.run(ID(2), 'redline', 'project:/p/a', 'Never push without approval', 0.8, null);
    add.run(ID(3), 'rule', 'global', 'Never bump the version on your own', 0.7, 'r1');
    db.close();
    process.env.JLM_HOME = prev;
  });

  it('lists every decision with its id, quote and scope when nobody can press keys', () => {
    const r = jlm('review');
    expect(r.code).toBe(0);
    expect(r.out).toContain('Contradictions');
    expect(r.out).toContain('Contradicts your rule: Bump the version before a release');
    expect(r.out).toMatch(/30000000  Rule · testing · All projects · 4 quotes\n  Never bump the version on your own/);
    expect(r.out).toContain('Red line · testing · Only a · 4 quotes');
    expect(r.out).toContain('3 decisions waiting.');
    expect(jlm('review', 'list').out).toBe(r.out);
  });

  it('--json lists the decisions with full ids', () => {
    const r = jlm('review', '--json');
    const j = JSON.parse(r.out);
    expect(j.decisions.map((d: { c: { id: string } }) => d.c.id)).toEqual([ID(3), ID(2), ID(1)]);
  });

  it('accept, skip and reject one by the start of its id; status then has nothing to review', () => {
    expect(jlm('review', 'accept', '10000000').out).toContain('Accepted: Run the tests before reporting done');
    expect(jlm('review', 'skip', ID(2)).out).toContain('Not now: Never push without approval');
    expect(JSON.parse(jlm('review', 'reject', '30000000', '--json').out)).toEqual({ ok: true, id: ID(3), decision: 'reject' });
    expect(jlm('review').out).toContain('Nothing to review.');
    expect(jlm("status").out).toMatch(/Rules +2\n/);
  });

  it('refuses to accept what contradicts your rule, an unknown id, and an unknown action', () => {
    const clash = jlm('review', 'accept', '30000000');
    expect(clash.code).toBe(1);
    expect(clash.err).toContain('contradicts your rule "Bump the version before a release": run jlm review');
    expect(jlm('review', 'accept', 'ffff0000').err).toContain('no suggestion has the id ffff0000');
    expect(jlm('review', 'accept').code).toBe(2);
    const bad = jlm('review', 'approve', ID(1));
    expect(bad.code).toBe(2);
    expect(bad.err).toContain('unknown action approve');
  });
});
