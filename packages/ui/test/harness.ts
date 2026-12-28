/**
 * Shared test harness for UI tests: a fake fetch backed by `responses`, a record of `calls`, a fake EventSource and a
 * fake clipboard. Call `useHarness()` once at the top of a test file.
 */
import { afterEach, beforeEach, vi } from 'vitest';
import { act, cleanup, configure, fireEvent, screen } from '@testing-library/react';
import { setConnection } from '../src/api';
import { resetBatch } from '../src/inboxBatch';

export type Call = { url: string; method: string; body?: unknown; token?: string };

const BASE = 'http://127.0.0.1:9999';

/** Picks an option in one of the app's dropdowns (components/Select.tsx): opens it, then clicks the option. */
export function choose(field: HTMLElement, option: string | RegExp): void {
  fireEvent.click(field);
  fireEvent.click(screen.getByRole('option', { name: option }));
}

/** Every request made during the current test, in order. Reset before each test. */
export const calls: Call[] = [];

/** The latest request that changes something: a background GET (a list loading late) can land after it. */
export const lastWrite = (): Call | undefined => calls.filter((c) => c.method !== 'GET').at(-1);

/**
 * Canned responses, reset before each test. Keys are "METHOD /path" or "/path" (any method); an exact match with the
 * query string wins, then a key without one matches the path with any query. A string is served as text, an object
 * with `__status` as an error `{ error }`, anything else as JSON. Unmatched requests get `{ ok: true }`, a quote a 404; GET
 * /api/apply/rules, /api/apply/plan and GET /api/overlaps start empty.
 */
export const responses: Record<string, unknown> = {};

export class FakeEventSource {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSED = 2;
  static open = new Set<FakeEventSource>();
  readyState = FakeEventSource.CONNECTING;
  onopen: (() => void) | null = null;
  onmessage: ((m: { data: string }) => void) | null = null;
  onerror: (() => void) | null = null;
  constructor(public url: string) {
    FakeEventSource.open.add(this);
  }
  close() {
    this.readyState = FakeEventSource.CLOSED;
    FakeEventSource.open.delete(this);
  }
  /** The browser giving up on the stream for good (e.g. a non-200 on reconnect): CLOSED, then an error event. */
  static failAll() {
    for (const s of [...FakeEventSource.open]) {
      s.readyState = FakeEventSource.CLOSED;
      FakeEventSource.open.delete(s);
      s.onerror?.();
    }
  }
  /** Delivers an event to every open source. */
  static emit(e: object) {
    act(() => {
      for (const s of FakeEventSource.open) s.onmessage?.({ data: JSON.stringify(e) });
    });
  }
}

export const clip = { writeText: vi.fn(async (_t: string) => {}) };

function respond(path: string, method: string): Response {
  const bare = path.split('?')[0];
  const keys = Object.keys(responses);
  const key = keys.find((k) => k === `${method} ${path}`) ?? keys.find((k) => k === path) ?? keys.find((k) => k === `${method} ${bare}`) ?? keys.find((k) => k === bare);
  // A quote no test set up is gone, as the service says.
  const v = key ? responses[key] : bare.startsWith('/api/evidence/') ? { __status: 404, error: 'not found' } : { ok: true };
  if (typeof v === 'string') return new Response(v, { status: 200, headers: { 'content-type': 'text/plain' } });
  const err = v as { __status?: number; error?: string } | null;
  if (err && err.__status) return new Response(JSON.stringify({ error: err.error }), { status: err.__status });
  return new Response(JSON.stringify(v), { status: 200, headers: { 'content-type': 'application/json' } });
}

export function useHarness(): void {
  // findBy*/waitFor default to 1 s, which a loaded machine (the whole workspace testing in parallel) can exceed.
  configure({ asyncUtilTimeout: 5000 });
  beforeEach(() => {
    calls.length = 0;
    resetBatch();
    for (const k of Object.keys(responses)) delete responses[k];
    // Lists the Apply page (and Playbooks, for its marks) asks for: none, unless a test says otherwise.
    responses['/api/apply/plan'] = [];
    responses['GET /api/apply/rules'] = { going: [], removing: [], held: [] };
    responses['GET /api/overlaps'] = { merges: [], clashes: [], uncompared: 0 };
    clip.writeText.mockClear();
    FakeEventSource.open.clear();
    setConnection({ base: BASE, token: 'tok' });
    vi.stubGlobal('EventSource', FakeEventSource);
    Object.defineProperty(navigator, 'clipboard', { value: clip, configurable: true });
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
      const path = url.replace(BASE, '');
      const method = init.method ?? 'GET';
      calls.push({ url: path, method, body: init.body ? JSON.parse(String(init.body)) : undefined, token: (init.headers as Record<string, string> | undefined)?.['x-jlm-token'] });
      return respond(path, method);
    });
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });
}
