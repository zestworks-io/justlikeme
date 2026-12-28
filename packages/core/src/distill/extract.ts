import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { getSetting, setSetting, tx, type Db } from '../db.js';
import { getEvidence, stillThere } from '../evidence.js';
import { containsSecret, redact } from '../redact.js';
import { runAgent, type Learner, type RunError, type RunResult } from '../runner/run.js';
import { RULE_TYPES, type Candidate, type DomainId } from '../types.js';
import { playbookDefs, playbookIds } from '../playbooks/registry.js';
import { normalizePaths, redundantScope, validPaths, validScope } from '../playbooks/scope.js';
import type { EvidenceBatch } from './batch.js';
import { buildExtractionPrompt, CANDIDATES_SCHEMA, knownKeys, promptKeys, type KnownRule } from './prompt.js';
import type { Say } from './prompts.js';
import { score } from './score.js';
import { parseJson, type Runner } from '../runner/ask.js';
import { canonicalProject, sameProject } from '../projects.js';


/** Longest rule text kept, and most lines: a longer answer is several habits, or text the model was steered into. */
export const MAX_RULE_CHARS = 300;
const MAX_RULE_LINES = 6;

const CandidateIn = z.object({
  domain: z.string(),
  type: z.enum(RULE_TYPES),
  scope: z.string().refine(validScope),
  text: z.string().min(1).refine((t) => t.trim().length <= MAX_RULE_CHARS && t.trim().split('\n').length <= MAX_RULE_LINES),
  evidenceIds: z.array(z.string()).min(1),
  /** Checked with validPaths after parsing: a bad pattern drops the paths, never the suggestion. */
  paths: z.array(z.string()).optional(),
});

const SupportIn = z.object({ id: z.string(), evidenceIds: z.array(z.string()) });

/** Folders agent sessions ran in (to find a local checkout of a GitHub repo). */
export function knownProjects(db: Db): string[] {
  return (db.prepare('SELECT DISTINCT project FROM sessions').all() as { project: string }[]).map((r) => r.project);
}

export interface ExtractResult {
  candidates: Candidate[];
  dropped: number;
  /** Already-learned rules and suggestions the batch said again, which took its quotes instead. */
  supported?: number;
  /** None of its messages is there any more (their project was left out meanwhile): nothing was sent. */
  gone?: true;
  error?: { error: RunError; message: string };
}

export interface ExtractOptions {
  model?: string;
  now?: Date;
  /** What was learned already: shown to the model, which cites it (`supports`) instead of restating it. */
  known?: readonly KnownRule[];
  /** Quotes a batch gave an accepted rule it only restated. */
  onRuleEvidence?: (ruleId: string, evidenceIds: string[]) => void;
  /** Wait before the retry (ms). */
  retryDelayMs?: number;
  /** Tries per batch (default 2: one retry after a stumble). */
  attempts?: number;
  /** What the developer turned down, newest first: shown so the model does not suggest it again (rejectedTexts). */
  rejected?: readonly string[];
  /** The user's own instructions (prompts.ts). */
  say?: Say;
}

/** Worth one more try: the agent stumbled or answered badly. Quota, auth and cancel fail the same way again. */
const RETRY: RunError[] = ['failed', 'timeout', 'bad-output'];
/** Errors every call would hit the same way, whatever it asks: a run stops at one, and it is held against no message or pass. */
export const STOP_LEARNING: readonly RunError[] = ['quota', 'unavailable', 'not-installed', 'not-logged-in', 'cancelled', 'budget'];
const RETRY_DELAY = 3000;

export async function extract(db: Db, batch: EvidenceBatch, agent: Learner, run: Runner = runAgent, opts: ExtractOptions = {}): Promise<ExtractResult> {
  const known = opts.known ?? [];
  let last: ExtractResult | undefined;
  for (let attempt = 0; attempt < (opts.attempts ?? 2); attempt++) {
    if (last) await new Promise((r) => setTimeout(r, opts.retryDelayMs ?? RETRY_DELAY));
    // Looked up at each try: what was left out while the batch waited (or was split) is not sent any more.
    const now = stillThere(db, batch);
    if (!now.evidence.length) return { candidates: [], dropped: 0, gone: true };
    const prompt = buildExtractionPrompt(now, playbookDefs(db), known, opts.rejected, opts.say);
    // After an answer that was not JSON, the retry says so.
    const p = last?.error?.error === 'bad-output' ? `${prompt}\n\nReply with JSON only.` : prompt;
    const res = await run({ agent, prompt: p, model: opts.model, jsonSchema: CANDIDATES_SCHEMA });
    last = take(db, now, res, known, opts);
    if (!last.error || !RETRY.includes(last.error.error)) return last;
  }
  return last!;
}

