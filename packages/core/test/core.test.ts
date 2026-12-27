import { describe, it, expect, beforeEach, vi } from 'vitest';
import { resetExec, setExec } from '../src/exec.js';
import type { Rule, Scope } from '../src/types.js';
import { cpSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { listCandidates } from '../src/distill/extract.js';
import { mergeCandidates } from '../src/distill/merge.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-core-');
let db: Db;
let calls: RunRequest[];
let core: Core;

const respond = async (req: RunRequest): Promise<RunResult> => {
  calls.push(req);
  await new Promise((r) => setTimeout(r, 20));
  return { ok: true, text: '{"candidates":[]}', usage: {} };
};

beforeEach(() => {
  const root = home.root();
  cpSync(join(__dirname, 'fixtures/claude'), join(root, 'claude'), { recursive: true });
  db = openDb(':memory:');
  calls = [];
  const config = { ...defaultConfig(), scan: { since: '2026-01-01' }, github: { enabled: false, limit: 0 } };
  core = new Core({ db, store: new PlaybookStore(db, join(root, 'jlm', 'playbooks')), config, run: respond, clock: () => new Date('2026-11-22T12:00:00Z') });
});

describe('agents the user does not learn from', () => {
  it('are not read', async () => {
    core.putConfig({ agents: { claude: { learn: false } } });
    expect((await core.scan()).newSessions).toBe(0);
    core.putConfig({ agents: { claude: { learn: true } } });
    expect((await core.scan()).newSessions).toBeGreaterThan(0);
  });
});

describe('agentWritten', () => {
  const texts = () => (db.prepare("SELECT text FROM evidence WHERE kind = 'prompt'").all() as { text: string }[]).map((r) => r.text);
  const marked = () => db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('m1', 'prompt', '🤖 AI review: rename this', '/p', '2026-11-20T00:00:00Z', 'x', 'x')").run();

  it('what was stored before the setting existed goes at the first scan; turning it off brings sessions back for reading', async () => {
    marked();
    await core.scan();
    expect(texts()).not.toContain('🤖 AI review: rename this');
    marked();
    // Applied already: a scan with nothing changed forgets nothing.
    await core.scan();
    expect(texts()).toContain('🤖 AI review: rename this');
    core.putConfig({ agentWritten: { markers: ['🤖'] } });
    expect(texts()).not.toContain('🤖 AI review: rename this');
    core.putConfig({ agentWritten: { skip: false } });
    expect((await core.scan()).newSessions).toBeGreaterThan(0);
  });
});

describe('review fixes: consent and spending', () => {
  it('C1: the learn job scans but sends nothing to the model before onboarding', async () => {
    const r = await core.learn();
    expect(calls).toHaveLength(0);
    expect(r.output).toMatch(/distill skipped until setup is finished/);
    expect(Number((db.prepare('SELECT COUNT(*) AS n FROM evidence').get() as { n: number }).n)).toBeGreaterThan(0);
    core.markOnboarded();
    await core.learn();
    expect(calls.length).toBeGreaterThan(0);
  });

  it('C1: two distills at once do not run the same batches twice', async () => {
    core.markOnboarded();
    await core.scan();
    const [a, b] = await Promise.all([core.distill(), core.distill()]);
    expect([a.busy, b.busy].filter(Boolean)).toHaveLength(1);
    expect(calls).toHaveLength(1);
  });

  it('learning started from the app shows in Activity with its model use; the scheduled job records one run, not two', async () => {
    core.markOnboarded();
    await core.scan();
    await core.distill();
    let runs = core.runs(50).filter((r) => r.task === 'learn');
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ status: 'done', agentCalled: true });
    expect(runs[0].modelUsage?.calls).toBe(1);
    expect(runs[0].output).toMatch(/^distill: /);
    await core.learn();
    runs = core.runs(50).filter((r) => r.task === 'learn');
    expect(runs).toHaveLength(2);
    expect(runs.find((r) => r.output?.startsWith('scan:'))).toBeTruthy();
  });


  it('after a restart, when a job last ran comes from the run records (not from learning you started yourself)', async () => {
    const learn = () => core.scheduler.status().find((j) => j.name === 'learn');
    expect(learn()?.lastRunAt).toBeUndefined();
    db.prepare("INSERT INTO runs (id, task, started_at, status, record) VALUES ('a', 'learn', '2026-11-22T10:15:00Z', 'done', ?)").run(JSON.stringify({ id: 'a', task: 'learn', startedAt: '2026-11-22T10:15:00Z', status: 'done', playbookVersions: {} }));
    db.prepare("INSERT INTO runs (id, task, started_at, status, record) VALUES ('b', 'learn', '2026-11-22T11:00:00Z', 'done', ?)").run(JSON.stringify({ id: 'b', task: 'learn', startedAt: '2026-11-22T11:00:00Z', status: 'done', manual: true, playbookVersions: {} }));
    const jobs = (await core.status()).jobs;
    expect(jobs.find((j) => j.name === 'learn')?.lastRunAt).toBe('2026-11-22T10:15:00Z');
  });

  it('scanning is its own job; learning keeps the schedule chosen in settings, changed at once', () => {
    const cron = () => core.scheduler.status().find((j) => j.name === 'learn')?.cron;
    expect(core.scheduler.status().map((j) => j.name).sort()).toEqual(['learn', 'scan']);
    expect(cron()).toBe('15 */4 * * *');
    core.putConfig({ learnEveryHours: 1 });
    expect(cron()).toBe('15 * * * *');
    core.putConfig({ learnEveryHours: 24 });
    expect(cron()).toBe('15 9 * * *');
    expect(() => core.putConfig({ learnEveryHours: 5 })).toThrow();
  });
});

describe('review fixes: excluding a project forgets what was learned from it', () => {
  it('I9: drops pending candidates whose evidence came only from that project', () => {
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('a1','prompt','x','/p/a','2026-11-20','r','x'), ('b1','prompt','y','/p/b','2026-11-20','r','x')`).run();
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES
       ('only-a','release','rule','global','from a','["a1"]',0.5,'pending','x','x'),
       ('both','release','rule','global','from both','["a1","b1"]',0.5,'pending','x','x')`,
    ).run();
    core.exclude('project', '/p/a', true);
    const pending = listCandidates(db, 'pending');
    expect(pending.map((c) => c.id)).toEqual(['both']);
    expect(pending[0].evidenceIds).toEqual(['b1']);
  });
});

