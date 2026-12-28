/** Leaving a project out takes effect at once: nothing of it that is not sent yet is sent, and a running scan stores none. */
import { describe, it, expect, beforeEach } from 'vitest';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { batches } from '../src/distill/batch.js';
import { dedupe } from '../src/distill/dedupe.js';
import { extract, learnFailures, settleFailures } from '../src/distill/extract.js';
import { stillThere } from '../src/evidence.js';
import { addExclusion, scan } from '../src/indexer.js';
import { projectOf } from '../src/projects.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import { claudeCodeSource } from '../src/sources/claude-code.js';
import type { Source } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-out-');
let db: Db;
let prompts: string[];
const ok: RunResult = { ok: true, text: '{"candidates":[],"clusters":[]}', usage: {} };
const crash: RunResult = { ok: false, error: 'failed', message: 'crashed' };
const NOW = new Date('2026-11-22T12:00:00Z');
const opts = { now: NOW, retryDelayMs: 1 };

/** A runner answering `answers` in turn (the last one from then on), after `during` ran for that call. */
const runner = (answers: RunResult[], during: Record<number, () => void> = {}) => async (req: RunRequest): Promise<RunResult> => {
  prompts.push(req.prompt);
  during[prompts.length]?.();
  return answers[Math.min(prompts.length, answers.length) - 1]!;
};
function ev(id: string, text: string, project: string) {
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES (?, 'prompt', ?, ?, '2026-11-20T00:00:00Z', 'r', 'x')").run(id, text, project);
}
const leaveOut = () => addExclusion(db, 'project', '/p/secret');
const marks = () => (db.prepare('SELECT distilled_at AS at FROM evidence ORDER BY id').all() as { at: string | null }[]).map((r) => r.at);

beforeEach(() => {
  db = openDb(':memory:');
  prompts = [];
});

describe('reading messages', () => {
  const only = () => batches(db, { since: '2026-01-01' })[0]!;

  it('a batch waiting its turn is sent without them, and not at all when nothing is left', async () => {
    ev('a', 'the open message', '/p/open');
    ev('b', 'the secret message', '/p/secret');
    const mixed = only();
    leaveOut();
    expect(await extract(db, mixed, 'claude', runner([ok]), opts)).toMatchObject({ candidates: [] });
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).toContain('the open message');
    expect(prompts[0]).not.toContain('the secret message');

    const gone = { ...mixed, evidence: mixed.evidence.filter((e) => e.id === 'b') };
    const r = await extract(db, gone, 'claude', runner([ok]), opts);
    expect(r).toEqual({ candidates: [], dropped: 0, gone: true });
    expect(prompts).toHaveLength(1);
  });

  it('a retry leaves out what went during the first try', async () => {
    ev('a', 'the open message', '/p/open');
    ev('b', 'the secret message', '/p/secret');
    const r = await extract(db, only(), 'claude', runner([crash, ok], { 1: leaveOut }), opts);
    expect(r.error).toBeUndefined();
    expect(prompts[0]).toContain('the secret message');
    expect(prompts[1]).toContain('the open message');
    expect(prompts[1]).not.toContain('the secret message');
  });

  it('a retry with nothing left is no failure and no call', async () => {
    ev('b', 'the secret message', '/p/secret');
    const r = await extract(db, only(), 'claude', runner([crash], { 1: leaveOut }), opts);
    expect(r).toEqual({ candidates: [], dropped: 0, gone: true });
    expect(prompts).toHaveLength(1);
  });

  it('a failing batch split in two sends none of them, and sets none aside', async () => {
    for (const id of ['a', 'b']) ev(id, `the open message ${id}`, '/p/open');
    for (const id of ['c', 'd']) ev(id, `the secret message ${id}`, '/p/secret');
    const failed = [{ batch: only(), error: { error: 'failed' as const, message: 'crashed' } }];
    // Left out during the first half's call: the second half is all of it.
    const s = await settleFailures(db, failed, false, 'claude', runner([ok], { 1: leaveOut }), opts);
    expect(prompts).toHaveLength(1);
    expect(prompts[0]).not.toContain('the secret message');
    expect(s).toEqual({ learned: 2, candidates: 0, dropped: 0, quarantined: 0 });
    expect(marks()).toEqual([NOW.toISOString(), NOW.toISOString()]);
    expect(learnFailures(db)).toEqual({});
  });

  it('a batch that failed and then went is not counted against anything', async () => {
    ev('b', 'the secret message', '/p/secret');
    const failed = [{ batch: only(), error: { error: 'failed' as const, message: 'crashed' } }];
    leaveOut();
    expect(await settleFailures(db, failed, false, 'claude', runner([ok]), opts)).toEqual({ learned: 0, candidates: 0, dropped: 0, quarantined: 0 });
    expect(prompts).toEqual([]);
    expect(learnFailures(db)).toEqual({});
  });

  it('a message said again elsewhere is still sent when its first saying goes', () => {
    ev('a', 'run the tests first', '/p/secret');
    ev('b', 'Run the tests  first', '/p/open');
    ev('c', 'run the tests first', '/p/open');
    const b = only();
    expect(b.dupOf).toEqual({ b: 'a', c: 'a' });
    leaveOut();
    expect(stillThere(db, b)).toMatchObject({ evidence: [{ id: 'b' }, { id: 'c' }], dupOf: { c: 'b' } });
  });
});

