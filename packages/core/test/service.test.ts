/** Running on its own in the background: pausing, limits, quitting, undo in "decide for me", and the daily reminder. */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdirSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core, type CoreOptions } from '../src/core.js';
import { defaultConfig, loadConfig, type Config } from '../src/config.js';
import { listCandidates } from '../src/distill/extract.js';
import { getRun, INTERRUPTED, listRuns, settleLeftoverRuns, startRun } from '../src/runs.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-service-');
let db: Db;
let store: PlaybookStore;
let core: Core;
let now: Date;
let events: Record<string, unknown>[];
const ok: RunResult = { ok: true, text: '{"candidates":[]}', usage: { inputTokens: 10, outputTokens: 1, costUsd: 0.5 } };
const later = (h: number) => (now = new Date(now.getTime() + h * 3_600_000));
const notes = (kind: string) => events.filter((e) => e.type === 'notify' && e.kind === kind);

function make(config: Partial<Config> = {}, o: Partial<CoreOptions> = {}): Core {
  core?.shutdown();
  core = new Core({ db, store, config: { ...defaultConfig(), github: { enabled: false, limit: 0 }, ...config }, run: async () => ok, clock: () => now, ...o });
  (core as unknown as { retryDelayMs: number }).retryDelayMs = 1;
  events = [];
  core.on('event', (e) => events.push(e));
  return core;
}
const ev = (id: string, text: string, project = '/p') =>
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, ?, ?, 'r', 'x')").run(id, text, project, now.toISOString());
const rule = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 1, updatedAt: now.toISOString(), ...o });
const cand = (id: string, text: string) =>
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, 'workstyle', 'rule', 'global', ?, '["q1","q2","q3","q4"]', 0.7, 'pending', ?, ?)`,
  ).run(id, text, now.toISOString(), now.toISOString());
const file = () => readFileSync(join(home.root(), 'claude', 'CLAUDE.md'), 'utf8');

beforeEach(() => {
  now = new Date('2026-11-22T12:00:00Z');
  mkdirSync(join(home.root(), 'claude'), { recursive: true });
  db = openDb(':memory:');
  store = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
  make();
  core.setSetting('onboarded', '1');
});
afterEach(() => core.shutdown());

describe('learning on its own', () => {
  it('paused is the setting `learn`: kept after a restart, silent, and on again with Resume', async () => {
    make({}, { persistConfig: true });
    const job = (c: Core) => c.scheduler.status().find((j) => j.name === 'learn')!;
    core.switchJob('learn', false);
    expect(loadConfig().learn).toBe(false);
    expect(job(core)).toMatchObject({ paused: true, pauseReason: 'paused by user' });
    expect(job(core).pausedUntil).toBeUndefined();
    expect(events).toContainEqual({ type: 'counts' });
    expect(notes('paused')).toEqual([]);
    make(loadConfig(), { persistConfig: true });
    expect(job(core).paused).toBe(true);
    core.switchJob('learn', true);
    expect(job(core).paused).toBe(false);
    expect(loadConfig().learn).toBe(true);
    // The setting itself does the same.
    core.putConfig({ learn: false });
    expect(job(core).paused).toBe(true);
  });

  it('a usage limit is waited out after a restart too, and never turns the setting off', async () => {
    ev('e1', 'keep the release notes short');
    make({}, { run: async () => ({ ok: false, error: 'quota', message: 'limit reached' }) });
    await core.runJob('learn');
    expect(notes('paused')).toHaveLength(1);
    make();
    expect(core.config.learn).toBe(true);
    const job = core.scheduler.status().find((j) => j.name === 'learn')!;
    expect(job.paused).toBe(true);
    expect(Date.parse(job.pausedUntil!)).toBeGreaterThanOrEqual(now.getTime() + 5 * 3_600_000);
  });

  it('says once that the agent is signed out: at the second failure in a row', async () => {
    ev('e1', 'keep the release notes short');
    let answer: RunResult = { ok: false, error: 'not-logged-in', message: 'sign in first' };
    make({}, { run: async () => answer });
    for (const expected of [0, 1, 1]) {
      await core.learn();
      expect(notes('signed-out')).toHaveLength(expected);
    }
    expect(notes('signed-out')[0]).toMatchObject({ agent: core.config.agent, reason: expect.stringContaining('sign in first') });
    answer = ok; // signed in again: the count starts over
    await core.learn();
    ev('e2', 'and thank the users in them');
    answer = { ok: false, error: 'not-logged-in', message: 'sign in first' };
    await core.learn();
    expect(notes('signed-out')).toHaveLength(1);
  });

  it('is busy while learning started from setup goes on', async () => {
    ev('e1', 'keep the release notes short');
    let answer!: (r: RunResult) => void;
    make({}, { run: () => new Promise((r) => (answer = r)) });
    const first = core.distill();
    await vi.waitFor(() => expect(answer).toBeDefined());
    expect(await core.runJob('learn')).toEqual({ ok: false, reason: 'running' });
    expect((await core.learn()).output).toMatch(/learning was already running/);
    answer(ok);
    await first;
  });
});

describe('quitting during learning', () => {
  it('has saved what each call used, and waits for the run to say it was interrupted', async () => {
    ev('e1', `keep the release notes short ${'x'.repeat(3900)}`);
    for (let i = 2; i < 40; i++) ev(`e${i}`, `message ${i} ${String.fromCharCode(97 + (i % 26)).repeat(3900)}`);
    let calls = 0;
    const run = (req: RunRequest) => (++calls === 1 ? Promise.resolve(ok) : new Promise<RunResult>((r) => req.signal!.addEventListener('abort', () => r({ ok: false, error: 'cancelled', message: 'x' }))));
    make({}, { run });
    void core.learn();
    await vi.waitFor(() => expect(calls).toBeGreaterThan(1));
    // Nothing ended yet: the finished call is on the run already.
    await vi.waitFor(() => expect(listRuns(db, 1)[0]).toMatchObject({ status: 'running', agentCalled: true, modelUsage: { calls: 1, costUsd: 0.5 } }));
    core.shutdown();
    await core.settled(4000);
    expect(listRuns(db, 1)[0]).toMatchObject({ status: 'failed', error: expect.stringContaining(INTERRUPTED) });
    expect(listRuns(db, 1)[0]!.modelUsage!.costUsd).toBeCloseTo(0.5);
  });

  it('a run left as running by a service that was killed is marked interrupted at the next start', () => {
    const r = startRun(db, 'learn', { agent: 'claude' });
    settleLeftoverRuns(db);
    expect(getRun(db, r.id)).toMatchObject({ status: 'failed', error: INTERRUPTED });
  });

  it('does not wait longer than asked', async () => {
    ev('e1', 'keep the release notes short');
    make({}, { run: () => new Promise(() => {}) });
    void core.learn();
    await vi.waitFor(() => expect(core.learning().running).toBe(true));
    const t0 = Date.now();
    await core.settled(50);
    expect(Date.now() - t0).toBeLessThan(1000);
  });
});

describe('a scan that fails', () => {
  it('is said in the status until one goes well', async () => {
    const scanNow = vi.spyOn(core as unknown as { scanNow: () => Promise<unknown> }, 'scanNow').mockRejectedValueOnce(new Error('disk I/O error'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const r = await core.runJob('scan');
    expect(r).toMatchObject({ ok: true, run: { status: 'failed', error: 'disk I/O error' } });
    expect((await core.status()).lastScanError).toBe('disk I/O error');
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
    scanNow.mockRestore();
    await core.scan();
    expect((await core.status()).lastScanError).toBeUndefined();
  });

  it('settings that went back to their default are named until they are set again', async () => {
    make({}, { configProblem: ['inboxExpiryDays', 'agents.codex.learn'] });
    expect((await core.status()).configProblem).toEqual(['inboxExpiryDays', 'agents.codex.learn']);
    core.putConfig({ inboxExpiryDays: 30 });
    expect((await core.status()).configProblem).toEqual(['agents.codex.learn']);
  });
});

describe('undo in "decide for me"', () => {
  beforeEach(() => {
    for (const q of ['q1', 'q2', 'q3', 'q4']) ev(q, 'run the tests before committing, please');
    store.upsert(rule('old', 'Ask before pushing'));
  });
  const lastApply = () => core.applies()[0]!.applyId;

  it('holds back the rules that were new, and a later pass does not send them again', async () => {
    await core.apply();
    make({ review: 'auto' });
    cand('new', 'Run the tests before committing');
    await core.autoResolve();
    expect(file()).toContain('Run the tests before committing');
    const r = await core.undoApply(lastApply());
    expect(r).toEqual({ skipped: [], held: 1 });
    expect((await core.applyRules()).held.map((x) => x.id)).toEqual(['new']);
    await core.autoResolve();
    expect(file()).not.toContain('Run the tests before committing');
    expect(file()).toContain('Ask before pushing');
  });

  it('a rewording undone is not applied again by itself, until something else is to be sent or the user applies', async () => {
    await core.apply();
    make({ review: 'auto' });
    core.editRule('old', { text: 'Ask me before every push' });
    await core.autoResolve();
    expect(file()).toContain('Ask me before every push');
    expect(await core.undoApply(lastApply())).toEqual({ skipped: [], held: 0 });
    const run = await core.autoResolve();
    expect(run?.output).toMatch(/not applied: you undid the last apply/);
    expect(file()).toContain('Ask before pushing');
    store.upsert(rule('more', 'Keep commits small'));
    await core.autoResolve();
    expect(file()).toContain('Ask me before every push');
    // Undone once more (only the added rule was new), then asked for.
    expect(await core.undoApply(lastApply())).toEqual({ skipped: [], held: 1 });
    expect(file()).toContain('Ask before pushing');
    await core.autoResolve({ now: true });
    expect(file()).toContain('Ask me before every push');
  });

  it('changes nothing for someone who applies themselves', async () => {
    await core.apply();
    expect(await core.undoApply(lastApply())).toEqual({ skipped: [], held: 0 });
    expect((await core.applyRules()).going.map((g) => g.rule.id)).toEqual(['old']);
  });

  it('a pass that did nothing leaves no run in Activity, but one asked for does', async () => {
    await core.apply();
    make({ review: 'auto' });
    const r = await core.autoResolve();
    expect(r).toMatchObject({ status: 'done', output: expect.stringContaining('nothing new to apply') });
    expect(listRuns(db, 5, 'auto-review')).toEqual([]);
    await core.autoResolve({ now: true });
    expect(listRuns(db, 5, 'auto-review')).toHaveLength(1);
  });
});

describe('an agent whose file cannot be written', () => {
  it('does not have the rules: they stay not applied, and are not counted as not followed', async () => {
    const claude = join(home.root(), 'claude', 'CLAUDE.md');
    mkdirSync(join(home.root(), 'codex'), { recursive: true });
    writeFileSync(claude, Buffer.from([0x68, 0xff, 0xfe, 0x0a])); // not UTF-8
    store.upsert(rule('r1', 'Run the tests before committing'));
    core.putConfig({ agents: { codex: { learn: true, rules: true } } });
    const r = await core.apply();
    expect(r.failed).toEqual([{ target: claude, reason: 'not-utf8' }]);
    const applied = JSON.parse(db.prepare("SELECT value FROM settings WHERE key = 'rules:applied'").get()!.value as string) as Record<string, { agents: string[] }>;
    expect(applied.r1!.agents).toContain('codex');
    expect(applied.r1!.agents).not.toContain('claude-code');
    expect((await core.applyRules()).going.map((g) => [g.rule.id, g.agents, g.blocked])).toEqual([['r1', ['claude'], true]]);
    // Put right: it is applied there too.
    writeFileSync(claude, 'mine\n');
    core.putConfig({});
    await core.apply();
    expect((await core.applyRules()).going).toEqual([]);
  });

  it.skipIf(process.platform === 'win32')('a file that is a link on purpose is not counted: there is nothing to put right', async () => {
    const repo = join(realpathSync.native(home.root()), 'shop');
    mkdirSync(join(repo, '.git'), { recursive: true });
    writeFileSync(join(repo, 'notes.md'), 'mine\n');
    symlinkSync('notes.md', join(repo, 'CLAUDE.local.md'));
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at) VALUES ('s', 'claude-code', 'f', ?, '2026-11-01T00:00:00Z')").run(repo);
    store.upsert(rule('r1', 'Never tag by hand', { scope: `project:${repo}` }));
    expect((await core.applyPlan()).map((c) => c.error)).toContain('symlink');
    expect((await core.applyRules()).going.filter((g) => g.agents.includes('claude'))).toEqual([]);
  });

  it('nothing written at all marks nothing as applied', async () => {
    writeFileSync(join(home.root(), 'claude', 'CLAUDE.md'), Buffer.from([0xff]));
    store.upsert(rule('r1', 'Run the tests before committing'));
    core.putConfig({ agents: { claude: { learn: true, rules: true } } });
    const mine = await core.apply(['claude']);
    // The shared skill source is written with any agent: only the rules file is what counts.
    expect(mine.failed.map((f) => f.reason)).toContain('not-utf8');
    expect((await core.applyRules()).going.find((g) => g.rule.id === 'r1')?.agents).toContain('claude');
  });
});

describe('the daily reminder', () => {
  beforeEach(() => {
    for (const q of ['q1', 'q2', 'q3', 'q4']) ev(q, 'run the tests before committing, please');
    db.prepare("UPDATE evidence SET distilled_at = 'x'").run();
  });
  const learn = () => core.learn({ scheduled: true });

  it('comes once a day at most, for a decision it has not counted yet, and also after a restart', async () => {
    await learn();
    expect(notes('waiting')).toEqual([]);
    cand('c1', 'Run the tests before committing');
    await core.learn(); // run by hand: the user is there
    expect(notes('waiting')).toEqual([]);
    await learn();
    expect(notes('waiting')).toEqual([{ type: 'notify', kind: 'waiting', decisions: 1, unapplied: 0 }]);
    cand('c2', 'Keep commits small');
    later(4);
    await learn();
    expect(notes('waiting')).toHaveLength(1);
    make();
    later(20);
    await learn();
    expect(notes('waiting')).toEqual([{ type: 'notify', kind: 'waiting', decisions: 2, unapplied: 0 }]);
    // Nothing new since: quiet, however long they wait.
    later(48);
    await learn();
    expect(notes('waiting')).toHaveLength(1);
  });

  it('comes for a rule accepted over a day ago that no agent has yet', async () => {
    cand('c1', 'Run the tests before committing');
    core.review('c1', { kind: 'accept' });
    // Accepting dates the rule by the real clock.
    db.prepare("UPDATE candidates SET updated_at = ? WHERE id = 'c1'").run(now.toISOString());
    await learn();
    expect(notes('waiting')).toEqual([]);
    later(25);
    await learn();
    expect(notes('waiting')).toEqual([{ type: 'notify', kind: 'waiting', decisions: 0, unapplied: 1 }]);
  });

  it('is off with `remind`', async () => {
    make({ remind: false });
    cand('c1', 'Run the tests before committing');
    await learn();
    expect(notes('waiting')).toEqual([]);
  });
});

describe('an editor that opened before something changed', () => {
  const rules = () => store.list('workstyle').map((r) => r.text).sort();
  beforeEach(() => {
    store.upsert(rule('a', 'Ask before pushing'));
    store.upsert(rule('b', 'Keep commits small'));
  });

  it('a section keeps rules added meanwhile, removes the ones taken out, and does not write over a changed one', () => {
    const was = { a: 'Ask before pushing', b: 'Keep commits small' };
    store.upsert(rule('c', 'Run the tests first'));
    core.putSection('workstyle', 'rule', [{ id: 'a', text: 'Ask me before pushing', scope: 'global' }], { seen: ['a', 'b'], was });
    expect(rules()).toEqual(['Ask me before pushing', 'Run the tests first']);
    const again = () => core.putSection('workstyle', 'rule', [{ id: 'a', text: 'Always ask', scope: 'global' }], { seen: ['a'], was });
    expect(again).toThrow(expect.objectContaining({ status: 409 }));
    expect(rules()).toEqual(['Ask me before pushing', 'Run the tests first']);
    // Deleted meanwhile: editing it would bring it back.
    core.deleteRule('a');
    expect(again).toThrow(expect.objectContaining({ status: 409 }));
    // Without them, the list is the section.
    core.putSection('workstyle', 'rule', [{ text: 'Only this', scope: 'global' }]);
    expect(rules()).toEqual(['Only this']);
  });

  it('a whole playbook is saved in one step, only over the text it was opened with; a rule taken out is not learned again', () => {
    const md = core.playbooks().find((p) => p.id === 'workstyle')!.markdown;
    const less = md.split('\n').filter((l) => !l.includes('Keep commits small')).join('\n');
    core.editRule('a', { text: 'Ask me before pushing' });
    expect(() => core.putPlaybook('workstyle', less, md)).toThrow(expect.objectContaining({ status: 409, message: expect.stringContaining('changed since you opened it') }));
    expect(rules()).toEqual(['Ask me before pushing', 'Keep commits small']);
    const fresh = core.playbooks().find((p) => p.id === 'workstyle')!.markdown;
    core.putPlaybook('workstyle', fresh.split('\n').filter((l) => !l.includes('Keep commits small')).join('\n'), fresh);
    expect(rules()).toEqual(['Ask me before pushing']);
    expect(listCandidates(db, 'rejected').map((c) => c.text)).toEqual(['Keep commits small']);
  });

  it('a suggestion decided meanwhile is said to be, never accepted twice', () => {
    for (const q of ['q1', 'q2', 'q3', 'q4']) ev(q, 'run the tests');
    cand('c1', 'Run the tests before committing');
    core.review('c1', { kind: 'reject' });
    for (const action of [{ kind: 'accept' }, { kind: 'edit', text: 'x' }, { kind: 'attach', ruleId: 'a' }] as const)
      expect(() => core.review('c1', action)).toThrow(expect.objectContaining({ status: 409, message: 'already decided' }));
    expect(rules()).toEqual(['Ask before pushing', 'Keep commits small']);
  });
});