describe('distill runs the LLM dedupe pass', () => {
  const seed = () => {
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at, distilled_at) VALUES ('a1','prompt','x','/p/a','2026-11-20','r','x','x'), ('b1','prompt','y','/p/b','2026-11-20','r','x','x')`).run();
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES
       ('k1','workstyle','rule','global','Write a handoff message when you finish','["a1"]',0.5,'pending','x','x'),
       ('k2','workstyle','rule','global','Leave a summary for the next agent before ending','["b1"]',0.5,'pending','x','x')`,
    ).run();
  };
  const make = (run: (req: RunRequest) => Promise<RunResult>) =>
    new Core({ db, store: core.store, config: core.config, run, clock: () => new Date('2026-11-22T12:00:00Z') });

  it('merges paraphrases after extraction and reports them as merged', async () => {
    seed();
    const dedupeCalls: RunRequest[] = [];
    const c = make(async (req) => {
      if (!req.prompt.includes('Group the ids')) return { ok: true, text: '{"candidates":[]}', usage: {} };
      dedupeCalls.push(req);
      return { ok: true, text: '{"clusters":[{"ids":["p1","p2"]}]}', usage: {} };
    });
    const r = await c.distill();
    expect(dedupeCalls).toHaveLength(1);
    expect(r.merged).toBe(1);
    expect(listCandidates(db, 'pending')).toHaveLength(1);
  });

  it('a failed dedupe keeps the candidates and does not fail the distill', async () => {
    seed();
    const c = make(async (req) =>
      req.prompt.includes('Group the ids') ? { ok: false, error: 'failed', message: 'boom' } : { ok: true, text: '{"candidates":[]}', usage: {} },
    );
    const r = await c.distill();
    expect(r.error).toBeUndefined();
    expect(r.dedupeError).toMatch(/boom/);
    expect(listCandidates(db, 'pending')).toHaveLength(2);
  });
});

describe('quit and crash safety of scheduled work', () => {
  it('lastTick is saved before the due jobs run, so a quit mid-job does not run it again on restart', async () => {
    let now = new Date('2026-11-23T08:59:00Z');
    const c = new Core({ db, store: new PlaybookStore(db, join(home.root(), 'jlm', 'pb2')), config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, run: respond, clock: () => now });
    let seen: string | undefined;
    c.scheduler.add('probe', '* * * * *', async () => {
      seen = (db.prepare(`SELECT value FROM settings WHERE key = 'lastTick'`).get() as { value: string } | undefined)?.value;
      return { id: 'p', task: 'probe', startedAt: '', status: 'done', playbookVersions: {} };
    });
    now = new Date('2026-11-23T09:00:30Z');
    await c.tick();
    expect(seen).toBe(now.toISOString());
  });

  it('shutdown aborts model runs of scheduled jobs and the PR worker (they had no signal)', async () => {
    let got: AbortSignal | undefined;
    const slow = async (req: RunRequest): Promise<RunResult> => {
      got = req.signal;
      await new Promise<void>((r) => (req.signal?.aborted ? r() : req.signal?.addEventListener('abort', () => r())));
      return { ok: false, error: 'cancelled', message: 'Cancelled' };
    };
    const c = new Core({ db, store: new PlaybookStore(db, join(home.root(), 'jlm', 'pb3')), config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, run: slow });
    const p = (c as unknown as { run: (r: RunRequest) => Promise<RunResult> }).run({ agent: 'claude', prompt: 'x' });
    await new Promise((r) => setTimeout(r, 5));
    expect(got).toBeDefined();
    c.shutdown();
    const r = await p;
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message).toMatch(/Interrupted/);
    // Runs asked for after shutdown never start.
    got = undefined;
    const late = await (c as unknown as { run: (r: RunRequest) => Promise<RunResult> }).run({ agent: 'claude', prompt: 'x' });
    expect(got).toBeUndefined();
    expect(late.ok).toBe(false);
  });
});

describe('learning survives a quit', () => {
  it('keeps finished batches, reports saved progress, and the next run reads only what is left', async () => {
    const root = home.root();
    const add = db.prepare(
      `INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, distilled_at)
       VALUES (?, 'prompt', ?, '/p', ?, 'r', NULL, NULL, ?, NULL)`,
    );
    // 40 messages at the 4000-character cap: 15 per 60k batch, so three batches (15, 15, 10).
    const ts = '2026-11-01T00:00:00Z';
    for (let k = 0; k < 40; k++) add.run(`m${String(k).padStart(2, '0')}`, `${k} `.padEnd(4000, 'x'), ts, ts);
    add.run('tiny', 'ok', ts, ts); // too short to learn from: not counted

    let calls = 0;
    const quitting = async (): Promise<RunResult> => {
      calls++;
      // The second batch is cut off, as when the app quits mid-run.
      return calls === 2 ? { ok: false, error: 'cancelled', message: 'app quit' } : { ok: true, text: '{"candidates":[]}', usage: {} };
    };
    const config = { ...defaultConfig(), scan: { since: '2026-01-01' }, github: { enabled: false, limit: 0 } };
    const store = new PlaybookStore(db, join(root, 'jlm', 'playbooks'));
    const progress: { done: number; total: number }[] = [];
    const make = () => {
      const c = new Core({ db, store, config, run: quitting, clock: () => new Date('2026-11-22T12:00:00Z') });
      c.on('event', (e: { type: string; done?: number; total?: number }) => {
        if (e.type === 'distill-progress') progress.push({ done: e.done!, total: e.total! });
      });
      return c;
    };

    const first = await make().distill();
    expect(first.error).toBeTruthy();
    expect(calls).toBe(2);

    // Relaunch: a new Core on the same database starts after the saved batch.
    const again = make();
    expect(again.learning()).toEqual({ done: 15, total: 40, running: false });
    progress.length = 0;
    const second = await again.distill();
    expect(second.error).toBeUndefined();
    expect(calls).toBe(4); // only the cut-off batch is read again, then the last one
    expect(progress[0]).toEqual({ done: 15, total: 40 }); // the resumed run shows where it really is
    expect(progress.at(-1)).toEqual({ done: 40, total: 40 });
    expect((await again.status()).learning).toEqual({ done: 40, total: 40, running: false });
  });
});