describe('combining suggestions', () => {
  function cand(id: string, text: string, evidence: string, domain: string) {
    db.prepare("INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, 'rule', 'global', ?, ?, 0.5, 'pending', 'x', 'x')").run(id, domain, text, JSON.stringify([evidence]));
  }

  it('does not send one forgotten since the pass began, in an area nor across them', async () => {
    ev('o', 'open', '/p/open');
    ev('s', 'secret', '/p/secret');
    // So much is new that the area takes several prompts, one after the other.
    for (let i = 0; i < 200; i++) cand(`o${String(i).padStart(3, '0')}`, `Open habit number ${i} about ${i * 7}`, 'o', 'release');
    for (let i = 0; i < 200; i++) cand(`s${String(i).padStart(3, '0')}`, `Secret habit number ${i} about ${i * 7}`, 's', 'release');
    cand('z', 'A habit of another area', 'o', 'design');
    await dedupe(db, 'claude', runner([ok], { 1: leaveOut }), { now: NOW });
    expect(prompts.length).toBeGreaterThan(2);
    expect(prompts[0]).toContain('Secret habit');
    for (const p of prompts.slice(1)) expect(p).not.toContain('Secret habit');
    expect(prompts.at(-1)).toContain('from every area');
  });

  it('asks nothing when fewer than two are left', async () => {
    ev('o', 'open', '/p/open');
    ev('s', 'secret', '/p/secret');
    for (let i = 0; i < 400; i++) cand(`s${String(i).padStart(3, '0')}`, `Secret habit number ${i} about ${i * 7}`, 's', 'release');
    await dedupe(db, 'claude', runner([ok], { 1: leaveOut }), { now: NOW, domains: ['release'] });
    expect(prompts).toHaveLength(1);
  });
});

describe('a running scan', () => {
  /** Claude Code's fixture session and one of another project, with `before` called as each file is about to be read. */
  function source(before: (n: number) => void): Source {
    const dir = join(mkdtempSync(join(tmpdir(), 'jlm-out-src-')), 'claude');
    cpSync(join(__dirname, 'fixtures/claude'), dir, { recursive: true });
    mkdirSync(join(dir, 'projects', 'z-open'));
    const said = { type: 'user', uuid: 'z1', sessionId: 'z1', cwd: '/p/open', timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: 'run the tests first' } };
    writeFileSync(join(dir, 'projects', 'z-open', 'z1.jsonl'), `${JSON.stringify(said)}\n`);
    let n = 0;
    return { ...claudeCodeSource, files: () => claudeCodeSource.files(dir), resume: (...a) => (before(++n), claudeCodeSource.resume!(...a)) };
  }
  const projects = () => (db.prepare('SELECT DISTINCT project FROM evidence').all() as { project: string }[]).map((r) => r.project);

  it('stores nothing of a project left out after it began', async () => {
    await scan(db, { sources: [source(() => {})] });
    const all = projects();
    expect(all.sort()).toEqual(['/Users/me/proj-a', '/p/open']);
    db = openDb(':memory:');
    await scan(db, { sources: [source((n) => n === 1 && addExclusion(db, 'project', '/Users/me/proj-a'))] });
    expect(projects()).toEqual(['/p/open']);
  });

  it('goes on past a session that cannot be stored, says so, and tries it again', async () => {
    const src = source(() => {});
    db.exec("CREATE TRIGGER full BEFORE INSERT ON evidence WHEN NEW.project = '/Users/me/proj-a' BEGIN SELECT RAISE(ABORT, 'disk full'); END");
    const r = await scan(db, { sources: [src] });
    expect(r.storeError).toMatch(/disk full/);
    expect(r.newSessions).toBeGreaterThan(0);
    db.exec('DROP TRIGGER full');
    const again = await scan(db, { sources: [src] });
    expect(again.storeError).toBeUndefined();
    expect(projects()).toContain('/Users/me/proj-a');
  });

  it('sees a folder that has become a repo since the last scan', async () => {
    const dir = join(realpathSync.native(home.root()), 'app'); // long names on Windows, as projects are stored
    mkdirSync(join(dir, 'sub'), { recursive: true });
    const core = new Core({ db, store: new PlaybookStore(db, join(home.root(), 'books')), config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, run: async () => ok });
    await core.scan();
    expect(projectOf(join(dir, 'sub')).root).toBe(join(dir, 'sub'));
    mkdirSync(join(dir, '.git'));
    writeFileSync(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n');
    writeFileSync(join(dir, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:acme/app.git\n');
    await core.scan();
    expect(projectOf(join(dir, 'sub'))).toEqual({ root: dir, github: 'acme/app' });
    core.shutdown();
  });
});