type Answer = { candidates: Candidate[]; dropped: number; supports: { k: KnownRule; ids: string[] }[]; error?: ExtractResult['error'] };

/** One answer checked and mapped back to the batch's messages; nothing is stored. */
export function readAnswer(db: Db, batch: EvidenceBatch, res: RunResult, known: readonly KnownRule[], now: Date): Answer {
  const failed = (error: NonNullable<ExtractResult['error']>): Answer => ({ candidates: [], dropped: 0, supports: [], error });
  // After the call: a playbook deleted while the model was answering takes nothing more.
  const playbookSet = new Set(playbookIds(db));
  if (!res.ok) return failed({ error: res.error, message: res.message });

  let raw: unknown;
  try {
    raw = parseJson(res.text, 'candidates');
  } catch {
    return failed({ error: 'bad-output', message: 'agent output was not JSON' });
  }
  const list = (raw as { candidates?: unknown })?.candidates;
  if (!Array.isArray(list)) return failed({ error: 'bad-output', message: 'missing candidates array' });

  const out: Candidate[] = [];
  let dropped = 0;
  let projects: string[] | undefined;
  // The prompt numbers items and names projects P1, P2… (promptKeys): map the answer back.
  const keys = promptKeys(batch);
  /** Cited ids mapped back, with the repeats sent once (batch.dupOf), keeping only evidence that exists. */
  const cited = (raw: string[]) => {
    const mapped = raw.map((x) => keys.idOf.get(x) ?? x);
    const repeats = Object.entries(batch.dupOf ?? {}).filter(([, first]) => mapped.includes(first)).map(([id]) => id);
    const ev = getEvidence(db, [...new Set([...mapped, ...repeats])]);
    return { ev, ids: ev.map((e) => e.id) };
  };
  for (const item of list) {
    const p = CandidateIn.safeParse(item);
    if (p.success) {
      const pk = /^project:(P\d+)$/.exec(p.data.scope)?.[1];
      if (pk && keys.projectOf.has(pk)) p.data.scope = `project:${keys.projectOf.get(pk)}`;
    }
    if (!p.success || !playbookSet.has(p.data.domain) || containsSecret(p.data.text)) {
      dropped++;
      continue;
    }
    // An id the model made up is dropped; the suggestion stays while one real quote backs it.
    const { ev, ids } = cited(p.data.evidenceIds);
    if (!ids.length) {
      dropped++;
      continue;
    }
    // A project scope becomes a write target (CLAUDE.local.md), so it must be a project the user actually worked in.
    // It is stored as the repo root, so a subfolder or worktree session files the rule under its repo.
    let scope = redundantScope(p.data.domain, p.data.scope) ? 'global' : p.data.scope;
    if (scope.startsWith('project:')) {
      const ref = scope.slice('project:'.length);
      if (!ev.some((e) => sameProject(e.project, ref))) {
        dropped++;
        continue;
      }
      scope = `project:${canonicalProject(ref, (projects ??= knownProjects(db)))}`;
    }
    out.push({
      id: randomUUID(),
      domain: p.data.domain,
      type: p.data.type,
      scope: scope as Candidate['scope'],
      ...(validPaths(p.data.paths) ? { paths: normalizePaths(p.data.paths) } : {}),
      text: redact(p.data.text.trim()).text,
      evidenceIds: ids,
      confidence: score(ev, now),
      status: 'pending',
    });
  }

  // Restatements of what was learned already: their quotes go to it.
  const kk = knownKeys(known);
  const supports: Answer['supports'] = [];
  const rawSupports = (raw as { supports?: unknown }).supports;
  for (const s of Array.isArray(rawSupports) ? rawSupports : []) {
    const p = SupportIn.safeParse(s);
    const k = p.success ? kk.idOf.get(p.data.id) : undefined;
    const ids = p.success && k ? cited(p.data.evidenceIds).ids : [];
    if (k && ids.length) supports.push({ k, ids });
  }
  return { candidates: out, dropped, supports };
}

