import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { listRuns, runSummary, type RunRecord } from '../src/runs.js';
import { useTempHome } from './helpers/home.js';

useTempHome('jlm-runlist-');
let db: Db;

const put = (r: Partial<RunRecord> & { id: string; task: string; startedAt: string; status: RunRecord['status'] }) =>
  db.prepare('INSERT INTO runs (id, task, started_at, status, record) VALUES (?, ?, ?, ?, ?)').run(r.id, r.task, r.startedAt, r.status, JSON.stringify({ playbookVersions: {}, ...r }));

beforeEach(() => {
  db = openDb(':memory:');
  put({ id: 'q1', task: 'learn', startedAt: '2026-11-28T08:15:00Z', status: 'done' });
  put({ id: 'q2', task: 'learn', startedAt: '2026-11-28T09:15:00Z', status: 'done', agentCalled: false });
  put({ id: 'l1', task: 'learn', startedAt: '2026-11-28T10:15:00Z', status: 'done', agentCalled: true, modelUsage: { calls: 2, inputTokens: 10, outputTokens: 5, costUsd: 0.04 } as never });
  put({ id: 'm1', task: 'learn', startedAt: '2026-11-28T10:30:00Z', status: 'done', manual: true });
  put({ id: 'f1', task: 'daily', startedAt: '2026-11-27T09:00:00Z', status: 'failed', error: 'boom' });
  put({ id: 'c1', task: 'scan', startedAt: '2026-11-20T09:00:00Z', status: 'done', output: 'weekly digest', usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.5 } });
});

describe('listing runs', () => {
  it('hides learning checks that did not need the model (not ones the user started), and keeps failures only on ask', () => {
    expect(listRuns(db).map((r) => r.id)).toEqual(['m1', 'l1', 'q2', 'q1', 'f1', 'c1']);
    expect(listRuns(db, 50, undefined, { hideQuiet: true }).map((r) => r.id)).toEqual(['m1', 'l1', 'f1', 'c1']);
    expect(listRuns(db, 50, undefined, { failed: true }).map((r) => r.id)).toEqual(['f1']);
  });

  it('pages back from a start time, within a task', () => {
    expect(listRuns(db, 2, undefined, { before: '2026-11-28T10:15:00Z' }).map((r) => r.id)).toEqual(['q2', 'q1']);
    expect(listRuns(db, 50, 'learn', { before: '2026-11-28T09:00:00Z' }).map((r) => r.id)).toEqual(['q1']);
    expect(listRuns(db, 50, 'sc*').map((r) => r.id)).toEqual(['c1']);
  });

  it('finds runs by the words in what they worked on and said, every word, % taken as typed', () => {
    put({ id: 'p1', task: 'daily', startedAt: '2026-11-28T11:00:00Z', status: 'done', output: 'Offline sync for keepic' });
    expect(listRuns(db, 50, undefined, { q: 'KEEPIC' }).map((r) => r.id)).toEqual(['p1']);
    expect(listRuns(db, 50, undefined, { q: 'offline keepic' }).map((r) => r.id)).toEqual(['p1']);
    expect(listRuns(db, 50, undefined, { q: 'offline boom' })).toEqual([]);
    expect(listRuns(db, 50, undefined, { q: 'boom' }).map((r) => r.id)).toEqual(['f1']);
    expect(listRuns(db, 50, undefined, { q: 'digest' }).map((r) => r.id)).toEqual(['c1']);
    expect(listRuns(db, 50, undefined, { q: '%' })).toEqual([]);
    expect(listRuns(db, 50, 'learn', { q: 'boom' })).toEqual([]);
  });

  it('sums what ran since a time, and lists every task with runs', () => {
    const s = runSummary(db, '2026-11-25T00:00:00Z');
    expect(s).toMatchObject({ runs: 5, failed: 1, quiet: 2 });
    expect(s.tokens).toBe(15);
    expect(s.tasks).toEqual([{ task: 'learn' }, { task: 'daily' }, { task: 'scan' }]);
    expect(runSummary(db, '2026-12-01T00:00:00Z')).toMatchObject({ runs: 0, failed: 0, quiet: 0 });
    expect(runSummary(db, '2026-12-01T00:00:00Z').tokens).toBe(0);
    expect(runSummary(db, '2026-11-01T00:00:00Z').tokens).toBe(135);
  });

  it('counts the new rules found per local day', () => {
    const at = new Date(2026, 10, 20, 23, 30).toISOString();
    const learned = { new: [{ id: 'a' }, { id: 'b' }], more: [], clashes: [], playbooks: [] };
    db.prepare('INSERT INTO runs (id, task, status, started_at, record) VALUES (?, ?, ?, ?, ?)').run('day', 'learn', 'done', at, JSON.stringify({ id: 'day', task: 'learn', status: 'done', startedAt: at, learned }));
    expect(runSummary(db, '2026-01-01T00:00:00Z').found).toEqual({ '2026-11-20': 2 });
  });
});
