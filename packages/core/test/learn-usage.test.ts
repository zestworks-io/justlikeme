import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { meter } from '../src/runner/meter.js';
import { NEXT_STEP } from '../src/runner/problem.js';
import { listRuns } from '../src/runs.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-usage-');
const NOW = new Date('2026-11-22T12:00:00Z');
let db: Db;

/** Answers like Claude Code: each call used sonnet, and a little haiku. */
const claudeLike = async (_req: RunRequest): Promise<RunResult> => ({
  ok: true,
  text: '{"candidates":[],"clusters":[],"related":[],"conflicts":[]}',
  usage: {
    inputTokens: 1000,
    outputTokens: 200,
    costUsd: 0.01,
    byModel: {
      'claude-sonnet-5-5': { inputTokens: 1000, outputTokens: 200, cacheReadTokens: 300, cacheWriteTokens: 50, costUsd: 0.009 },
      'claude-haiku-5-5': { inputTokens: 40, outputTokens: 10, costUsd: 0.001 },
    },
  },
});

function core(run = claudeLike) {
  const root = home.root();
  cpSync(join(__dirname, 'fixtures/claude'), join(root, 'claude'), { recursive: true });
  const config = { ...defaultConfig(), scan: { since: '2026-01-01' }, github: { enabled: false, limit: 0 } };
  return new Core({ db, store: new PlaybookStore(db, join(root, 'jlm', 'playbooks')), config, run, clock: () => NOW });
}

beforeEach(() => {
  db = openDb(':memory:');
});

describe('meter', () => {
  it('adds up calls and tokens per model, with the cost from each call', async () => {
    const m = meter(claudeLike);
    await m.run({ agent: 'claude', prompt: 'a' } as RunRequest);
    await m.run({ agent: 'claude', prompt: 'b' } as RunRequest);
    const u = m.usage();
    expect(u.calls).toBe(2);
    expect(u.costUsd).toBeCloseTo(0.02);
    expect(u.byModel['claude-sonnet-5-5']).toMatchObject({ calls: 2, inputTokens: 2000, outputTokens: 400, cacheReadTokens: 600, cacheWriteTokens: 100 });
    expect(u.byModel['claude-haiku-5-5']).toMatchObject({ calls: 2, inputTokens: 80, outputTokens: 20 });
  });

  it('adds what a failed call cost, so it counts toward the budget', async () => {
    const m = meter(async () => ({ ok: false, error: 'failed', message: 'x', usage: { inputTokens: 7, outputTokens: 2, costUsd: 0.42 } }));
    await m.run({ agent: 'claude', prompt: 'a', model: 'sonnet' } as RunRequest);
    expect(m.usage()).toMatchObject({ calls: 1, inputTokens: 7, costUsd: 0.42, byModel: { sonnet: { calls: 1, outputTokens: 2 } } });
  });

  it('files an agent without per-model figures under the requested model, and counts a failed call', async () => {
    let fail = false;
    const m = meter(async () => (fail ? { ok: false, error: 'failed', message: 'x' } : { ok: true, text: '', usage: { inputTokens: 5, outputTokens: 1 } }));
    await m.run({ agent: 'codex', prompt: 'a', model: 'gpt-x' } as RunRequest);
    fail = true;
    await m.run({ agent: 'codex', prompt: 'b' } as RunRequest);
    const u = m.usage();
    expect(u.calls).toBe(2);
    expect(u.costUsd).toBeUndefined();
    expect(u.byModel['gpt-x']).toMatchObject({ calls: 1, inputTokens: 5, outputTokens: 1 });
    expect(u.byModel['codex default']).toMatchObject({ calls: 1, inputTokens: 0 });
  });
});