/** Reads and stores one answer; an error leaves the batch unmarked. */
function take(db: Db, batch: EvidenceBatch, res: RunResult, known: readonly KnownRule[], opts: ExtractOptions): ExtractResult {
  const now = opts.now ?? new Date();
  const { candidates: out, dropped, supports, error } = readAnswer(db, batch, res, known, now);
  if (error) return { candidates: [], dropped: 0, error };

  const ts = now.toISOString();
  tx(db, () => {
    const ins = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, conflicts_with, promotion_of, created_at, updated_at, paths)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', NULL, NULL, ?, ?, ?)`,
    );
    for (const c of out) ins.run(c.id, c.domain, c.type, c.scope, c.text, JSON.stringify(c.evidenceIds), c.confidence, ts, ts, c.paths ? JSON.stringify(c.paths) : null);
    const row = db.prepare("SELECT evidence_ids FROM candidates WHERE id = ? AND status = 'pending'");
    const upd = db.prepare('UPDATE candidates SET evidence_ids = ?, confidence = ?, updated_at = ? WHERE id = ?');
    for (const { k, ids } of supports) {
      if (k.kind === 'rule') {
        opts.onRuleEvidence?.(k.id, ids);
        continue;
      }
      // A suggestion the developer decided meanwhile takes nothing.
      const r = row.get(k.id) as { evidence_ids: string } | undefined;
      if (!r) continue;
      const all = [...new Set([...(JSON.parse(r.evidence_ids) as string[]), ...ids])];
      upd.run(JSON.stringify(all), score(getEvidence(db, all), now), ts, k.id);
    }
    const mark = db.prepare('UPDATE evidence SET distilled_at = ? WHERE id = ?');
    for (const e of batch.evidence) mark.run(ts, e.id);
  });
  clearFailures(db, batch.evidence.map((e) => e.id));
  return { candidates: out, dropped, ...(supports.length ? { supported: supports.length } : {}) };
}

/**
 * Batches that keep failing (an answer that never parses, a message that crashes the agent) must not block learning:
 * each failure is counted per message, and a message in a batch that failed QUARANTINE_AFTER times, across runs, is
 * set aside: marked `skipped:<time>` in distilled_at (learnCounts reads it as done) with the error kept here.
 *
 * Only failures that are the batch's own count: when nothing in a run got through, the agent or its provider is down
 * (settleFailures), and nothing is counted. A count not added to in FAILURE_TTL_DAYS is forgotten, and a batch that
 * would be set aside is first split (bisect) so only the part that still fails is.
 */
const FAILURES = 'learn:failures';
const QUARANTINE_AFTER = 2;
const FAILURE_TTL_MS = 7 * 86_400_000;
/** Extra calls one run may spend splitting failing batches to find what fails. */
export const BISECT_CALLS = 4;
type Failures = Record<string, { n: number; error: string; at: string; skipped?: boolean }>;

export const learnFailures = (db: Db): Failures => JSON.parse(getSetting(db, FAILURES) ?? '{}') as Failures;

/** The counts still in force: set-aside messages, and counts added to in FAILURE_TTL_DAYS. */
function liveFailures(db: Db, now: Date): Failures {
  const f = learnFailures(db);
  const cutoff = now.getTime() - FAILURE_TTL_MS;
  for (const [id, x] of Object.entries(f)) if (!x.skipped && Date.parse(x.at) < cutoff) delete f[id];
  return f;
}

/** Whether recording a failure of this batch would set some of it aside. */
function wouldQuarantine(db: Db, batch: EvidenceBatch, now: Date): boolean {
  const f = liveFailures(db, now);
  return batch.evidence.some((e) => (f[e.id]?.n ?? 0) + 1 >= QUARANTINE_AFTER);
}

/** Counts a failed batch; returns the ids set aside now. */
export function recordFailure(db: Db, batch: EvidenceBatch, error: string, now: Date): string[] {
  const at = now.toISOString();
  const f = liveFailures(db, now);
  const skip: string[] = [];
  // One forgotten meanwhile has nothing to count.
  for (const e of stillThere(db, batch).evidence) {
    const n = (f[e.id]?.n ?? 0) + 1;
    f[e.id] = { n, error, at };
    if (n >= QUARANTINE_AFTER) {
      f[e.id].skipped = true;
      skip.push(e.id);
    }
  }
  tx(db, () => {
    const mark = db.prepare('UPDATE evidence SET distilled_at = ? WHERE id = ?');
    for (const id of skip) mark.run(`skipped:${at}`, id);
    setSetting(db, FAILURES, JSON.stringify(f));
  });
  return skip;
}

