import { describe, it, expect } from 'vitest';
import { pool } from '../src/distill/pool.js';

describe('pool', () => {
  it('runs every item, at most `limit` at a time', async () => {
    let running = 0;
    let most = 0;
    const done: number[] = [];
    await pool([1, 2, 3, 4, 5], 2, async (x) => {
      most = Math.max(most, ++running);
      await new Promise((r) => setTimeout(r, 5));
      running--;
      done.push(x);
    });
    expect(done.sort()).toEqual([1, 2, 3, 4, 5]);
    expect(most).toBe(2);
  });

  it('after a throw starts no new item, and rethrows only once the started ones have finished', async () => {
    const started: number[] = [];
    let slowDone = false;
    const p = pool([0, 1, 2, 3, 4, 5], 2, async (x) => {
      started.push(x);
      if (x === 0) throw new Error('boom');
      await new Promise((r) => setTimeout(r, 20));
      if (x === 1) slowDone = true;
    });
    await expect(p).rejects.toThrow('boom');
    expect(slowDone).toBe(true);
    expect(started).toEqual([0, 1]);
  });
});
