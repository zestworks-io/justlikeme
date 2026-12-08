import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig, mergeConfig, type Config } from '../src/config.js';
import { expireCandidates, listCandidates, rejectedTexts } from '../src/distill/extract.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { finishRun, monthStart, spentSince, startRun } from '../src/runs.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-cost-');
const NOW = new Date();
let db: Db;

const reading = (r: RunRequest) => r.prompt.startsWith("You are distilling one developer's");

/**
 * Every call costs a cent; the requests are kept to see which model each step asked for. Reading finds one habit, so
 * the steps after it (combining) call the model too.
 */
function recorder() {
  const calls: RunRequest[] = [];
  const found = '{"candidates":[{"domain":"release","type":"rule","scope":"global","text":"Write concise release notes","evidenceIds":["1"]}]}';
  const run = async (req: RunRequest): Promise<RunResult> => {
    calls.push(req);
    const text = reading(req) ? found : '{"candidates":[],"clusters":[],"related":[],"conflicts":[],"suggestions":[],"groups":[]}';
    return { ok: true, text, usage: { inputTokens: 10, outputTokens: 2, costUsd: 0.01 } };
  };
  return { calls, run };
}

function core(run: (req: RunRequest) => Promise<RunResult>, patch: Partial<Config> = {}) {
  const root = home.root();
  cpSync(join(__dirname, 'fixtures/claude'), join(root, 'claude'), { recursive: true });
  const config = { ...defaultConfig(), scan: { since: '2026-01-01' }, github: { enabled: false, limit: 0 }, ...patch };
  const c = new Core({ db, store: new PlaybookStore(db, join(root, 'jlm', 'playbooks')), config, run, clock: () => NOW });
  c.markOnboarded();
  return c;
}

beforeEach(() => {
  db = openDb(':memory:');
});

describe('the model that reads history', () => {
  it('is a cheaper one by default for Claude Code, while combining keeps the agent default', async () => {
    const { calls, run } = recorder();
    const c = core(run);
    expect(c.readModel()).toBe('sonnet');
    await c.scan();
    await c.distill();
    expect(calls.filter(reading).length).toBeGreaterThan(0);
    expect(calls.filter(reading).every((r) => r.model === 'sonnet')).toBe(true);
    expect(calls.filter((r) => !reading(r)).every((r) => r.model === undefined)).toBe(true);
  });

  it('one model set for everything is used for reading too; a reading model of its own wins', () => {
    expect(core(recorder().run, { model: 'opus' }).readModel()).toBe('opus');
    expect(core(recorder().run, { model: 'opus', extractModel: 'haiku' }).readModel()).toBe('haiku');
    expect(core(recorder().run, { agent: 'codex' }).readModel()).toBeUndefined();
  });

  it('null clears the reading model and the budget', () => {
    const c = mergeConfig({ ...defaultConfig(), extractModel: 'haiku', monthlyBudgetUsd: 5 }, { extractModel: null, monthlyBudgetUsd: null });
    expect(c.extractModel).toBeUndefined();
    expect(c.monthlyBudgetUsd).toBeUndefined();
  });
});

/** History for three reading batches (each about 60k characters; items over 4k are cut). */
function longHistory() {
  const ins = db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, '/p', ?, 'r', ?)");
  for (let i = 0; i < 40; i++) ins.run(`long-${i}`, `${i} `.repeat(2000), NOW.toISOString(), NOW.toISOString());
}

describe('monthly learning budget', () => {
  it('adds up this month, and leaves out runs that gave no cost', () => {
    finishRun(db, startRun(db, 'learn').id, { status: 'done', agentCalled: true, modelUsage: { calls: 2, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.25, byModel: {} } });
    finishRun(db, startRun(db, 'learn').id, { status: 'done', agentCalled: true, modelUsage: { calls: 1, inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, byModel: {} } });
    finishRun(db, startRun(db, 'learn').id, { status: 'done' });
    const s = spentSince(db, monthStart(NOW).toISOString());
    expect(s.usd).toBeCloseTo(0.25);
    expect(s.unpriced).toBe(1);
  });

  it('stops calling the model once used up; the run is not a failure, and the next one makes no call', async () => {
    const { calls, run } = recorder();
    const c = core(run, { monthlyBudgetUsd: 0.005 });
    longHistory();
    const d = await c.distill();
    // Two batches are read at once: both start with nothing spent; no call starts after that.
    expect(calls).toHaveLength(2);
    expect(d.budgetReached).toBe(true);
    expect(d.error).toBeUndefined();
    expect(c.spending()).toMatchObject({ budgetUsd: 0.005, over: true });
    expect(c.spending().usd).toBeCloseTo(0.02);

    const again = await c.distill();
    expect(calls).toHaveLength(2);
    expect(again.budgetReached).toBe(true);
    // A higher budget lets learning go on.
    c.config = { ...c.config, monthlyBudgetUsd: 10 };
    expect(c.spending().over).toBe(false);
  });

  it('no budget: no limit', async () => {
    const { calls, run } = recorder();
    const c = core(run);
    longHistory();
    const d = await c.distill();
    expect(d.budgetReached).toBeUndefined();
    expect(calls.filter(reading).length).toBe(3);
    expect(c.spending().over).toBe(false);
  });
});