/** A batch that went through clears the count of its messages. */
function clearFailures(db: Db, ids: readonly string[]): void {
  const f = learnFailures(db);
  if (!ids.some((id) => id in f)) return;
  for (const id of ids) delete f[id];
  setSetting(db, FAILURES, JSON.stringify(f));
}

/** Forgets the counts of evidence that no longer exists (forgotten, excluded). */
export function pruneFailures(db: Db): void {
  const f = learnFailures(db);
  const ids = Object.keys(f);
  if (!ids.length) return;
  const alive = new Set(getEvidence(db, ids).map((e) => e.id));
  if (ids.every((id) => alive.has(id))) return;
  for (const id of ids) if (!alive.has(id)) delete f[id];
  setSetting(db, FAILURES, JSON.stringify(f));
}

/** Two halves of a batch; a repeat stays with the message it repeats (dupOf), and each half keeps its own context. */
export function splitBatch(b: EvidenceBatch): [EvidenceBatch, EvidenceBatch] {
  const firsts = b.evidence.filter((e) => !b.dupOf?.[e.id]);
  const left = new Set(firsts.slice(0, Math.ceil(firsts.length / 2)).map((e) => e.id));
  const inLeft = (id: string) => left.has(b.dupOf?.[id] ?? id);
  const part = (keep: (id: string) => boolean): EvidenceBatch => {
    const pick = <T>(m?: Record<string, T>) => (m ? Object.fromEntries(Object.entries(m).filter(([id]) => keep(id))) : undefined);
    const out: EvidenceBatch = { evidence: b.evidence.filter((e) => keep(e.id)), context: pick(b.context) ?? {} };
    for (const k of ['pasted', 'dupOf', 'files'] as const) {
      const m = pick(b[k] as Record<string, never> | undefined);
      if (m && Object.keys(m).length) (out as unknown as Record<string, unknown>)[k] = m;
    }
    return out;
  };
  return [part(inLeft), part((id) => !inLeft(id))];
}

/** Distinct messages in a batch (repeats are sent once). */
const sent = (b: EvidenceBatch) => b.evidence.filter((e) => !b.dupOf?.[e.id]).length;

export interface FailedBatch {
  batch: EvidenceBatch;
  error: { error: RunError; message: string };
}

interface Bisected {
  /** Pieces that went through: their messages are learned and marked. */
  learned: ExtractResult[];
  messages: number;
  /** Pieces that still fail. */
  failed: FailedBatch[];
  /** An error that says nothing about the messages (STOP_LEARNING) ended the split: what was not tried is not judged. */
  stopped?: FailedBatch['error'];
}

/**
 * Splits a failing batch in halves and tries each once, then splits a half that fails again, while `budget.calls`
 * lasts. Stops when both halves of a piece fail: the fault is not in one place (or the agent is down), so splitting
 * further would only spend calls.
 */
async function bisect(db: Db, f: FailedBatch, agent: Learner, run: Runner, opts: ExtractOptions, budget: { calls: number }): Promise<Bisected> {
  const out: Bisected = { learned: [], messages: 0, failed: [] };
  const queue = [{ ...f }];
  while (queue.length) {
    const piece = queue.shift()!;
    piece.batch = stillThere(db, piece.batch);
    if (!piece.batch.evidence.length) continue;
    if (sent(piece.batch) < 2 || budget.calls < 2) {
      out.failed.push(piece);
      continue;
    }
    const halves: FailedBatch[] = [];
    for (const half of splitBatch(piece.batch)) {
      const r = await extract(db, half, agent, run, { ...opts, attempts: 1 });
      if (r.gone) continue; // forgotten during the other half's call: nothing was asked
      budget.calls--;
      if (r.error && STOP_LEARNING.includes(r.error.error)) return { ...out, stopped: r.error };
      if (r.error) halves.push({ batch: half, error: r.error });
      else {
        out.learned.push(r);
        out.messages += half.evidence.length;
      }
    }
    if (halves.length === 2) out.failed.push(...halves);
    else queue.push(...halves);
  }
  return out;
}