describe('review: candidates waiting for more evidence', () => {
  const add = (id: string, evidence: string[], confidence: number, o: { type?: string; promotionOf?: string; conflictsWith?: string } = {}) =>
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, conflicts_with, promotion_of, created_at, updated_at)
       VALUES (?, 'release', ?, 'global', ?, ?, ?, 'pending', ?, ?, '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')`,
    ).run(id, o.type ?? 'rule', `text ${id}`, JSON.stringify(evidence), confidence, o.conflictsWith ?? null, o.promotionOf ?? null);

  it('holds back what rests on fewer than four quotes, however sure; red lines and promotions still show', async () => {
    add('weak', ['e1'], 0.35);
    add('one-red', ['e2'], 0.4, { type: 'redline' });
    add('sure-one-quote', ['e3'], 0.9);
    add('two-quotes', ['e4', 'e5'], 0.9);
    add('three-quotes', ['e7', 'e8', 'e9'], 0.9);
    add('four-quotes', ['e10', 'e11', 'e12', 'e13'], 0.3);
    add('promo', ['e6'], 0.2, { promotionOf: 'sure-one-quote' });
    const c = core.candidates();
    expect(c.pending.map((x) => x.id).sort()).toEqual(['four-quotes', 'one-red', 'promo']);
    expect(c.waiting.map((x) => x.id).sort()).toEqual(['sure-one-quote', 'three-quotes', 'two-quotes', 'weak']);
    const s = await core.status();
    expect(s.counts).toMatchObject({ pending: 3, waiting: 4 });
  });

  it('the quote bar is a setting: lowering it asks about what waited, at once, and says so', () => {
    add('one', ['e1'], 0.5);
    add('two', ['e2', 'e3'], 0.5);
    expect(core.candidates().waiting.map((x) => x.id).sort()).toEqual(['one', 'two']);
    const events: unknown[] = [];
    core.on('event', (e) => events.push(e));
    core.putConfig({ minQuotes: 2 });
    expect(core.candidates().pending.map((x) => x.id)).toEqual(['two']);
    expect(core.candidates().waiting.map((x) => x.id)).toEqual(['one']);
    expect(events).toContainEqual({ type: 'candidates' });
    core.putConfig({ minQuotes: 1 });
    expect(core.candidates().waiting).toEqual([]);
    expect(() => core.putConfig({ minQuotes: 0 })).toThrow();
  });

  it('lists a conflict pair only when both sides are ready', () => {
    add('ready', ['e1', 'e2', 'e4', 'e5'], 0.7);
    add('held', ['e3'], 0.3, { conflictsWith: 'ready' });
    expect(core.candidates().conflicts).toEqual([]);
    expect(core.candidates().pending.map((x) => x.id)).toEqual(['ready']);
  });
});

describe('review: combined rules', () => {
  const add = (id: string, o: { relatedTo?: string; combines?: string[]; evidence?: string[]; confidence?: number } = {}) =>
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, related_to, combines, created_at, updated_at)
       VALUES (?, 'workstyle', 'rule', 'global', ?, ?, ?, 'pending', ?, ?, '2026-11-20T00:00:00Z', '2026-11-20T00:00:00Z')`,
    ).run(id, `text ${id}`, JSON.stringify(o.evidence ?? ['e1', 'e2', 'e4', 'e5']), o.confidence ?? 0.9, o.relatedTo ?? null, o.combines ? JSON.stringify(o.combines) : null);
  const status = (id: string) => (db.prepare('SELECT status, related_to FROM candidates WHERE id = ?').get(id) as { status: string; related_to: string | null });

  beforeEach(() => {
    add('combo', { combines: ['m1', 'm2'] });
    add('m1', { relatedTo: 'combo' });
    // A member that would be "waiting" on its own still folds under the combined rule, not into the waiting list.
    add('m2', { relatedTo: 'combo', evidence: ['e3'], confidence: 0.3 });
    add('solo');
  });

  it('counts a combined rule once and keeps its members out of the waiting list', async () => {
    const c = core.candidates();
    expect(c.pending.map((x) => x.id).sort()).toEqual(['combo', 'm1', 'm2', 'solo']);
    expect(c.waiting).toEqual([]);
    expect((await core.status()).counts).toMatchObject({ pending: 2, waiting: 0 });
  });

  it('counts a pair that disagrees once, and never pairs a folded member', async () => {
    add('x', { evidence: ['e1', 'e2', 'e4', 'e5'] });
    db.prepare("UPDATE candidates SET conflicts_with = 'x' WHERE id = 'solo'").run();
    db.prepare("UPDATE candidates SET conflicts_with = 'solo' WHERE id = 'x'").run();
    // m1 is folded under the combined rule: a flag on it does not make a pair.
    db.prepare("UPDATE candidates SET conflicts_with = 'x' WHERE id = 'm1'").run();
    expect(core.candidates().conflicts).toEqual([['solo', 'x']]);
    // combo, and the solo/x pair: two decisions.
    expect((await core.status()).counts).toMatchObject({ pending: 2 });
  });

  it('accepting the combined rule settles its members', () => {
    core.review('combo', { kind: 'accept' });
    expect(status('combo').status).toBe('accepted');
    expect(status('m1').status).toBe('rejected');
    expect(status('m2').status).toBe('rejected');
    expect(status('solo').status).toBe('pending');
  });

  it('rejecting the combined rule brings its members back one by one', async () => {
    core.review('combo', { kind: 'reject' });
    expect(status('m1')).toEqual({ status: 'pending', related_to: null });
    expect(status('m2')).toEqual({ status: 'pending', related_to: null });
    expect((await core.status()).counts).toMatchObject({ pending: 2, waiting: 1 });
  });
});

describe('moving a suggestion to another playbook', () => {
  it('files it (and what a combined rule was written from) under the chosen playbook; refuses an unknown one', () => {
    for (const [id, rel, combines] of [['cc', null, '["m1"]'], ['m1', 'cc', null]] as const) {
      db.prepare(`INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, related_to, combines) VALUES (?, 'workstyle', 'rule', 'global', ?, '[]', 0.6, 'pending', 'x', 'x', ?, ?)`).run(id, `text ${id}`, rel, combines);
    }
    core.review('cc', { kind: 'domain', domain: 'release' });
    const domains = db.prepare("SELECT id, domain FROM candidates WHERE id IN ('cc','m1') ORDER BY id").all() as { id: string; domain: string }[];
    expect(domains.map((d) => d.domain)).toEqual(['release', 'release']);
    expect(() => core.review('cc', { kind: 'domain', domain: 'nowhere' })).toThrow(/unknown playbook/);
  });

  it('into a testing playbook, a scope that only names its platform becomes global; a narrower one stays', () => {
    for (const [id, scope] of [['w1', 'has:web'], ['m1', 'has:ios']] as const) {
      db.prepare(`INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, 'workstyle', 'rule', ?, ?, '[]', 0.6, 'pending', 'x', 'x')`).run(id, scope, `text ${id}`);
    }
    core.review('w1', { kind: 'domain', domain: 'testing-web' });
    core.review('m1', { kind: 'domain', domain: 'testing-mobile' });
    const rows = db.prepare("SELECT id, domain, scope FROM candidates WHERE id IN ('w1','m1') ORDER BY id").all();
    expect(rows).toEqual([{ id: 'm1', domain: 'testing-mobile', scope: 'has:ios' }, { id: 'w1', domain: 'testing-web', scope: 'global' }]);
  });
});