describe('what a learning run records', () => {
  it('a learning run records what it used; one with nothing to learn records no call', async () => {
    const c = core();
    c.markOnboarded();
    const first = await c.learn();
    expect(first.agentCalled).toBe(true);
    expect(first.modelUsage!.calls).toBeGreaterThan(0);
    expect(Object.keys(first.modelUsage!.byModel)).toEqual(['claude-sonnet-5-5', 'claude-haiku-5-5']);
    const second = await c.learn();
    expect(second.agentCalled).toBe(false);
    expect(second.modelUsage).toBeUndefined();
  });
});

describe('rebuild from scratch', () => {
  it('estimates, then forgets pending suggestions, keeps decisions, and relearns everything in range', async () => {
    const c = core();
    c.markOnboarded();
    await c.learn();
    const est = c.rebuildEstimate();
    expect(est.messages).toBeGreaterThan(0);
    expect(est.modelCalls).toBeGreaterThan(0);
    const ins = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, 'release', 'rule', 'global', ?, '[]', 0.5, ?, 't', 't')`,
    );
    ins.run('p', 'pending one', 'pending');
    ins.run('r', 'rejected one', 'rejected');
    ins.run('a', 'accepted one', 'accepted');
    db.prepare("INSERT INTO settings (key, value) VALUES ('dedupe:v3:release', '[]')").run();
    // A message set aside after failing is tried again, with its count forgotten.
    const someId = (db.prepare("SELECT id FROM evidence WHERE kind = 'prompt' LIMIT 1").get() as { id: string }).id;
    db.prepare("INSERT INTO settings (key, value) VALUES ('learn:failures', ?)").run(JSON.stringify({ [someId]: { n: 2, error: 'failed: x', at: NOW.toISOString(), skipped: true } }));
    const r = await c.rebuildLearning();
    expect(r.ok).toBe(true);
    expect(db.prepare("SELECT value FROM settings WHERE key = 'learn:failures'").get()).toBeUndefined();
    const left = db.prepare('SELECT id FROM candidates ORDER BY id').all() as { id: string }[];
    expect(left.map((x) => x.id)).toEqual(['a', 'r']);
    // Everything in range was read again by the new run.
    expect(listRuns(db).find((x) => x.task === 'learn' && x.agentCalled)!.modelUsage!.calls).toBeGreaterThan(0);
    expect(db.prepare("SELECT COUNT(*) AS n FROM evidence WHERE distilled_at IS NULL AND kind = 'prompt'").get()).toEqual({ n: 0 });
  });
});

describe('rebuild refused', () => {
  it('while learning is paused, forgets nothing: the suggestions and what was learned stay as they were', async () => {
    const c = core();
    c.markOnboarded();
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES ('p', 'release', 'rule', 'global', 'pending one', '[]', 0.5, 'pending', 't', 't')`,
    ).run();
    c.scheduler.setPaused('learn', true);
    db.prepare("UPDATE evidence SET distilled_at = 'x'").run();
    expect(await c.rebuildLearning()).toEqual({ ok: false, reason: 'paused' });
    expect(db.prepare("SELECT id FROM candidates WHERE status = 'pending'").all()).toEqual([{ id: 'p' }]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE distilled_at IS NULL').get()).toEqual({ n: 0 });
  });
});

describe('a failed learning run as the app shows it', () => {
  it('says what to do next, in the list and opened, and keeps the error as it was', async () => {
    const c = core(async () => ({ ok: false, error: 'not-logged-in', message: 'Please run /login' }));
    c.markOnboarded();
    await c.scan();
    await c.distill();
    const problem = { kind: 'not-logged-in', message: 'Please run /login', next: NEXT_STEP['not-logged-in'] };
    const [run] = c.runs(1);
    expect(run).toMatchObject({ status: 'failed', error: 'not-logged-in: Please run /login', problem });
    expect(c.getRun(run!.id)).toMatchObject({ problem });
    // It is worked out when shown, so runs from before have it too: nothing more is stored.
    expect(listRuns(db, 1)[0]).not.toHaveProperty('problem');
  });
});