export interface Settled {
  /**
   * Set when the error is the run's, not a batch's: nothing got through, not even a part of a failing batch (the agent
   * or provider is down), or splitting one hit a limit, the budget or a quit. Batches not settled by then count nothing.
   */
  runWide?: string;
  /** Messages learned from parts of failing batches, and what they gave. */
  learned: number;
  candidates: number;
  dropped: number;
  /** Messages set aside now. */
  quarantined: number;
}

/**
 * After a run's batches: what the failing ones mean. When none went through (`anyOk` false) the first failing batch is
 * split once to tell a broken message from a broken agent (not after a timeout: a hung provider would only time out
 * twice more); if no part goes through, the error is the run's and nothing is counted. Otherwise each failure is
 * counted, and a batch that would be set aside is split first (BISECT_CALLS calls per run in all), so only the part
 * that still fails is. A limit, the budget or a quit during a split ends it all: what is left is tried by a later run.
 */
export async function settleFailures(
  db: Db,
  failed: readonly FailedBatch[],
  anyOk: boolean,
  agent: Learner,
  run: Runner,
  opts: ExtractOptions & { now: Date },
): Promise<Settled> {
  const out: Settled = { learned: 0, candidates: 0, dropped: 0, quarantined: 0 };
  // What was left out since a batch failed is no failure any more.
  failed = failed.map((f) => ({ ...f, batch: stillThere(db, f.batch) })).filter((f) => f.batch.evidence.length);
  if (!failed.length) return out;
  const budget = { calls: BISECT_CALLS };
  const take = (b: Bisected) => {
    out.learned += b.messages;
    for (const r of b.learned) {
      out.candidates += r.candidates.length;
      out.dropped += r.dropped;
    }
  };
  let todo: { f: FailedBatch; split: boolean }[] = failed.map((f) => ({ f, split: false }));
  const runWide = (e: FailedBatch['error']): Settled => ({ ...out, runWide: `${e.error}: ${e.message}` });
  let ok = anyOk;
  if (!ok) {
    const [first, ...rest] = failed;
    if (first!.error.error !== 'timeout') {
      const b = await bisect(db, first!, agent, run, opts, budget);
      take(b);
      if (b.stopped) return runWide(b.stopped);
      ok = b.learned.length > 0;
      todo = [...b.failed.map((f) => ({ f, split: true })), ...rest.map((f) => ({ f, split: false }))];
    }
    if (!ok) return runWide(first!.error);
  }
  for (const { f, split } of todo) {
    let pieces = [f];
    if (!split && wouldQuarantine(db, f.batch, opts.now)) {
      const b = await bisect(db, f, agent, run, opts, budget);
      take(b);
      if (b.stopped) return runWide(b.stopped);
      pieces = b.failed;
    }
    for (const p of pieces) out.quarantined += recordFailure(db, p.batch, `${p.error.error}: ${p.error.message}`, opts.now).length;
  }
  return out;
}

/** Drops evidence that no longer exists from pending candidates; a candidate left with none is deleted. */
export function pruneCandidates(db: Db): number {
  let removed = 0;
  tx(db, () => {
    for (const c of listCandidates(db, 'pending')) {
      const alive = getEvidence(db, c.evidenceIds).map((e) => e.id);
      if (alive.length === c.evidenceIds.length) continue;
      if (!alive.length) {
        db.prepare('DELETE FROM candidates WHERE id = ?').run(c.id);
        removed++;
      } else db.prepare('UPDATE candidates SET evidence_ids = ? WHERE id = ?').run(JSON.stringify(c.evidenceIds.filter((id) => alive.includes(id))), c.id);
    }
    pruneFailures(db);
  });
  return removed;
}

interface CandidateRow {
  id: string;
  domain: DomainId;
  type: Candidate['type'];
  scope: Candidate['scope'];
  text: string;
  evidence_ids: string;
  confidence: number;
  status: Candidate['status'];
  conflicts_with: string | null;
  related_to?: string | null;
  combines?: string | null;
  similar_to?: string | null;
  not_similar?: string | null;
  promotion_of: string | null;
  created_at: string;
  paths?: string | null;
  imported?: string | null;
}

export interface StoredCandidate extends Candidate {
  promotionOf?: string;
  /** Accepted rule the model judged this restates (dedupe.ts); shown with a one-click attach. */
  similarTo?: string;
  /** Accepted rules the developer said this is not the same as. */
  notSimilar?: string[];
  createdAt: string;
}