describe('saving a section through Core', () => {
  const R = (id: string, text: string, scope: Scope = 'global'): Rule => ({ id, domain: 'testing-web', type: 'rule', scope, text, evidenceIds: ['e1'], confidence: 0.8, updatedAt: 'x' });
  beforeEach(() => {
    core.store.upsert(R('a', 'Check every page'));
    // A project scope for a repo that is gone from disk: never written by this test, so not a known root.
    core.store.upsert(R('p', 'Only for old app', 'project:/gone/app'));
  });

  it('checks changed scopes, keeps untouched ones, makes a platform-only scope global', () => {
    const out = core.putSection('testing-web', 'rule', [
      { id: 'a', text: 'Check every page', scope: 'has:web' },
      { id: 'p', text: 'Only for old app, reworded', scope: 'project:/gone/app' },
    ]);
    expect(out.map((r) => [r.id, r.scope])).toEqual([['a', 'global'], ['p', 'project:/gone/app']]);
    expect(() => core.putSection('testing-web', 'rule', [{ text: 'New', scope: 'project:/nowhere' }])).toThrow(/unknown project/);
    // The failed save changed nothing.
    expect(core.store.list('testing-web').map((r) => r.id)).toEqual(['a', 'p']);
  });

  it('a row removed in the editor is deleted like any rule: learning does not suggest it again', () => {
    core.putSection('testing-web', 'rule', [{ id: 'a', text: 'Check every page', scope: 'global' }]);
    expect(core.store.list('testing-web').map((r) => r.id)).toEqual(['a']);
    const row = db.prepare("SELECT status, text FROM candidates WHERE id = 'deleted-p'").get();
    expect(row).toEqual({ status: 'rejected', text: 'Only for old app' });
    expect(db.prepare("SELECT 1 FROM rules_meta WHERE id = 'p'").get()).toBeUndefined();
  });
});

