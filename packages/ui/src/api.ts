import { t } from './i18n';
interface Connection {
  base: string;
  token: string;
}

/** The desktop app's updater (apps/desktop main.rs, INIT_SCRIPT). */
export type UpdaterState = { state: 'unavailable' | 'checking' | 'up-to-date' } | { state: 'ready'; version: string } | { state: 'failed'; error: string };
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
  });
  const data = await r.json().catch(() => null);
  if (!r.ok) throw new ApiError(r.status, (data as { error?: string })?.error ?? t('Request failed ({status})', { status: r.status }));
  return data as T;
}

/** A plain-text response (e.g. a patch as text/x-diff). */
async function text(path: string): Promise<string> {
  if (!conn) throw new ApiError(401, t('Not connected to the JustLikeMe service'));
  const r = await fetch(conn.base + path, { headers: { 'x-jlm-token': conn.token } });
  const body = await r.text();
  if (!r.ok) {
    let msg = t('Request failed ({status})', { status: r.status });
    try {
      msg = (JSON.parse(body) as { error?: string }).error ?? msg;
    } catch {
      /* not JSON */
    }
    throw new ApiError(r.status, msg);
  }
  return body;
}

/** A binary response (screenshots), fetched with the token header so no token ever lands in a URL. */
async function blob(path: string): Promise<Blob> {
  if (!conn) throw new ApiError(401, t('Not connected to the JustLikeMe service'));
  const r = await fetch(conn.base + path, { headers: { 'x-jlm-token': conn.token } });
  if (!r.ok) throw new ApiError(r.status, t('Request failed ({status})', { status: r.status }));
  return r.blob();
}

export const api = {
  text,
  blob,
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

function openSource(): void {
  if (source || !conn || typeof EventSource === 'undefined') return;
  const es = new EventSource(`${conn.base}/api/events?token=${conn.token}`);
  es.onopen = () => {
    retryMs = RETRY_MIN_MS;
  };
  es.onmessage = (m) => {
    retryMs = RETRY_MIN_MS;
    let e: CoreEvent;
    try {
      e = JSON.parse(m.data);
    } catch {
      return;
    }
    // A copy, so a listener that unsubscribes (or subscribes) while handling does not disturb this delivery.
    for (const l of [...listeners]) {
      try {
        l.fn(e);
      } catch {
        /* one listener's failure does not stop the others */
      }
    }
  };
  // The browser retries a dropped stream by itself; once it gives up (CLOSED), reopen with backoff while anyone listens.
  es.onerror = () => {
    if (source !== es || es.readyState !== EventSource.CLOSED) return;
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
      if (retryTimer) clearTimeout(retryTimer);
      retryTimer = null;
      retryMs = RETRY_MIN_MS;
    }
  };
}
