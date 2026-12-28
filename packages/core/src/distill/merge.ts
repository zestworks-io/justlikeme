import { randomUUID } from 'node:crypto';
import { getSetting, setSetting, tx, type Db } from '../db.js';
import { getEvidence } from '../evidence.js';
import type { Rule } from '../types.js';
import { listCandidates, rowToCandidate, type StoredCandidate } from './extract.js';
import { score } from './score.js';
import { repairOrphans, settleFamily } from './families.js';
import { projectKey } from '../projects.js';
import { normalizePaths, pathsOverlap } from '../playbooks/scope.js';

/** Same path limits (none equals none): only then are two rules the same rule. */
const samePaths = (a?: readonly string[], b?: readonly string[]) => (normalizePaths(a) ?? []).join(',') === (normalizePaths(b) ?? []).join(',');

const SAME_RULE = 0.6;
const PROMOTE_AT_PROJECTS = 3;
/** Pending suggestions already widened to all projects, so one the developer narrowed again stays narrowed. */
const WIDENED_KEY = 'merge:widened';

const NEGATION_WORDS = new Set(['never', 'not', "don't", 'dont', 'no', 'avoid', 'stop', 'without']);
// Chinese negation markers: 不要/别/不用/不需要 = "don't / no need to", 禁止 = "forbidden", 不 = "not".
const NEGATION_CJK = /不要|不用|不需要|别|禁止|不/;

/**
 * The words of each text compared lately: every suggestion is compared with every rule each time the Inbox is listed,
 * so the same few hundred texts come up thousands of times. Dropped when full.
 */
interface Words { list: readonly string[]; set: ReadonlySet<string> }
const tokenCache = new Map<string, Words>();
const TOKEN_CACHE_MAX = 5000;