export function rowToCandidate(r: CandidateRow): StoredCandidate {
  const c: StoredCandidate = {
    id: r.id, domain: r.domain, type: r.type, scope: r.scope, text: r.text,
    evidenceIds: JSON.parse(r.evidence_ids), confidence: r.confidence, status: r.status, createdAt: r.created_at,
  };
  if (r.conflicts_with) c.conflictsWith = r.conflicts_with;
  if (r.related_to) c.relatedTo = r.related_to;
  if (r.combines) c.combines = JSON.parse(r.combines);
  if (r.promotion_of) c.promotionOf = r.promotion_of;
  if (r.similar_to) c.similarTo = r.similar_to;
  if (r.not_similar) c.notSimilar = JSON.parse(r.not_similar);
  if (r.paths) c.paths = JSON.parse(r.paths);
  if (r.imported) c.imported = r.imported;
  return c;
}

/**
 * What the developer rejected, newest first and each once, for the extraction prompt: a habit they turned down is not
 * suggested again in other words. Rules they deleted count too (kept as rejected `deleted-` rows).
 */
export function rejectedTexts(db: Db): string[] {
  const rows = db.prepare("SELECT text FROM candidates WHERE status = 'rejected' ORDER BY updated_at DESC, rowid DESC").all() as { text: string }[];
  return [...new Set(rows.map((r) => r.text.replace(/\s+/g, ' ').trim()).filter(Boolean))];
}

/**
 * Suggestions left undecided `days` days with nothing said about them since leave the Inbox (status `expired`), with
 * what is folded under them. "Since" counts from the newer of when it was suggested and its newest quote, so a
 * rebuild that relearns old history does not expire what it just found. An imported one stays: it was put there on
 * purpose, and nothing would suggest it again. Unlike a rejection, an expired suggestion
 * blocks nothing: if the habit comes up again it is suggested afresh. Returns how many top-level suggestions left.
 */
export function expireCandidates(db: Db, days: number, now: Date): number {
  if (days <= 0) return 0;
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const all = listCandidates(db, 'pending');
  const ids = new Set(all.map((c) => c.id));
  const newest = db.prepare(`SELECT MAX(ts) AS ts FROM evidence WHERE id IN (SELECT value FROM json_each(?))`);
  const old = all.filter((c) => {
    if (c.imported) return false;
    // Members are decided with what they are folded under.
    if (c.relatedTo && c.relatedTo !== c.id && ids.has(c.relatedTo)) return false;
    if (c.createdAt >= cutoff) return false;
    const ts = (newest.get(JSON.stringify(c.evidenceIds)) as { ts: string | null }).ts;
    return !ts || ts < cutoff;
  });
  if (!old.length) return 0;
  const gone = new Set(old.map((c) => c.id));
  const ts = now.toISOString();
  tx(db, () => {
    const set = db.prepare("UPDATE candidates SET status = 'expired', updated_at = ? WHERE id = ? AND status = 'pending'");
    for (const c of all) if (gone.has(c.id) || (c.relatedTo && gone.has(c.relatedTo))) set.run(ts, c.id);
  });
  return old.length;
}

/** How many quotes a suggestion needs before it is shown for review, unless config minQuotes says otherwise. */
export const MIN_QUOTES = 4;

/**
 * A pending candidate held back from review: it rests on fewer than MIN_QUOTES quotes, which is too little to tell a
 * standard from a passing remark. It is not lost; when a later scan merges more evidence into it, it comes back on its
 * own. Promotions, imported rules and red lines (one warning about irreversible harm is enough) always show.
 */
export const isWaiting = (c: Pick<StoredCandidate, 'evidenceIds' | 'promotionOf' | 'type' | 'imported'>, minQuotes = MIN_QUOTES): boolean =>
  !c.promotionOf && !c.imported && c.type !== 'redline' && c.evidenceIds.length < minQuotes;

export function listCandidates(db: Db, status?: Candidate['status']): StoredCandidate[] {
  const rows = status
    ? db.prepare('SELECT * FROM candidates WHERE status = ? ORDER BY created_at, rowid').all(status)
    : db.prepare('SELECT * FROM candidates ORDER BY created_at, rowid').all();
  return (rows as unknown as CandidateRow[]).map(rowToCandidate);
}

/** The suggestions learning works on: not promotions, not what is folded under a combined rule, and nothing imported. */
export const learnedPending = (db: Db): StoredCandidate[] => listCandidates(db, 'pending').filter((c) => !c.promotionOf && !c.relatedTo && !c.imported);
