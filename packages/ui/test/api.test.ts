import { describe, it, expect, vi } from 'vitest';
import { events } from '../src/api';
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