function tokens(text: string): Words {
  const hit = tokenCache.get(text);
  if (hit) return hit;
  const list: string[] = [];
  const lower = text.toLowerCase();
  for (const m of lower.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]|[\p{L}\p{N}']+/gu)) list.push(m[0]);
  const out = { list, set: new Set(list) };
  if (tokenCache.size >= TOKEN_CACHE_MAX) tokenCache.clear();
  tokenCache.set(text, out);
  return out;
}

/**
 * Whether a rule tells the agent NOT to do something. Rules are imperatives, so that is decided by how the rule
 * starts ("Never…", "Don't…", "Avoid…", "不要…"); a "no" or "not" later in the sentence ("…and no internal details")
 * is part of what to do, not the direction of the rule.
 */
const LEAD_NEGATION = /^(?:never|not|no|avoid|stop|without|do not|don['’]?t|do ?n['’]?t)\b/i;
const LEAD_NEGATION_CJK = new RegExp(`^(?:${NEGATION_CJK.source})`);
// A leading condition ("When testing on the phone, never…", "测试时，不要…") is skipped: the rule starts after it.
const LEAD_CONDITION = /^(?:when|whenever|if|before|after|while|during|once|for|in|on)\b[^,:;]{1,120}[,:;]\s*/i;
const LEAD_CONDITION_CJK = /^(?:当|在|如果|每次|测试|发布)[^，,：:；;]{0,40}(?:时|前|后|的时候)[，,：:]\s*/;
export function negated(text: string): boolean {
  const t = text.trim().replace(/^[\s"'“”‘’*•\-–—]+/, '').replace(LEAD_CONDITION, '').replace(LEAD_CONDITION_CJK, '');
  return LEAD_NEGATION_CJK.test(t) || LEAD_NEGATION.test(t);
}

function jaccard(A: ReadonlySet<string>, B: ReadonlySet<string>): number {
  if (!A.size && !B.size) return 1;
  let inter = 0;
  for (const t of A) if (B.has(t)) inter++;
  return inter / (A.size + B.size - inter);
}

/** Longest common subsequence length. */
function lcs(a: readonly string[], b: readonly string[]): number {
  let prev = new Array<number>(b.length + 1).fill(0);
  for (let i = 1; i <= a.length; i++) {
    const cur = new Array<number>(b.length + 1).fill(0);
    for (let j = 1; j <= b.length; j++) cur[j] = a[i - 1] === b[j - 1] ? prev[j - 1] + 1 : Math.max(prev[j], cur[j - 1]);
    prev = cur;
  }
  return prev[b.length];
}

/** Whether the words both texts share come in a different order ("pnpm, not npm" against "npm, not pnpm"). */
function reordered(a: Words, b: Words): boolean {
  const sa = a.list.filter((t) => b.set.has(t));
  const sb = b.list.filter((t) => a.set.has(t));
  return lcs(sa, sb) < Math.min(sa.length, sb.length);
}

/** The most a reordering of shared words scores: below SAME_RULE and the Inbox's "looks like" (core.ts SIMILAR_WORDS). */
const REORDERED_MAX = 0.35;

/**
 * Order-aware token similarity: Jaccard over tokens (CJK per character, other scripts per word), capped at
 * REORDERED_MAX when the shared words come in another order, since swapping them can flip the meaning. Reworded
 * paraphrases that move words around are left to the model's pass (dedupe.ts).
 */
export function similar(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  const j = jaccard(ta.set, tb.set);
  return j > REORDERED_MAX && reordered(ta, tb) ? REORDERED_MAX : j;
}

/** A rule and a procedure saying the same thing may merge; environment notes and red lines only with their own type. */
export const kindOf = (t: Rule['type']) => (t === 'procedure' ? 'rule' : t);

type Comparable = { domain: string; type: Rule['type']; scope: string; text: string; paths?: readonly string[] };
/** The test every token-level merge uses: same area, kind, scope, path limits and direction, and similar words in order. */
export function sameRule(a: Comparable, b: Comparable, o: { anyScope?: boolean } = {}): boolean {
  return (
    a.domain === b.domain &&
    kindOf(a.type) === kindOf(b.type) &&
    (o.anyScope || a.scope === b.scope) &&
    samePaths(a.paths, b.paths) &&
    negated(a.text) === negated(b.text) &&
    similar(a.text, b.text) >= SAME_RULE
  );
}

/** Similarity with negation words removed — used to spot "do X" vs "don't do X". */
/**
 * A suggestion restating one the developer rejected, filed under another scope (`global` again as `has:web`), with path
 * limits, or as another kind (a rule again as a red line). Environment notes are facts, not habits: only those match
 * each other.
 */
export function sameRejected(rejected: Comparable, c: Comparable): boolean {
  return (
    rejected.domain === c.domain &&
    (rejected.type === 'environment') === (c.type === 'environment') &&
    negated(rejected.text) === negated(c.text) &&
    similar(rejected.text, c.text) >= SAME_RULE
  );
}

function similarIgnoringNegation(a: string, b: string): number {
  const strip = (t: string) => new Set(tokens(t.replace(/不要|不用|不需要|别|禁止/g, '')).list.filter((x) => !NEGATION_WORDS.has(x) && !x.endsWith("n't") && x !== '不'));
  return jaccard(strip(a), strip(b));
}

/** "Do X" against "don't do X" about the same thing: opposite direction, mostly the same words otherwise. */
export function contradicts(a: string, b: string): boolean {
  return negated(a) !== negated(b) && similarIgnoringNegation(a, b) >= SAME_RULE;
}

function projectsOf(db: Db, ids: string[]): Set<string> {
  return new Set(getEvidence(db, ids).map((e) => projectKey(e.project)));
}

export interface MergeOptions {
  rules?: Rule[];
  onRuleEvidence?: (ruleId: string, evidenceIds: string[]) => void;
  now?: Date;
}

export function mergeCandidates(db: Db, opts: MergeOptions = {}): { merged: number; conflicts: number; promotions: number } {
  const now = opts.now ?? new Date();
  const ts = now.toISOString();
  let merged = 0;
  let conflicts = 0;
  let promotions = 0;

  tx(db, () => {
    const rejected = listCandidates(db, 'rejected');
    const setStatus = db.prepare('UPDATE candidates SET status = ?, updated_at = ? WHERE id = ?');
    const del = db.prepare('DELETE FROM candidates WHERE id = ?');

    // 0. Suggestions folded under a rule that is no longer pending are settled or brought back (families.ts).
    repairOrphans(db, ts);

    // 1. Rejected stays rejected; matches of accepted rules feed the rule.
    // An imported one is never folded away: it waits for the developer.
    let pending = listCandidates(db, 'pending').filter((c) => !c.promotionOf && !c.imported);
    for (const c of pending) {
      // The same words and direction as merging (rejecting "use pnpm, not npm" never hides "use npm, not pnpm"), but
      // whatever the scope, path limits or kind of rule it is restated as: a rejection holds for the habit.
      if (rejected.some((r) => sameRejected(r, c))) {
        setStatus.run('rejected', ts, c.id);
        continue;
      }
      // A global rule takes restatements made for one project too.
      const rule = opts.rules?.find((r) => sameRule(r, c, { anyScope: r.scope === 'global' }));
      if (rule) {
        opts.onRuleEvidence?.(rule.id, c.evidenceIds);
        // A combined rule: what is folded under it is settled by that rule too, and does not come back one by one.
        if (c.combines) settleFamily(db, c.id, ts);
        del.run(c.id);
        merged++;
      }
    }

    // 2. Merge similar same-polarity pending candidates of the same area, kind and scope.
    pending = listCandidates(db, 'pending').filter((c) => !c.promotionOf && !c.imported);
    const parent = new Map(pending.map((c) => [c.id, c.id]));
    const find = (id: string): string => (parent.get(id) === id ? id : find(parent.get(id)!));
    for (let i = 0; i < pending.length; i++)
      for (let j = i + 1; j < pending.length; j++) {
        const a = pending[i];
        const b = pending[j];
        if (sameRule(a, b)) parent.set(find(b.id), find(a.id));
      }
    const groups = new Map<string, StoredCandidate[]>();
    for (const c of pending) groups.set(find(c.id), [...(groups.get(find(c.id)) ?? []), c]);
    const update = db.prepare('UPDATE candidates SET text = ?, evidence_ids = ?, confidence = ?, updated_at = ? WHERE id = ?');
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      // Keep the best-supported text: most evidence, then confidence, then newest (as dedupe.ts does).
      group.sort((x, y) => y.evidenceIds.length - x.evidenceIds.length || y.confidence - x.confidence || y.createdAt.localeCompare(x.createdAt));
      const keep = group[0];
      const ids = [...new Set(group.flatMap((g) => g.evidenceIds))];
      update.run(keep.text, JSON.stringify(ids), score(getEvidence(db, ids), now), ts, keep.id);
      for (const g of group.slice(1)) {
        del.run(g.id);
        merged++;
      }
    }

    // 3. Opposite polarity on the same subject → conflict on both sides.
    pending = listCandidates(db, 'pending').filter((c) => !c.promotionOf);
    const setConflict = db.prepare('UPDATE candidates SET conflicts_with = ?, updated_at = ? WHERE id = ?');
    // A pair flagged earlier that points the same way with mostly the same words is not a conflict (an older,
    // looser negation check flagged "…and no internal details" against "…leave out internal details"): unflag it.
    const byId = new Map(pending.map((c) => [c.id, c]));
    for (const a of pending) {
      const b = a.conflictsWith ? byId.get(a.conflictsWith) : undefined;
      if (!b || negated(a.text) !== negated(b.text) || similarIgnoringNegation(a.text, b.text) < SAME_RULE) continue;
      setConflict.run(null, ts, a.id);
      setConflict.run(null, ts, b.id);
      a.conflictsWith = b.conflictsWith = undefined;
    }
    for (let i = 0; i < pending.length; i++)
      for (let j = i + 1; j < pending.length; j++) {
        const a = pending[i];
        const b = pending[j];
        if (a.domain !== b.domain || !pathsOverlap(a.paths, b.paths) || !contradicts(a.text, b.text)) continue;
        if (a.conflictsWith === b.id && b.conflictsWith === a.id) continue;
        setConflict.run(b.id, ts, a.id);
        setConflict.run(a.id, ts, b.id);
        conflicts++;
      }

    // 4. Promotion to global when evidence spans enough projects. An accepted rule gets a "use everywhere?" suggestion
    // next to it; a pending suggestion is simply widened to all projects, since a second card with the same text
    // would read as a duplicate (the developer can still narrow it with the scope picker; it is widened only once).
    const rulesById = new Map((opts.rules ?? []).map((r) => [r.id, r]));
    const widened = new Set<string>(JSON.parse(getSetting(db, WIDENED_KEY) ?? '[]'));
    const setScope = db.prepare('UPDATE candidates SET scope = ?, updated_at = ? WHERE id = ?');
    const widen = (c: { id: string; scope: string }) => {
      if (c.scope !== 'global') setScope.run('global', ts, c.id);
      widened.add(c.id);
    };
    // Promotions go stale: the source may have been merged away, accepted, widened, or given a global scope since.
    const sourceRow = db.prepare('SELECT * FROM candidates WHERE id = ?');
    for (const p of listCandidates(db, 'pending').filter((c) => c.promotionOf)) {
      const rule = rulesById.get(p.promotionOf!);
      if (rule && rule.scope !== 'global') continue;
      const row = sourceRow.get(p.promotionOf!);
      const src = row ? rowToCandidate(row as never) : undefined;
      if (!rule && src?.status === 'pending') {
        // Fold the promotion into its pending source, which takes its evidence and the global scope.
        const ids = [...new Set([...src.evidenceIds, ...p.evidenceIds])];
        db.prepare('UPDATE candidates SET evidence_ids = ?, confidence = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(ids), score(getEvidence(db, ids), now), ts, src.id);
        widen(src);
      } else if (rule) opts.onRuleEvidence?.(rule.id, p.evidenceIds.filter((e) => !rule.evidenceIds.includes(e)));
      del.run(p.id);
    }
    const existingPromos = new Set(
      // Expired ones count too: a promotion only restates its rule's own quotes, so it would come back unchanged.
      (db.prepare('SELECT promotion_of FROM candidates WHERE promotion_of IS NOT NULL').all() as { promotion_of: string }[]).map((r) => r.promotion_of),
    );
    const insPromo = db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, promotion_of, created_at, updated_at)
       VALUES (?, ?, ?, 'global', ?, ?, ?, 'pending', ?, ?, ?)`,
    );
    for (const c of listCandidates(db, 'pending').filter((x) => !x.promotionOf)) {
      if (c.scope === 'global' || widened.has(c.id)) continue;
      if (projectsOf(db, c.evidenceIds).size < PROMOTE_AT_PROJECTS) continue;
      widen(c);
      promotions++;
    }
    for (const s of opts.rules ?? []) {
      if (s.scope === 'global' || existingPromos.has(s.id)) continue;
      if (projectsOf(db, s.evidenceIds).size < PROMOTE_AT_PROJECTS) continue;
      insPromo.run(randomUUID(), s.domain, s.type, s.text, JSON.stringify(s.evidenceIds), score(getEvidence(db, s.evidenceIds), now), s.id, ts, ts);
      existingPromos.add(s.id);
      promotions++;
    }
    setSetting(db, WIDENED_KEY, JSON.stringify([...widened].filter((id) => sourceRow.get(id))));
  });
  return { merged, conflicts, promotions };
}

/** Pending conflict pairs, newer candidate first. */
export function conflictPairs(db: Db): [StoredCandidate, StoredCandidate][] {
  const pending = listCandidates(db, 'pending');
  const byId = new Map(pending.map((c) => [c.id, c]));
  const out: [StoredCandidate, StoredCandidate][] = [];
  const seen = new Set<string>();
  for (const c of pending) {
    if (!c.conflictsWith || seen.has(c.id)) continue;
    const other = byId.get(c.conflictsWith);
    if (!other) continue;
    seen.add(c.id);
    seen.add(other.id);
    out.push(c.createdAt >= other.createdAt ? [c, other] : [other, c]);
  }
  return out;
}
