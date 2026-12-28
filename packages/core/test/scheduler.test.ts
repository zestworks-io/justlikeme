import { describe, it, expect, vi } from 'vitest';
import { Scheduler } from '../src/scheduler.js';
import type { RunRecord } from '../src/runs.js';

const done = (): RunRecord => ({ id: 'r', task: 't', startedAt: '', status: 'done' });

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
    t.s.setPaused('daily', true);
    expect(await t.s.runNow('daily')).toEqual({ ok: false, reason: 'paused' });
  });

  const paused = (notes: unknown[]) => notes.filter((n) => (n as { kind: string }).kind === 'paused');
  const daily = (s: Scheduler) => s.status().find((j) => j.name === 'daily')!;

  it('a usage limit pauses a job until its first scheduled time at least 5 hours later, and says so once', async () => {
    let now = new Date(2026, 10, 23, 8, 14);
    const saved: unknown[] = [];
    const s = new Scheduler(() => now, { catchUp: true, lastTick: now, onLimit: (_job, l) => saved.push(l) });
    const notes: unknown[] = [];
    s.on('notify', (n) => notes.push(n));
    let limited = true;
    const ran: number[] = [];
    s.add('daily', '15 * * * *', async () => (ran.push(now.getHours()), { ...done(), agentCalled: true, ...(limited ? { status: 'failed' as const, error: 'quota: limit hit' } : {}) }));
    const hour = async (h: number) => ((now = new Date(2026, 10, 23, h, 15)), await s.tick());
    await hour(8);
    const until = new Date(2026, 10, 23, 13, 15).toISOString();
    expect(daily(s)).toMatchObject({ paused: true, pauseReason: 'quota: limit hit', pausedUntil: until, next: until });
    expect(paused(notes)).toEqual([{ kind: 'paused', job: 'daily', reason: 'quota: limit hit', until }]);
    for (const h of [9, 10, 11, 12]) await hour(h);
    expect(ran).toEqual([8]);
    // Still limited: it waits again, and nothing is said twice.
    await hour(13);
    expect(ran).toEqual([8, 13]);
    expect(daily(s).pausedUntil).toBe(new Date(2026, 10, 23, 18, 15).toISOString());
    expect(paused(notes)).toHaveLength(1);
    limited = false;
    await hour(18);
    await hour(19);
    expect(ran).toEqual([8, 13, 18, 19]);
    expect(daily(s)).toMatchObject({ paused: false, pauseReason: undefined });
    expect(saved.at(-1)).toBeUndefined();
    // Over: the next limit is news again.
    limited = true;
    await hour(20);
    expect(paused(notes)).toHaveLength(2);
  });

  it('a usage limit does not stop someone asking for a run now, and resuming ends the wait', async () => {
    const t = setup(new Date(2026, 10, 23, 9, 0));
    let error: string | undefined = 'quota: limit hit';
    t.job(async () => ({ ...done(), agentCalled: true, error }));
    await t.s.runNow('daily');
    expect(t.s.blocked('daily')).toBe('paused');
    expect((await t.s.runNow('daily')).ok).toBe(true);
    t.s.resume('daily');
    expect(t.s.blocked('daily')).toBeUndefined();
    error = undefined;
    expect((await t.s.runNow('daily')).ok).toBe(true);
    expect(daily(t.s).pausedUntil).toBeUndefined();
  });

  it("a user's pause never ends by itself, and is not announced", async () => {
    const t = setup(new Date(2026, 10, 23, 8, 59));
    const notes: unknown[] = [];
    t.s.on('notify', (n) => notes.push(n));
    t.job();
    t.s.setPaused('daily', true);
    for (const d of [23, 24, 25]) {
      t.at(new Date(2026, 10, d, 9, 0));
      await t.s.tick();
    }
    expect(t.fired).toHaveLength(0);
    expect(daily(t.s)).toMatchObject({ paused: true, pauseReason: 'paused by user' });
    expect(daily(t.s).pausedUntil).toBeUndefined();
    expect(notes).toEqual([]);
    t.s.setPaused('daily', false);
    t.at(new Date(2026, 10, 26, 9, 0));
    await t.s.tick();
    expect(t.fired).toHaveLength(1);
  });

  it('adding a job again while it runs changes its schedule, not that it is running', async () => {
    const t = setup(new Date(2026, 10, 23, 9, 0));
    let finish!: () => void;
    t.job(() => new Promise((r) => (finish = () => r(done()))));
    const running = t.s.runNow('daily');
    t.s.add('daily', '0 10 * * *', async () => done());
    expect(daily(t.s)).toMatchObject({ running: true, cron: '0 10 * * *' });
    expect(await t.s.runNow('daily')).toEqual({ ok: false, reason: 'running' });
    finish();
    await running;
    expect(daily(t.s)).toMatchObject({ running: false, lastRunAt: new Date(2026, 10, 23, 9, 0).toISOString() });
  });

  it('tells a job whether its time came or someone asked, and a job that throws is logged', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const t = setup(new Date(2026, 10, 23, 8, 59));
    const asked: boolean[] = [];
    t.s.add('daily', '0 9 * * *', async ({ scheduled }) => {
      asked.push(scheduled);
      if (scheduled) throw new Error('disk is full');
      return done();
    });
    await t.s.runNow('daily');
    t.at(new Date(2026, 10, 23, 9, 0));
    await t.s.tick();
    expect(asked).toEqual([false, true]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('disk is full'));
    warn.mockRestore();
  });
});
