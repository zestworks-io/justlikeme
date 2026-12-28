import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { api, events, useServiceLost } from '../src/api';
import { FakeEventSource, useHarness } from './harness';

useHarness();

describe('events()', () => {
  it('shares one EventSource between listeners and closes it with the last one', () => {
    const a = vi.fn();
    const b = vi.fn();
    const offA = events(a);
    const offB = events(b);
    expect(FakeEventSource.open.size).toBe(1);
    expect([...FakeEventSource.open][0].url).toBe('http://127.0.0.1:9999/api/events?token=tok');
    FakeEventSource.emit({ type: 'scan' });
    expect(a).toHaveBeenCalledWith({ type: 'scan' });
    expect(b).toHaveBeenCalledWith({ type: 'scan' });
    offA();
    expect(FakeEventSource.open.size).toBe(1);
    FakeEventSource.emit({ type: 'release' });
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(2);
    offB();
    expect(FakeEventSource.open.size).toBe(0);
    const offC = events(() => {});
    expect(FakeEventSource.open.size).toBe(1);
    offC();
  });

  it('a throwing listener does not stop the others', () => {
    const ok = vi.fn();
    const off1 = events(() => {
      throw new Error('boom');
    });
    const off2 = events(ok);
    FakeEventSource.emit({ type: 'test' });
    expect(ok).toHaveBeenCalled();
    off1();
    off2();
  });

  it('the same function subscribed twice gets two independent unsubscribes', () => {
    const f = vi.fn();
    const off1 = events(f);
    const off2 = events(f);
    FakeEventSource.emit({ type: 'a' });
    expect(f).toHaveBeenCalledTimes(2);
    off1();
    FakeEventSource.emit({ type: 'b' });
    expect(f).toHaveBeenCalledTimes(3);
    expect(FakeEventSource.open.size).toBe(1);
    off2();
    expect(FakeEventSource.open.size).toBe(0);
  });

  it('reopens a permanently closed stream with backoff while someone listens', () => {
    vi.useFakeTimers();
    try {
      const f = vi.fn();
      const off = events(f);
      FakeEventSource.failAll();
      expect(FakeEventSource.open.size).toBe(0);
      vi.advanceTimersByTime(999);
      expect(FakeEventSource.open.size).toBe(0);
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.open.size).toBe(1);
      // Fails again before any message: the wait doubles.
      FakeEventSource.failAll();
      vi.advanceTimersByTime(1999);
      expect(FakeEventSource.open.size).toBe(0);
      vi.advanceTimersByTime(1);
      expect(FakeEventSource.open.size).toBe(1);
      FakeEventSource.emit({ type: 'back' });
      expect(f).toHaveBeenCalledWith({ type: 'back' });
      // A message resets the backoff to 1 s.
      FakeEventSource.failAll();
      vi.advanceTimersByTime(1000);
      expect(FakeEventSource.open.size).toBe(1);
      off();
      expect(FakeEventSource.open.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('caps the backoff at 30 s and stops retrying once the last listener leaves', () => {
    vi.useFakeTimers();
    try {
      const off = events(() => {});
      for (const wait of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
        FakeEventSource.failAll();
        vi.advanceTimersByTime(wait - 1);
        expect(FakeEventSource.open.size).toBe(0);
        vi.advanceTimersByTime(1);
        expect(FakeEventSource.open.size).toBe(1);
      }
      FakeEventSource.failAll();
      off();
      vi.advanceTimersByTime(60_000);
      expect(FakeEventSource.open.size).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it('ignores errors while the browser is still reconnecting by itself', () => {
    const off = events(() => {});
    const [es] = [...FakeEventSource.open];
    es.readyState = FakeEventSource.CONNECTING;
    es.onerror?.();
    expect(FakeEventSource.open.has(es)).toBe(true);
    off();
  });
});

describe('a service that stops answering', () => {
  const lost = () => renderHook(() => useServiceLost()).result;
  const answers = (ok: boolean) => vi.stubGlobal('fetch', vi.fn(async () => (ok ? new Response('{}') : Promise.reject(new TypeError('Failed to fetch')))));
  afterEach(() => vi.useRealTimers());

  it('is only called lost after a while, and only if it does not answer then either', async () => {
    vi.useFakeTimers();
    const off = events(() => {});
    const is = lost();
    // Back before the wait is over (after sleep): nothing is said.
    answers(false);
    FakeEventSource.failAll();
    await act(() => vi.advanceTimersByTimeAsync(1500));
    FakeEventSource.emit({ type: 'scan' });
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(is.current).toBe(false);
    // The stream is gone, but the service answers when asked: slow, not lost.
    answers(true);
    FakeEventSource.failAll();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(is.current).toBe(false);
    answers(false);
    FakeEventSource.failAll();
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(is.current).toBe(true);
    FakeEventSource.emit({ type: 'scan' });
    expect(is.current).toBe(false);
    off();
  });

  it('a request nobody answers says so in words; an error the service sent is its own', async () => {
    const off = events(() => {});
    answers(false);
    await expect(api.get('/api/status')).rejects.toMatchObject({ status: 0, message: "JustLikeMe's service is not answering." });
    vi.stubGlobal('fetch', async () => new Response(JSON.stringify({ error: 'no such rule' }), { status: 404 }));
    await expect(api.get('/api/x')).rejects.toMatchObject({ status: 404, message: 'no such rule' });
    off();
  });

  it('once back, listeners are told they missed events; the first connection is no return', () => {
    vi.useFakeTimers();
    const got: string[] = [];
    const off = events((e) => got.push(e.type));
    FakeEventSource.emit({ type: 'scan' });
    expect(got).toEqual(['scan']);
    FakeEventSource.failAll();
    vi.advanceTimersByTime(1000);
    FakeEventSource.emit({ type: 'counts' });
    expect(got).toEqual(['scan', 'reconnected', 'counts']);
    off();
  });
});
