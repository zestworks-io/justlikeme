import { useSyncExternalStore } from 'react';
import { t } from './i18n';
interface Connection {
  base: string;
  token: string;
}

/** The desktop app's updater (apps/desktop main.rs, INIT_SCRIPT). */
export type UpdaterState = { state: 'unavailable' | 'idle' | 'checking' | 'up-to-date' } | { state: 'ready'; version: string } | { state: 'failed'; error: string };
export interface DesktopUpdater {
  status: () => Promise<UpdaterState>;
  check: () => Promise<UpdaterState>;
  install: () => Promise<void>;
}

/**
 * Saves files in a folder the user chooses (desktop main.rs save_files). `exists`: nothing was saved, as those files are
 * there already; called again with them as `replace`, it saves in that folder.
 */
export type SaveFiles = (files: { name: string; text: string }[], replace?: string[]) => Promise<{ status: 'saved' | 'cancelled' } | { status: 'exists'; folder: string; files: string[] }>;

declare global {
  interface Window {
    __JLM__?: { port: number; token: string; desktop?: boolean; setAutostart?: (on: boolean) => Promise<void>; getAutostart?: () => Promise<boolean>; notify?: (title: string, body: string) => Promise<void>; saveFile?: (name: string, text: string) => Promise<boolean>; saveFiles?: SaveFiles; update?: DesktopUpdater };
  }
}

let conn: Connection | null = null;

export function setConnection(c: Connection): void {
  conn = c;
  forgetDrop();
  setLost(false);
  // A live stream belongs to the old connection; reopen it for the current listeners.
  if (source) {
    closeSource();
    openSource();
  }
}

/** Desktop shell injects window.__JLM__; the browser gets the token in the URL hash once. */
export function initConnection(): Connection | null {
  if (window.__JLM__) {
    conn = { base: `http://127.0.0.1:${window.__JLM__.port}`, token: window.__JLM__.token };
    return conn;
  }
  const m = location.hash.match(/token=([a-f0-9]+)/);
  if (m) {
    sessionStorage.setItem('jlm-token', m[1]);
    history.replaceState(null, '', location.pathname + location.search);
  }
  const token = sessionStorage.getItem('jlm-token');
  conn = token ? { base: '', token } : null;
  return conn;
}

/** `status`: the service's HTTP status, or 0 when it did not answer at all. */
export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (!conn) throw new ApiError(401, t('Not connected to the JustLikeMe service'));
  const r = await fetch(conn.base + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-jlm-token': conn.token },
    body: body === undefined ? undefined : JSON.stringify(body),
  }).catch(() => {
    checkService();
    throw new ApiError(0, t("JustLikeMe's service is not answering."));
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, (data as { error?: string })?.error ?? t('Request failed ({status})', { status: r.status }));
  return data as T;
}

export const api = {
  get: <T>(p: string) => call<T>('GET', p),
  post: <T>(p: string, b: unknown = {}) => call<T>('POST', p, b),
  put: <T>(p: string, b: unknown) => call<T>('PUT', p, b),
};

type CoreEvent = { type: string; [k: string]: unknown };
type Listener = (e: CoreEvent) => void;

/** One EventSource for the whole window, opened with the first listener and closed with the last. */
// Each subscription is its own entry, so the same function subscribed twice gets two independent unsubscribes.
const listeners = new Set<{ fn: Listener }>();
let source: EventSource | null = null;
/** Reopening after the browser gave up on the stream (e.g. a non-200 on reconnect): 1 s, doubling to 30 s. */
const RETRY_MIN_MS = 1000;
const RETRY_MAX_MS = 30_000;
let retryMs = RETRY_MIN_MS;
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** How long the service may be away before the app says so: a stream that drops (after sleep, say) is often back sooner. */
const LOST_AFTER_MS = 3000;
let lost = false;
const lostSubs = new Set<() => void>();
let lostTimer: ReturnType<typeof setTimeout> | null = null;
/** The stream dropped since it last answered: what the service sent meanwhile was missed. */
let dropped = false;

function setLost(on: boolean): void {
  if (on === lost) return;
  lost = on;
  for (const f of lostSubs) f();
}

function forgetDrop(): void {
  if (lostTimer) clearTimeout(lostTimer);
  lostTimer = null;
  dropped = false;
}

/**
 * Something went unanswered: a little later the service is asked once more, and only if that fails too it is lost. Not
 * while its stream is open: then it is only slow, and no reopening would ever say it is back.
 */
function checkService(): void {
  if (lost || lostTimer) return;
  const timer = setTimeout(async () => {
    const ok = !!conn && (await fetch(`${conn.base}/api/config`, { headers: { 'x-jlm-token': conn.token }, signal: AbortSignal.timeout(5000) }).then((r) => r.ok, () => false));
    // The stream answered while this was asked (answered() cleared the timer).
    if (lostTimer !== timer) return;
    lostTimer = null;
    if (!ok && source?.readyState !== EventSource.OPEN) setLost(true);
  }, LOST_AFTER_MS);
  lostTimer = timer;
}

/** Whether the service stopped answering; false again as soon as its stream is back. */
export const useServiceLost = (): boolean => useSyncExternalStore((f) => (lostSubs.add(f), () => void lostSubs.delete(f)), () => lost);

function deliver(e: CoreEvent): void {
  // A copy, so a listener that unsubscribes (or subscribes) while handling does not disturb this delivery.
  for (const l of [...listeners]) {
    try {
      l.fn(e);
    } catch {
      /* one listener's failure does not stop the others */
    }
  }
}

/** The stream answers. After a drop the listeners get a `reconnected` event of the app's own, to ask for what they missed. */
function answered(): void {
  retryMs = RETRY_MIN_MS;
  const missed = dropped;
  forgetDrop();
  setLost(false);
  if (missed) deliver({ type: 'reconnected' });
}

function openSource(): void {
  if (source || !conn || typeof EventSource === 'undefined') return;
  const es = new EventSource(`${conn.base}/api/events?token=${conn.token}`);
  es.onopen = answered;
  es.onmessage = (m) => {
    answered();
    let e: CoreEvent;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    deliver(e);
  };
  // The browser retries a dropped stream by itself; once it gives up (CLOSED), reopen with backoff while anyone listens.
  es.onerror = () => {
    if (source !== es) return;
    dropped = true;
    checkService();
    if (es.readyState !== EventSource.CLOSED) return;
    closeSource();
    if (!listeners.size || retryTimer) return;
    const wait = retryMs;
    retryMs = Math.min(retryMs * 2, RETRY_MAX_MS);
    retryTimer = setTimeout(() => {
      retryTimer = null;
      if (listeners.size) openSource();
    }, wait);
  };
  source = es;
}

function closeSource(): void {
  source?.close();
  source = null;
}

export function events(onEvent: Listener): () => void {
  if (!conn || typeof EventSource === 'undefined') return () => {};
  const entry = { fn: onEvent };
  listeners.add(entry);
  openSource();
  return () => {
    listeners.delete(entry);
    if (!listeners.size) {
      closeSource();
      forgetDrop();
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      retryMs = RETRY_MIN_MS;
    }
  };
}