describe('editing and deleting one accepted rule', () => {
  const RULE = { id: 'r1', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes are concise', evidenceIds: ['e1', 'e2'], confidence: 0.8, updatedAt: 'x' } as const;
  beforeEach(() => core.store.upsert({ ...RULE, evidenceIds: [...RULE.evidenceIds] }));
  const rule = () => core.store.list().find((r) => r.id === 'r1');

  it('rewrites the wording in place and keeps its quotes; refuses empty text, unknown projects and unknown rules', () => {
    core.editRule('r1', { text: '  Release notes are concise and thank users  ' });
    expect(rule()).toMatchObject({ text: 'Release notes are concise and thank users', evidenceIds: ['e1', 'e2'] });
    expect(readFileSync(core.store.file('release'), 'utf8')).toContain('thank users');
    core.editRule('r1', { scope: 'has:ios' });
    expect(rule()?.scope).toBe('has:ios');
    expect(() => core.editRule('r1', { text: '  ' })).toThrow(/needs some text/);
    expect(() => core.editRule('r1', { scope: 'project:/nowhere' })).toThrow(/unknown project/);
    expect(() => core.editRule('nope', { text: 'x' })).toThrow(/unknown rule/);
  });

  it('adds a rule of your own, fully sure with no quotes; refuses empty text, the same text again, unknown playbooks and projects', () => {
    const added = core.addRule({ domain: 'release', type: 'redline', text: '  Never tag a release yourself ', scope: 'global' });
    expect(added).toMatchObject({ domain: 'release', type: 'redline', text: 'Never tag a release yourself', scope: 'global', evidenceIds: [], confidence: 1 });
    expect(core.store.list('release').map((r) => r.text)).toEqual(['Release notes are concise', 'Never tag a release yourself']);
    expect(readFileSync(core.store.file('release'), 'utf8')).toContain('Never tag a release yourself');
    expect(() => core.addRule({ domain: 'release', type: 'rule', text: 'release notes are CONCISE', scope: 'global' })).toThrow(/already a rule: Release notes are concise/);
    expect(() => core.addRule({ domain: 'release', type: 'rule', text: ' ', scope: 'global' })).toThrow(/needs some text/);
    expect(() => core.addRule({ domain: 'nowhere', type: 'rule', text: 'x', scope: 'global' })).toThrow();
    expect(() => core.addRule({ domain: 'release', type: 'rule', text: 'x', scope: 'project:/nowhere' })).toThrow(/unknown project/);
  });

  it('moves a rule to another playbook with its quotes; refuses an unknown playbook', () => {
    core.editRule('r1', { domain: 'voice', text: 'Release notes are concise and kind' });
    expect(rule()).toMatchObject({ domain: 'voice', text: 'Release notes are concise and kind', evidenceIds: ['e1', 'e2'] });
    expect(readFileSync(core.store.file('release'), 'utf8')).not.toContain('Release notes are concise');
    expect(readFileSync(core.store.file('voice'), 'utf8')).toContain('Release notes are concise and kind');
    expect(() => core.editRule('r1', { domain: 'nowhere' })).toThrow(/unknown playbook/);
    // Into Testing — Web, a web-only scope says nothing more.
    core.editRule('r1', { scope: 'has:web' });
    core.editRule('r1', { domain: 'testing-web' });
    expect(rule()).toMatchObject({ domain: 'testing-web', scope: 'global' });
  });

  it('a deleted rule is gone, and learning it again later is held back like any rejected suggestion', () => {
    core.deleteRule('r1');
    expect(rule()).toBeUndefined();
    expect(readFileSync(core.store.file('release'), 'utf8')).not.toContain('Release notes are concise');
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at)
       VALUES ('again', 'release', 'rule', 'global', 'Release notes are concise', '["e3"]', 0.8, 'pending', 'x', 'x')`,
    ).run();
    mergeCandidates(db, { rules: core.store.list() });
    expect(listCandidates(db, 'pending')).toHaveLength(0);
    expect(() => core.deleteRule('r1')).toThrow(/unknown rule/);
  });
});

describe('suggestions that restate an accepted rule', () => {
  const add = (id: string, text: string, o: { similarTo?: string; evidence?: string[]; combines?: string[]; relatedTo?: string } = {}) =>
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, similar_to, combines, related_to, created_at, updated_at)
       VALUES (?, 'workstyle', 'rule', 'global', ?, ?, 0.8, 'pending', ?, ?, ?, 'x', 'x')`,
    ).run(id, text, JSON.stringify(o.evidence ?? ['e1', 'e2', 'e4', 'e5']), o.similarTo ?? null, o.combines ? JSON.stringify(o.combines) : null, o.relatedTo ?? null);
  const RULE = { id: 'r1', domain: 'testing-mobile', type: 'rule', scope: 'global', text: 'Verify features end to end in the iOS simulator, not just unit tests', evidenceIds: ['e0'], confidence: 0.8, updatedAt: 'x' } as const;
  beforeEach(() => core.store.upsert({ ...RULE, evidenceIds: [...RULE.evidenceIds] }));
  const similarOf = (id: string) => (core.candidates().pending.find((c) => c.id === id) as { similar?: { id: string } } | undefined)?.similar;

  it('offers the rule the model named, or a close one by words, but not an unrelated one', () => {
    add('model', 'Check your code on a simulator before saying done', { similarTo: 'r1' });
    add('words', 'Verify features end to end in the iOS simulator, not only unit tests and analyze');
    add('other', 'Write release notes in English');
    expect(similarOf('model')).toMatchObject({ id: 'r1', text: RULE.text, domain: 'testing-mobile' });
    expect(similarOf('words')?.id).toBe('r1');
    expect(similarOf('other')).toBeUndefined();
  });

  it('attach moves the quotes to the rule and settles a combined rule with its members', () => {
    add('comb', 'Check on a simulator', { similarTo: 'r1', evidence: ['e1', 'e2'], combines: ['m'] });
    add('m', 'Run it in the simulator first', { relatedTo: 'comb' });
    core.review('comb', { kind: 'attach', ruleId: 'r1' });
    expect(core.store.list().find((r) => r.id === 'r1')!.evidenceIds.sort()).toEqual(['e0', 'e1', 'e2']);
    expect(listCandidates(db, 'pending')).toHaveLength(0);
  });

  it('merging rewrites the rule to the merged wording and keeps both sets of quotes', () => {
    add('a', 'Check on a real phone too', { similarTo: 'r1', evidence: ['e1'] });
    core.review('a', { kind: 'attach', ruleId: 'r1', text: 'Verify features end to end in the iOS simulator and on a real phone' });
    const r = core.store.list().find((x) => x.id === 'r1')!;
    expect(r.text).toBe('Verify features end to end in the iOS simulator and on a real phone');
    expect(r.evidenceIds.sort()).toEqual(['e0', 'e1']);
    expect(readFileSync(core.store.file('testing-mobile'), 'utf8')).toContain('and on a real phone');
    expect(listCandidates(db, 'pending')).toHaveLength(0);
  });

  it('"not the same" stops offering that rule, by the model or by words', () => {
    add('a', 'Verify features end to end in the iOS simulator, not only unit tests and analyze', { similarTo: 'r1' });
    core.review('a', { kind: 'not-similar', ruleId: 'r1' });
    expect(similarOf('a')).toBeUndefined();
    expect(listCandidates(db, 'pending')).toHaveLength(1);
  });

  it('counts what an accepted rule covers apart: it is not a decision waiting in the inbox', async () => {
    add('model', 'Check your code on a simulator before saying done', { similarTo: 'r1' });
    add('other', 'Write release notes in English');
    expect((await core.status()).counts).toMatchObject({ pending: 1, covered: 1 });
  });

  it('refuses to attach to a rule that does not exist', () => {
    add('a', 'x');
    expect(() => core.review('a', { kind: 'attach', ruleId: 'nope' })).toThrow(/unknown rule/);
  });
});

describe('suggestions that contradict an accepted rule', () => {
  const PUSH_RULE = { id: 'push', domain: 'workstyle', type: 'redline', scope: 'global', text: 'Never push to the remote without explicit approval', evidenceIds: ['e0'], confidence: 0.9, updatedAt: 'x' } as const;
  const add = (id: string, text: string, conflictsWith?: string) =>
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, conflicts_with, created_at, updated_at)
       VALUES (?, 'workstyle', 'rule', 'global', ?, '["e1","e2","e4","e5"]', 0.8, 'pending', ?, 'x', 'x')`,
    ).run(id, text, conflictsWith ?? null);
  beforeEach(() => core.store.upsert({ ...PUSH_RULE, evidenceIds: [...PUSH_RULE.evidenceIds] }));
  const view = (id: string) => core.candidates().pending.find((c) => c.id === id) as { similar?: { id: string }; conflictsRule?: { id: string; text: string } } | undefined;

  it('warns on the opposite of an accepted rule (by words, or as the model or an accepted pair said), never as "looks like" it', () => {
    add('words', 'Push to the remote without explicit approval');
    add('model', 'Push straight to origin main after each change', 'push');
    add('other', 'Write release notes in English');
    expect(view('words')!.conflictsRule).toMatchObject({ id: 'push', text: PUSH_RULE.text });
    expect(view('words')!.similar).toBeUndefined();
    expect(view('model')!.conflictsRule?.id).toBe('push');
    expect(view('other')!.conflictsRule).toBeUndefined();
  });

  it('refuses to accept it until the developer replaces the rule or keeps both', () => {
    add('a', 'Push straight to origin main after each change', 'push');
    expect(() => core.review('a', { kind: 'accept' })).toThrow(/contradicts an accepted rule/);
    expect(() => core.review('a', { kind: 'edit', text: 'Push to main' })).toThrow(/contradicts/);
    expect(core.review('a', { kind: 'accept', resolve: 'keep-both' })).toMatchObject({ id: 'a' });
    expect(core.store.list().map((r) => r.id).sort()).toEqual(['a', 'push']);
  });

  it('replacing deletes the old rule (kept as rejected) and accepts the new one', () => {
    add('a', 'Push straight to origin main after each change', 'push');
    core.review('a', { kind: 'accept', resolve: 'replace' });
    expect(core.store.list().map((r) => r.id)).toEqual(['a']);
    expect(listCandidates(db, 'rejected').map((c) => c.text)).toContain(PUSH_RULE.text);
  });

  it('"not the same" also stops the warning for that rule', () => {
    add('a', 'Push to the remote without explicit approval');
    core.review('a', { kind: 'not-similar', ruleId: 'push' });
    expect(view('a')!.conflictsRule).toBeUndefined();
    expect(core.review('a', { kind: 'accept' })).toMatchObject({ id: 'a' });
  });
});

describe('opening a session', () => {
  it("lists each session's first words, and opens one with Claude Code's name for it and everything said, in order", async () => {
    // The name is stored when the session is read (indexer.ts): opening one never reads its transcript.
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at, ended_at, title) VALUES ('s1', 'claude-code', ?, '/p', 'a', 'b', 'Fix the release build')").run(join(home.root(), 'gone.jsonl'));
    const ev = db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', ?, '/p', ?, 'r', 's1', 'x')");
    ev.run('e2', 'then ship it', '2026-11-20T10:05:00Z');
    ev.run('e1', '<context>\nThe person is looking at a page.\n</context>\n\nbuild the release first', '2026-11-20T10:00:00Z');
    expect(core.sessions().sessions.find((s) => s.id === 's1')).toMatchObject({ prompts: 2, firstPrompt: 'build the release first' });
    const s = core.session('s1');
    expect(s.title).toBe('Fix the release build');
    expect(s.prompts.map((p) => p.text)).toEqual(['<context>\nThe person is looking at a page.\n</context>\n\nbuild the release first', 'then ship it']);
    expect(s).not.toHaveProperty('file');
    expect(() => core.session('nope')).toThrow(/not found/);
  });
});

describe('listing sessions', () => {
  function seed() {
    const s = db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at, title) VALUES (?, ?, ?, ?, ?, ?, ?)');
    s.run('a1', 'claude-code', join(home.root(), 'titled.jsonl'), '/w/spend', '2026-11-20T10:00:00Z', '2026-11-20T11:00:00Z', 'Auto log repair');
    s.run('a2', 'codex', '/none', '/w/spend', '2026-11-21T10:00:00Z', '', null);
    s.run('b1', 'claude-code', '/none', '/w/keep', '2026-11-22T10:00:00Z', '2026-11-22T10:30:00Z', null);
    const ev = db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', ?, ?, ?, 'r', ?, 'x')");
    ev.run('e1', 'the auto log still does not work', '/w/spend', '2026-11-20T10:00:00Z', 'a1');
    ev.run('e2', 'add some logs 100% please', '/w/spend', '2026-11-20T10:10:00Z', 'a1');
    ev.run('e3', 'ship the release', '/w/spend', '2026-11-21T10:00:00Z', 'a2');
    ev.run('e4', 'commit the change first', '/w/keep', '2026-11-22T10:00:00Z', 'b1');
  }

  it('lists newest first with titles, counts per project and the agents there are', () => {
    seed();
    const page = core.sessions();
    expect(page.sessions.map((s) => s.id)).toEqual(['b1', 'a2', 'a1']);
    expect(page.total).toBe(3);
    expect(page.sessions.find((s) => s.id === 'a1')).toMatchObject({ title: 'Auto log repair', prompts: 2, leftOut: null, hit: null });
    expect(page.sessions.find((s) => s.id === 'a2')?.title).toBeNull();
    expect(page.projects).toEqual([
      { project: '/w/keep', paths: ['/w/keep'], sessions: 1, leftOut: false, lastAt: '2026-11-22T10:30:00Z' },
      { project: '/w/spend', paths: ['/w/spend'], sessions: 2, leftOut: false, lastAt: '2026-11-21T10:00:00Z' },
    ]);
    expect(page.agents).toEqual(['claude-code', 'codex']);
  });

  it('searches everything said (every word, any message), shows the first hit, and takes % literally', () => {
    seed();
    const page = core.sessions({ q: 'log auto' });
    expect(page.sessions.map((s) => s.id)).toEqual(['a1']);
    expect(page.sessions[0].hit).toBe('the auto log still does not work');
    expect(core.sessions({ q: 'logs please' }).sessions[0].hit).toBe('add some logs 100% please');
    expect(core.sessions({ q: '"log still"' }).total).toBe(1);
    expect(core.sessions({ q: '100%' }).total).toBe(1);
    expect(core.sessions({ q: '%' }).total).toBe(1);
    expect(core.sessions({ q: 'keep' }).sessions.map((s) => s.id)).toEqual(['b1']);
  });

  it('filters by project, agent and whether it is still learned from, and pages', () => {
    seed();
    expect(core.sessions({ project: '/w/spend' }).total).toBe(2);
    expect(core.sessions({ agent: 'codex' }).sessions.map((s) => s.id)).toEqual(['a2']);
    core.exclude('session', 'a2', true);
    core.exclude('project', '/w/keep', true);
    const out = core.sessions({ status: 'left-out' });
    expect(out.sessions.map((s) => [s.id, s.leftOut])).toEqual([['b1', 'project'], ['a2', 'session']]);
    expect(core.sessions({ status: 'learning' }).sessions.map((s) => s.id)).toEqual(['a1']);
    expect(core.sessions().projects.find((p) => p.project === '/w/keep')?.leftOut).toBe(true);
    const first = core.sessions({ limit: 2 });
    expect(first.sessions).toHaveLength(2);
    expect(first.total).toBe(3);
    expect(core.sessions({ limit: 2, offset: 2 }).sessions.map((s) => s.id)).toEqual(['a1']);
  });
});

describe('what is kept between requests', () => {
  const pending = (id: string, text: string) =>
    db.prepare(`INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, 'workstyle', 'rule', 'global', ?, '["e1","e2","e3"]', 0.9, 'pending', 'x', 'x')`).run(id, text);
  const ids = () => {
    const c = core.candidates();
    return [...c.pending, ...c.waiting].map((x) => x.id).sort();
  };

  it('the suggestion list is reused until a change through JustLikeMe', () => {
    pending('k1', 'Keep commits small');
    expect(ids()).toEqual(['k1']);
    pending('k2', 'Write the tests first'); // written behind its back: seen after the next change (or a short while)
    expect(ids()).toEqual(['k1']);
    core.review('k1', { kind: 'reject' });
    expect(ids()).toEqual(['k2']);
  });

  it('the apply plan is reused until rules or settings change', async () => {
    const a = await core.applyPlan();
    expect(await core.applyPlan()).toBe(a);
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    const b = await core.applyPlan();
    expect(b).not.toBe(a);
    core.putConfig({ minConfidence: 0.5 });
    expect(await core.applyPlan()).not.toBe(b);
  });

  it('the status counts what an apply would change, once onboarded, and nothing after an apply', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    // Before onboarding the plan is not built for the status.
    expect((await core.status()).counts.unapplied).toBeUndefined();
    core.setSetting('onboarded', '1');
    // Counted in rules (the one accepted), with the files beside it.
    const { counts } = await core.status();
    expect(counts.unapplied).toBe(1);
    expect(counts.unappliedFiles).toBe((await core.applyPlan()).filter((c) => !c.error).length);
    expect(counts.unappliedFiles).toBeGreaterThan(0);
    await core.apply();
    expect((await core.status()).counts).toMatchObject({ unapplied: 0, unappliedFiles: 0 });
  });

  it('the status answers with the counts it has once they are old, counts again after, and says when they changed', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    core.setSetting('onboarded', '1');
    expect((await core.status()).counts.unapplied).toBe(1);
    // Written behind its back, as a playbook edited by hand is.
    const other = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
    other.remove(core.store.list().find((r) => r.text === 'Keep commits small')!.id);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    try {
      const changed = new Promise((r) => core.on('event', (e: { type: string }) => void (e.type === 'counts' && r(e))));
      expect((await core.status()).counts.unapplied).toBe(1);
      await changed;
      expect((await core.status()).counts.unapplied).toBe(0);
    } finally {
      clock.mockRestore();
    }
  });

  it('a service just started does not hold its first status for the counts: they follow, with an event', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    core.setSetting('onboarded', '1');
    setExec(async () => ({ code: 1, stdout: '', stderr: '' }));
    try {
      const started = new Core({ db, store: core.store, config: core.config, run: respond });
      const counted = new Promise((r) => started.on('event', (e: { type: string }) => void (e.type === 'counts' && r(e))));
      started.warmUp();
      expect((await started.status()).counts.unapplied).toBeUndefined();
      await counted;
      expect((await started.status()).counts.unapplied).toBe(1);
      started.shutdown();
    } finally {
      resetExec();
    }
  });

  describe('the count that runs after a status', () => {
    const counts = () => new Promise((r) => core.on('event', (e: { type: string }) => void (e.type === 'counts' && r(e))));
    /** A core whose last counts are old: the next status answers with them and counts again after. */
    const old = async () => {
      mkdirSync(join(home.root(), 'claude'), { recursive: true });
      pending('k1', 'Keep commits small');
      core.review('k1', { kind: 'accept' });
      core.setSetting('onboarded', '1');
      await core.status();
      return vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 31_000);
    };

    it('says so when something changed meanwhile: what the status answered with is wrong', async () => {
      const clock = await old();
      try {
        const told = counts();
        await core.status();
        core.holdRule(core.store.list().find((r) => r.text === 'Keep commits small')!.id, true);
        await told;
        expect((await core.status()).counts.unapplied).toBe(0);
      } finally {
        clock.mockRestore();
      }
    });

    it('failing to save what it read stops neither the service nor the count', async () => {
      const clock = await old();
      const set = core.setSetting.bind(core);
      const failing = vi.spyOn(core, 'setSetting').mockImplementation((k, v) => {
        if (k === 'repos:traits') throw new Error('database is locked');
        set(k, v);
      });
      try {
        new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks')).remove(core.store.list().find((r) => r.text === 'Keep commits small')!.id);
        const told = counts();
        await core.status();
        await told;
        await new Promise((r) => setTimeout(r, 20)); // an error nobody handles fails the test run
        expect(failing).toHaveBeenCalledWith('repos:traits', expect.anything());
        expect((await core.status()).counts.unapplied).toBe(0);
      } finally {
        failing.mockRestore();
        clock.mockRestore();
      }
    });

    it('after a change every status waits for the new count, one asked while another is counting too', async () => {
      const clock = await old();
      try {
        core.holdRule(core.store.list().find((r) => r.text === 'Keep commits small')!.id, true);
        const both = await Promise.all([core.status(), core.status()]);
        expect(both.map((s) => s.counts.unapplied)).toEqual([0, 0]);
      } finally {
        clock.mockRestore();
      }
    });

    it('a plan that keeps failing is not waited for by every status', async () => {
      core.setSetting('onboarded', '1');
      const plan = vi.spyOn(core, 'applyPlan').mockRejectedValue(new Error('no plan'));
      try {
        expect((await core.status()).counts.unapplied).toBeUndefined();
        const asked = plan.mock.calls.length;
        await core.status();
        expect(plan.mock.calls.length).toBe(asked);
      } finally {
        plan.mockRestore();
      }
    });
  });

  it('lists the rules an apply sends from its files: new, changed, or only a new place; and what comes out', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    mkdirSync(join(home.root(), 'codex'), { recursive: true });
    core.putConfig({ agents: { codex: { rules: false } } });
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    const id = core.store.list().find((r) => r.text === 'Keep commits small')!.id;
    const going = async () => (await core.applyRules()).going.filter((x) => x.rule.id === id).map((x) => [x.change, x.agents]);
    expect(await going()).toEqual([['new', ['claude']]]);
    await core.apply();
    expect(await core.applyRules()).toEqual({ going: [], removing: [], held: [] });
    // Already applied, but an agent that did not have it gets it now.
    core.putConfig({ agents: { codex: { rules: true } } });
    expect(await going()).toEqual([['more', ['codex']]]);
    await core.apply();
    core.editRule(id, { text: 'Keep commits small and focused' });
    expect(await going()).toEqual([['changed', ['claude', 'codex']]]);
    expect((await core.applyRules()).removing).toEqual([{ text: 'Keep commits small', agents: ['claude', 'codex'], why: [{ kind: 'old' }] }]);
    await core.apply();
    core.deleteRule(id);
    const r = await core.applyRules();
    expect(r.going).toEqual([]);
    expect(r.removing.map((x) => x.text)).toEqual(['Keep commits small and focused']);
  });

  it('a rule of several lines counts as a whole: a change below its first line goes out', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('k1', 'Release in order:\n1. run the tests\n2. tag it');
    core.review('k1', { kind: 'accept' });
    const id = core.store.list().find((r) => r.text.startsWith('Release in order'))!.id;
    await core.apply();
    core.editRule(id, { text: 'Release in order:\n1. run the tests\n2. tag it and push' });
    const r = await core.applyRules();
    expect(r.going.map((x) => [x.rule.id, x.change])).toEqual([[id, 'changed']]);
    expect(r.removing).toEqual([{ text: 'Release in order:\n1. run the tests\n2. tag it', agents: ['claude'], why: [{ kind: 'old' }] }]);
    const second = await core.apply();
    expect(core.applies()[0]).toMatchObject({ applyId: second.applyId, added: 1, removed: 1 });
    expect(core.appliedRules(second.applyId).removed).toEqual(r.removing.map(({ why: _, ...x }) => x));
  });

  it('says why each line comes out', async () => {
    for (const a of ['claude', 'codex']) mkdirSync(join(home.root(), a), { recursive: true });
    const repo = join(home.root(), 'shop');
    const session = (p: string) => {
      mkdirSync(join(p, '.git'), { recursive: true });
      db.prepare("INSERT INTO sessions (id, agent, project, started_at, file) VALUES (?, 'claude', ?, '2026-11-01', ?)").run(p, p, `${p}.jsonl`);
    };
    session(repo);
    pending('k1', 'Keep commits small');
    core.review('k1', { kind: 'accept' });
    const id = core.store.list().find((r) => r.text === 'Keep commits small')!.id;
    const why = async () => (await core.applyRules()).removing.map((x) => [x.agents, x.why] as const);
    const root = core.knownRoots().find((p) => p.endsWith('shop'))!;
    await core.apply();

    // Everywhere → one project → everywhere. Codex keeps both in one file, where the rule only changes section.
    core.editRule(id, { scope: `project:${root}` });
    expect(await why()).toEqual([[['claude'], [{ kind: 'scope' }]]]);
    await core.apply();
    core.editRule(id, { scope: 'global' });
    expect((await why()).flatMap(([, w]) => w)).toEqual([{ kind: 'global' }]);
    // A changed scope note is the same rule, not an old wording.
    await core.apply();
    core.editRule(id, { scope: 'has:ios' });
    expect((await core.applyRules()).removing).toMatchObject([{ rule: { id }, why: [{ kind: 'scope' }] }]);

    core.editRule(id, { scope: `project:${root}` });
    await core.apply();
    core.putConfig({ minConfidence: 1 });
    expect((await why()).flatMap(([, w]) => w)).toEqual([{ kind: 'unsure' }]);
    core.putConfig({ minConfidence: 0.5 });
    core.putConfig({ agents: { codex: { rules: false } } });
    expect(await why()).toEqual([[['codex'], [{ kind: 'off', agents: ['codex'] }]]]);
    core.putConfig({ agents: { codex: { rules: true } } });
    core.holdRule(id, true);
    expect((await why()).flatMap(([, w]) => w)).toEqual([{ kind: 'held' }]);
    core.holdRule(id, false);

    // The project's folder is gone: only agents keeping project rules in their global file still have them.
    rmSync(root, { recursive: true });
    core.putConfig({ minConfidence: 0.4 }); // drops the kept plan
    expect(await why()).toEqual([[['codex'], [{ kind: 'missing', projects: [root] }]]]);
  });

  it('an earlier apply says which rules it put in and took out, and for which agents', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('a1', 'Name branches after the ticket');
    core.review('a1', { kind: 'accept' });
    const first = await core.apply();
    const rule = core.store.list().find((r) => r.text === 'Name branches after the ticket')!;
    expect(core.appliedRules(first.applyId)).toMatchObject({ added: [{ text: rule.text, rule: { id: rule.id }, agents: ['claude'] }], removed: [] });
    core.deleteRule(rule.id);
    const second = await core.apply();
    expect(core.applies()).toMatchObject([{ applyId: second.applyId, added: 0, removed: 1 }, { applyId: first.applyId, added: 1, removed: 0 }]);
    // Deleted since: given as written, without a rule.
    expect(core.appliedRules(second.applyId)).toMatchObject({ added: [], removed: [{ text: 'Name branches after the ticket', agents: ['claude'] }] });
    expect(core.appliedRules(first.applyId).added[0].rule).toBeUndefined();
    expect(() => core.appliedRules('nope')).toThrow('unknown apply');
  });

  it('a settings change to what an apply writes tells the app, so the not-applied count follows', () => {
    const events: string[] = [];
    core.on('event', (e: { type: string }) => events.push(e.type));
    core.putConfig({ ui: { theme: 'dark' } });
    expect(events).toEqual([]);
    core.putConfig({ agents: { codex: { rules: false } } });
    expect(events).toEqual(['candidates']);
  });

  it('a held rule stays in its playbook but comes out of the agents\' files, and is new again when sent', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    pending('h1', 'Write tests before the fix');
    core.review('h1', { kind: 'accept' });
    const id = core.store.list().find((r) => r.text === 'Write tests before the fix')!.id;
    // An apply that leaves a file it made with nothing in it takes the file away.
    const file = () => { try { return readFileSync(join(home.root(), 'claude', 'CLAUDE.md'), 'utf8'); } catch { return ''; } };
    await core.apply();
    expect(file()).toContain('Write tests before the fix');
    expect(core.holdRule(id, true).held).toBe(true);
    const listed = await core.applyRules();
    expect(listed.held.map((r) => r.id)).toEqual([id]);
    expect(listed.going.some((x) => x.rule.id === id)).toBe(false);
    expect(listed.removing.find((x) => x.rule?.id === id)?.agents).toEqual(['claude']);
    expect(core.playbooks().flatMap((p) => p.rules).find((r) => r.id === id)).toMatchObject({ held: true });
    await core.apply();
    expect(file()).not.toContain('Write tests before the fix');
    expect(core.store.list().some((r) => r.id === id)).toBe(true);
    core.holdRule(id, false);
    expect((await core.applyRules()).going.filter((x) => x.rule.id === id).map((x) => x.change)).toEqual(['new']);
    await core.apply();
    expect(file()).toContain('Write tests before the fix');
    expect(() => core.holdRule('nope', true)).toThrow('unknown rule');
  });

  it('apply writes what the rules say now, not a plan cached before a hand edit', async () => {
    mkdirSync(join(home.root(), 'claude'), { recursive: true });
    await core.applyPlan(); // cached
    pending('k1', 'Keep commits small');
    const rule = core.store.list().length; // a rule added behind Core's back, as a hand-edited playbook would be
    core.store.upsert({ id: 'hand', domain: 'workstyle', type: 'rule', scope: 'global', text: 'Name branches after the ticket', evidenceIds: [], confidence: 1, updatedAt: 'x' } as never);
    expect(core.store.list().length).toBe(rule + 1);
    await core.apply();
    expect(readFileSync(join(home.root(), 'claude', 'CLAUDE.md'), 'utf8')).toContain('Name branches after the ticket');
  });

  it('review comments are fetched by the hourly learning job, not the 10-minute scan', async () => {
    const gh: string[] = [];
    // Fetches only (a detection still running from another test may ask `gh auth status`).
    setExec(async (cmd, args) => (cmd === 'gh' && /^(api|search) /.test(args.join(' ')) && gh.push(args.join(' ')), { code: 1, stdout: '', stderr: 'gh auth login' }));
    try {
      core.putConfig({ github: { enabled: true, limit: 10 } });
      await core.scan();
      expect(gh).toEqual([]);
      await core.learn();
      expect(gh.length).toBeGreaterThan(0);
    } finally {
      resetExec();
    }
  });

  it('agent detection answers from what it found and checks again in the background, saying when that changed', async () => {
    let version = '2.0.0';
    setExec(async (cmd, args) => (cmd === 'claude' && args[0] === '--version' ? { code: 0, stdout: version, stderr: '' } : { code: 1, stdout: '', stderr: '' }));
    try {
      expect((await core.status()).agents.claude.version).toBe('2.0.0');
      version = '2.1.0';
      const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 61_000);
      // Other checks (gh's first answer) say so too: wait for the one that found the new version.
      const changed = new Promise((r) => core.on('event', (e: { type: string }) => void (e.type === 'agents' && core.status().then((st) => st.agents.claude.version === '2.1.0' && r(e)))));
      // Older than a minute: answered at once from what was found, and checked again meanwhile.
      expect((await core.status()).agents.claude.version).toBe('2.0.0');
      await changed;
      expect((await core.status()).agents.claude.version).toBe('2.1.0');
      clock.mockRestore();
    } finally {
      resetExec();
    }
  });

  it('a restarted service answers with the agents found last time while it looks for them again', async () => {
    const claude = (version: string) => async (cmd: string, args: string[]) => (cmd === 'claude' && args[0] === '--version' ? { code: 0, stdout: version, stderr: '' } : { code: 1, stdout: '', stderr: '' });
    const restart = () => new Core({ db, store: core.store, config: core.config, run: respond });
    try {
      setExec(claude('2.0.0'));
      await core.status();
      let answer = () => {};
      const slow = new Promise<void>((r) => (answer = r));
      setExec(async (cmd, args) => (await slow, claude('2.1.0')(cmd, args)));
      const again = restart();
      again.warmUp();
      expect((await again.status()).agents.claude.version).toBe('2.0.0');
      const changed = new Promise((r) => again.on('event', (e: { type: string }) => void (e.type === 'agents' && again.status().then((st) => st.agents.claude.version === '2.1.0' && r(e)))));
      answer();
      await changed;
      again.shutdown();
      // Saved by a version that knew fewer agents: looked for before answering.
      core.setSetting('agents:found', JSON.stringify({ claude: { installed: true, version: '1.0.0' } }));
      const updated = restart();
      updated.warmUp();
      expect((await updated.status()).agents.claude.version).toBe('2.1.0');
      updated.shutdown();
    } finally {
      resetExec();
    }
  });
});
