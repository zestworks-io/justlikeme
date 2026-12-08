import { useSyncExternalStore } from 'react';

/**
 * The Inbox asks for decisions ten at a time, most important first (pages/Inbox.tsx): a long Inbox is reviewed in
 * short rounds instead of all at once. This is the round in progress, shared with the sidebar so its badge counts what
 * is left of it rather than everything waiting. It lives for the app session; a restart starts a fresh round.
 */
export const BATCH = 10;

export interface BatchState {
  /** The round's decisions (Inbox row keys), fixed when it starts: what arrives meanwhile waits for the next one. */
  keys: string[] | null;
  /** How many of them are still waiting, as the Inbox last counted. */
  left: number | null;
  /**
   * A batch finished (or "Done for now"): how many decisions were waiting then, lowered when fewer wait (App). Until the
   * next batch only what arrives after counts on the badge, so new work still shows and nothing stays silent.
   */
  quietAt: number | null;
  /** "Done for now" was chosen: the Inbox says so instead of offering the next batch. */
  resting: boolean;
  /** "Show all": every decision listed at once, and the badge counts them all (a per-viewer preference, kept). */
  all: boolean;
}

function savedAll(): boolean {
  try {
    return localStorage.getItem('jlm-inbox-all') === '1';
  } catch {
    return false;
  }
}

let state: BatchState = { keys: null, left: null, quietAt: null, resting: false, all: savedAll() };
const subs = new Set<() => void>();

export function setBatch(patch: Partial<BatchState>): void {
  const next = { ...state, ...patch };
  if (next.keys === state.keys && next.left === state.left && next.quietAt === state.quietAt && next.resting === state.resting && next.all === state.all) return;
  state = next;
  for (const f of subs) f();
}

/** What a decision is, for mixing a batch. */
export type DecisionKind = 'clash' | 'unfollowed' | 'playbook' | 'rule';
/** At most this many of a kind in one batch, so a batch is not all hard calls: the rest are new rules. */
const PER_BATCH: Partial<Record<DecisionKind, number>> = { clash: 3, unfollowed: 2, playbook: 2 };

/**
 * The next batch from every decision in priority order: the first of each kind up to its limit, new rules after;
 * when there are too few new rules to fill it, more of the rest in order.
 */
export function composeBatch(items: readonly { key: string; kind: DecisionKind }[]): string[] {
  const out: string[] = [];
  const n = new Map<DecisionKind, number>();
  for (const i of items) {
    if (out.length >= BATCH) break;
    const cap = PER_BATCH[i.kind];
    if (cap !== undefined && (n.get(i.kind) ?? 0) >= cap) continue;
    out.push(i.key);
    n.set(i.kind, (n.get(i.kind) ?? 0) + 1);
  }
  for (const i of items) {
    if (out.length >= BATCH) break;
    if (!out.includes(i.key)) out.push(i.key);
  }
  return out;
}

/** Starts a batch with these decisions, in the order they are asked. */
export const startBatch = (keys: readonly string[]): void => setBatch({ keys: keys.slice(0, BATCH), left: Math.min(keys.length, BATCH), quietAt: null, resting: false });

const subscribe = (f: () => void) => (subs.add(f), () => void subs.delete(f));
const snapshot = () => state;
export function useBatch(): BatchState {
  return useSyncExternalStore(subscribe, snapshot);
}

/**
 * The sidebar badge for `total` decisions waiting: all of them under "Show all"; otherwise what is left of the batch in
 * progress (before one starts, the size of the first); after a batch, only what arrived since. Never more than BATCH.
 */
export function badgeCount(s: BatchState, total: number): number {
  if (s.all) return total;
  if (s.quietAt !== null) return Math.min(Math.max(0, total - s.quietAt), BATCH);
  if (s.left !== null && s.keys !== null) return Math.min(s.left, total);
  return Math.min(total, BATCH);
}

/** "Show all" on or off, remembered for this viewer. */
export function setShowAll(all: boolean): void {
  setBatch({ all });
  try {
    localStorage.setItem('jlm-inbox-all', all ? '1' : '0');
  } catch {
    /* per-viewer convenience only */
  }
}

/** The batch as it is now (outside React). */
export const currentBatch = (): BatchState => state;

/** For tests: back to no batch. */
export const resetBatch = (): void => setBatch({ keys: null, left: null, quietAt: null, resting: false, all: false });