const DAY = 86_400_000;
const iso = (daysAgo: number) => new Date(NOW.getTime() - daysAgo * DAY).toISOString();
function evidence(id: string, daysAgo: number) {
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', 'x', '/p', ?, 'r', ?)").run(id, iso(daysAgo), iso(daysAgo));
}
function suggestion(id: string, o: { created: number; ev: string[]; relatedTo?: string; status?: string; text?: string; updated?: number }) {
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, related_to)
     VALUES (?, 'testing', 'rule', 'global', ?, ?, 0.8, ?, ?, ?, ?)`,
  ).run(id, o.text ?? `text ${id}`, JSON.stringify(o.ev), o.status ?? 'pending', iso(o.created), iso(o.updated ?? o.created), o.relatedTo ?? null);
}
const status = (id: string) => (db.prepare('SELECT status FROM candidates WHERE id = ?').get(id) as { status: string }).status;

describe('suggestions left undecided leave the Inbox', () => {
  it('after the set days with nothing said since; one said again, or just found in old history, stays', () => {
    evidence('old', 60);
    evidence('recent', 3);
    suggestion('stale', { created: 45, ev: ['old'] });
    suggestion('said-again', { created: 45, ev: ['old', 'recent'] });
    suggestion('just-found', { created: 1, ev: ['old'] });
    suggestion('member', { created: 45, ev: ['old'], relatedTo: 'stale' });
    expect(expireCandidates(db, 30, NOW)).toBe(1);
    expect(status('stale')).toBe('expired');
    expect(status('member')).toBe('expired');
    expect(status('said-again')).toBe('pending');
    expect(status('just-found')).toBe('pending');
  });

  it('0 days: never', () => {
    evidence('old', 400);
    suggestion('stale', { created: 300, ev: ['old'] });
    expect(expireCandidates(db, 0, NOW)).toBe(0);
    expect(status('stale')).toBe('pending');
  });

  it('a learning run clears them, says so, and they are no longer listed', async () => {
    evidence('old', 60);
    suggestion('stale', { created: 45, ev: ['old'] });
    const c = core(recorder().run);
    const d = await c.distill();
    expect(d.expired).toBe(1);
    expect(listCandidates(db, 'pending').map((x) => x.id)).not.toContain('stale');
    expect(c.candidates().pending.concat(c.candidates().waiting).map((x) => x.id)).not.toContain('stale');
  });
});

describe('rejections shape what is suggested', () => {
  it('rejected texts, newest first and each once, go into the reading prompt', () => {
    suggestion('r1', { created: 10, ev: [], status: 'rejected', text: 'Use tabs', updated: 10 });
    suggestion('r2', { created: 5, ev: [], status: 'rejected', text: 'Always  squash\ncommits', updated: 2 });
    suggestion('r3', { created: 5, ev: [], status: 'rejected', text: 'Use tabs', updated: 8 });
    suggestion('p', { created: 1, ev: [], text: 'Pending one' });
    const texts = rejectedTexts(db);
    expect(texts).toEqual(['Always squash commits', 'Use tabs']);
    const prompt = buildExtractionPrompt({ evidence: [], context: {} }, [], [], texts);
    expect(prompt).toContain('rejected these suggestions before');
    expect(prompt).toContain('- Always squash commits');
    expect(prompt).not.toContain('Pending one');
    expect(buildExtractionPrompt({ evidence: [], context: {} }, [], [], [])).not.toContain('rejected these suggestions');
  });

  it('the reading calls of a run carry them', async () => {
    suggestion('r1', { created: 10, ev: [], status: 'rejected', text: 'Never write integration tests' });
    const { calls, run } = recorder();
    const c = core(run);
    await c.scan();
    await c.distill();
    const reads = calls.filter(reading);
    expect(reads.length).toBeGreaterThan(0);
    expect(reads.every((r) => r.prompt.includes('- Never write integration tests'))).toBe(true);
  });
});
