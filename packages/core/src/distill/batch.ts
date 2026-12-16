import type { Db } from '../db.js';
import { type Evidence } from '../types.js';
import { playbookIds } from '../playbooks/registry.js';
import { ownWords, splitPasted } from '../pasted.js';

export interface EvidenceBatch {
  evidence: Evidence[];
  /** evidence id → the assistant message the user was replying to (redacted, truncated). */
  context: Record<string, string>;
  /** evidence id → the start of what the user pasted with it (context only, never their words). */
  pasted?: Record<string, string>;
  /** evidence id → the id of the same message earlier in this batch: sent once, cited for both (extract.ts). */
  dupOf?: Record<string, string>;
  /** evidence id → files the agent was editing around it (project-relative), to suggest a path limit. */
  files?: Record<string, string[]>;
}

/** At most this many edited files go with a message to the model. */
const MAX_FILES_SENT = 10;

/** How much of the agent's message goes with a reply, from its end (what the reply answers). */
export const CONTEXT_SEND = 600;
/** A message this long says what it means on its own: no context is sent with it. */
const SELF_CONTAINED = 200;
/** Below this, a reply ("native", "sg, go") only makes sense with what it answers. */
const SHORT = 60;
/** Words that react to the agent: a correction, a refusal, a redo. */
const REACTIVE = /\b(no|not|nope|don'?t|never|wrong|why|again|instead|stop|undo|revert|actually|rather|still)\b|不|别|没|错|为什么|再|还是|改成|换成|重新|不要/i;

/**
 * The context sent with a message, or undefined when it needs none: only short replies and replies that react to
 * the agent get it, and only the end of the agent's message. Contexts stored before 2026-11 hold the start of the
 * message (no leading …); those are cut from the start instead.
 */
export interface ContextPolicy {
  /** Characters of the agent's message sent. */
  chars: number;
  /** Send it with every message shorter than SELF_CONTAINED, not only short or reacting ones. */
  allShort?: boolean;
}
const CONTEXT_POLICY: ContextPolicy = { chars: CONTEXT_SEND };

export function contextFor(own: string, stored: string | null | undefined, policy: ContextPolicy = CONTEXT_POLICY): string | undefined {
  if (!stored) return undefined;
  const n = own.trim().length;
  if (n >= SELF_CONTAINED || (!policy.allShort && n >= SHORT && !REACTIVE.test(own))) return undefined;
  const c = policy.chars;
  if (stored.length <= c) return stored;
  return stored.startsWith('…') ? `…${stored.slice(-c).trimStart()}` : `${stored.slice(0, c).trimEnd()}…`;
}

/** Messages are the same when their words are (case and spacing aside). */
const sameKey = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').trim();
const PASTED_EXCERPT = 300;

/** Whether an evidence text has enough of the user's own words (outside pasted blocks) to learn from. */
const learnable = (text: string): boolean => ownWords(text).trim().length >= MIN_CHARS;

const MIN_CHARS = 4;
const MAX_ITEM_CHARS = 4000;
/** Of a message over MAX_ITEM_CHARS, this much of its start is kept; the rest of the budget goes to its end. */
const HEAD_CHARS = 2600;

/** A long message keeps its start and its end (the ask often comes last), with the middle cut. */
export function clip(text: string, max = MAX_ITEM_CHARS): string {
  if (text.length <= max) return text;
  const head = Math.round((max * HEAD_CHARS) / MAX_ITEM_CHARS);
  return `${text.slice(0, head).trimEnd()} … ${text.slice(text.length - (max - head)).trimStart()}`;
}

/** Evidence kinds learning reads: what the user typed and the review comments they wrote (rule edits only add quotes). */
export const LEARNED_KINDS = "('prompt', 'review-comment')";

/** Groups not-yet-distilled evidence since `since` into batches of at most `maxChars` (text + context). */
export function batches(db: Db, opts: { since: string; maxChars?: number; context?: ContextPolicy }): EvidenceBatch[] {
  const maxChars = opts.maxChars ?? 60_000;
  const rows = db
    .prepare(
      `SELECT id, kind, text, project, ts, ref, context, files FROM evidence
       WHERE distilled_at IS NULL AND ts >= ? AND kind IN ${LEARNED_KINDS} ORDER BY ts, id`,
    )
    .all(opts.since) as unknown as Row[];
  return toBatches(rows, maxChars, opts.context);
}

type Row = Evidence & { context: string | null; files: string | null };

/** The newest messages since `since`, read before or not, as one batch of at most `max` messages and `maxChars` (Try). */
export function sampleBatch(db: Db, opts: { since: string; max: number; maxChars: number }): EvidenceBatch | undefined {
  const rows = db
    .prepare(`SELECT id, kind, text, project, ts, ref, context, files FROM evidence WHERE ts >= ? AND kind IN ${LEARNED_KINDS} ORDER BY ts DESC, id DESC LIMIT ?`)
    .all(opts.since, opts.max * 10) as unknown as Row[];
  const picked: Row[] = [];
  const seen = new Set<string>();
  let size = 0;
  for (const r of rows) {
    const own = ownWords(r.text);
    if (own.trim().length < MIN_CHARS || seen.has(sameKey(own))) continue;
    const pasted = own === r.text ? 0 : PASTED_EXCERPT;
    const n = clip(own).length + (contextFor(own, r.context)?.length ?? 0) + pasted;
    if (picked.length >= opts.max || (picked.length && size + n > opts.maxChars)) break;
    seen.add(sameKey(own));
    size += n;
    picked.push(r);
  }
  return toBatches(picked.reverse(), Infinity)[0];
}

function toBatches(rows: readonly Row[], maxChars: number, context?: ContextPolicy): EvidenceBatch[] {
  const out: EvidenceBatch[] = [];
  let cur: EvidenceBatch = { evidence: [], context: {} };
  let size = 0;
  // Across the whole run: a repeat joins the batch its first saying went in, so it is cited with it.
  const seen = new Map<string, { id: string; batch: EvidenceBatch }>();
  for (const r of rows) {
    // Only the user's own words are learned from; pasted blocks are left out.
    const own = ownWords(r.text);
    if (own.trim().length < MIN_CHARS) continue;
    const ev: Evidence = { id: r.id, kind: r.kind, text: clip(own), project: r.project, ts: r.ts, ref: r.ref };
    // The same words again ("continue", "commit and push") are sent once; the repeat is still marked and cited.
    const first = seen.get(sameKey(own));
    if (first) {
      first.batch.evidence.push(ev);
      (first.batch.dupOf ??= {})[r.id] = first.id;
      continue;
    }
    let ctx = contextFor(own, r.context, context) ?? '';
    let itemSize = ev.text.length + ctx.length;
    if (itemSize > maxChars) {
      ctx = '';
      itemSize = ev.text.length;
    }
    if (size + itemSize > maxChars && cur.evidence.length) {
      out.push(cur);
      cur = { evidence: [], context: {} };
      size = 0;
    }
    cur.evidence.push(ev);
    seen.set(sameKey(own), { id: r.id, batch: cur });
    if (own !== r.text) {
      const p = splitPasted(r.text).pasted.join('\n…\n');
      (cur.pasted ??= {})[r.id] = p.length > PASTED_EXCERPT ? `${p.slice(0, PASTED_EXCERPT)} …` : p;
      size += Math.min(p.length, PASTED_EXCERPT);
    }
    if (ctx) cur.context[r.id] = ctx;
    const files = r.files ? (JSON.parse(r.files) as string[]).slice(0, MAX_FILES_SENT) : [];
    if (files.length) {
      (cur.files ??= {})[r.id] = files;
      size += files.join(', ').length;
    }
    size += itemSize;
  }
  if (cur.evidence.length) out.push(cur);
  return out;
}

/**
 * How much of the evidence `batches` would read is already learned. Saved per batch, so after a quit the next run
 * continues from here. Evidence too short to batch is left out of both counts (it is never marked).
 */
export function learnCounts(db: Db, since: string): { done: number; total: number } {
  const rows = db
    .prepare(
      `SELECT text, distilled_at FROM evidence WHERE ts >= ? AND kind IN ${LEARNED_KINDS}`,
    )
    .all(since) as { text: string; distilled_at: string | null }[];
  let done = 0;
  let total = 0;
  for (const r of rows) {
    if (!learnable(r.text)) continue;
    total++;
    if (r.distilled_at) done++;
  }
  return { done, total };
}

/**
 * What relearning everything in range would take: the messages it reads and about how many model calls (one per
 * batch of history, as batches() cuts them, plus a merge pass per area and one across areas).
 */
export function fullRunSize(db: Db, since: string, maxChars = 60_000): { messages: number; modelCalls: number } {
  const rows = db
    .prepare(`SELECT text FROM evidence WHERE ts >= ? AND kind IN ${LEARNED_KINDS}`)
    .all(since) as { text: string }[];
  const kept = rows.map((r) => ({ n: ownWords(r.text).trim().length })).filter((r) => r.n >= MIN_CHARS);
  const chars = kept.reduce((sum, r) => sum + Math.min(Number(r.n), MAX_ITEM_CHARS) + 120, 0);
  const extractCalls = Math.ceil(chars / maxChars);
  return { messages: kept.length, modelCalls: extractCalls ? extractCalls + playbookIds(db).length + 2 : 0 };
}
