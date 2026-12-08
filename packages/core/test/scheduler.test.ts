import { describe, it, expect } from 'vitest';
import { Scheduler } from '../src/scheduler.js';
import type { RunRecord } from '../src/runs.js';

const done = (): RunRecord => ({ id: 'r', task: 't', startedAt: '', status: 'done', playbookVersions: {} });

function setup(start: Date, opts: { catchUp?: boolean } = {}) {
  let now = start;
  const s = new Scheduler(() => now, { catchUp: opts.catchUp ?? true, lastTick: start });
  const fired: Date[] = [];
  return {
    s,
    fired,
    at: (d: Date) => (now = d),
    job: (fn: () => Promise<RunRecord> = async () => done()) =>
      s.add('daily', '0 9 * * 1-5', async () => {
        fired.push(now);
        return fn();
      }),
  };
}

describe('Scheduler', () => {
  it('fires at 09:00 on a weekday and not on Saturday', async () => {
    const t = setup(new Date(2026, 10, 23, 8, 59)); // Mon
    t.job();
    t.at(new Date(2026, 10, 23, 9, 0));
    await t.s.tick();
    expect(t.fired).toHaveLength(1);
    t.at(new Date(2026, 10, 23, 9, 1));
    await t.s.tick();
    expect(t.fired).toHaveLength(1);

    const sat = setup(new Date(2026, 10, 28, 8, 59));
    sat.job();
    sat.at(new Date(2026, 10, 28, 9, 0));
    await sat.s.tick();
    expect(sat.fired).toHaveLength(0);
  });

  it('runs a missed job once after the computer slept, when catch-up is on', async () => {
    const t = setup(new Date(2026, 10, 23, 2, 0));
    t.job();
    t.at(new Date(2026, 10, 23, 12, 0)); // woke 10 h later
    await t.s.tick();
    expect(t.fired).toHaveLength(1);
    await t.s.tick();
    expect(t.fired).toHaveLength(1);
  });

  it('skips missed jobs when catch-up is off', async () => {
    const t = setup(new Date(2026, 10, 23, 2, 0), { catchUp: false });
    t.job();
    t.at(new Date(2026, 10, 23, 12, 0));
    await t.s.tick();
    expect(t.fired).toHaveLength(0);
  });

  it('runs every scheduled time, with no daily limit', async () => {
    let now = new Date(2026, 10, 23, 0, 0);
    const s = new Scheduler(() => now, { catchUp: true, lastTick: now });
    let n = 0;
    s.add('scan', '* * * * *', async () => (n++, done()));
    for (let i = 1; i <= 8; i++) {
      now = new Date(2026, 10, 23, 0, i);
      await s.tick();
    }
    expect(n).toBe(8);
  });

  it('runNow respects pause, not how often it ran', async () => {
    const t = setup(new Date(2026, 10, 23, 8, 0));
    t.job();
    expect((await t.s.runNow('daily')).ok).toBe(true);
    expect((await t.s.runNow('daily')).ok).toBe(true);
    t.s.pause('daily', 'quota');
    expect(await t.s.runNow('daily')).toEqual({ ok: false, reason: 'paused' });
  });

  it('pauses a job and notifies when a run hits the quota', async () => {
    const t = setup(new Date(2026, 10, 23, 8, 59));
    const notes: unknown[] = [];
    t.s.on('notify', (n) => notes.push(n));
    t.job(async () => ({ ...done(), status: 'failed', error: 'quota: limit hit' }));
    t.at(new Date(2026, 10, 23, 9, 0));
    await t.s.tick();
    expect(t.s.status().find((j) => j.name === 'daily')).toMatchObject({ paused: true, pauseReason: 'quota: limit hit' });
    expect(notes.filter((n) => (n as { kind: string }).kind === 'paused')).toEqual([{ kind: 'paused', job: 'daily', reason: 'quota: limit hit' }]);
    expect(notes.some((n) => (n as { kind: string }).kind === 'run')).toBe(true);
    t.at(new Date(2026, 10, 24, 9, 0));
    await t.s.tick();
    expect(t.fired).toHaveLength(1);
    t.s.resume('daily');
    t.at(new Date(2026, 10, 25, 9, 0));
    await t.s.tick();
    expect(t.fired).toHaveLength(2);
  });
});
