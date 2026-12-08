import { tx, type Db } from '../db.js';
import { recordEditEvidence } from '../evidence.js';
import type { DomainId, Rule, Scope } from '../types.js';
import { rowToCandidate } from './extract.js';
import { settleFamily } from './families.js';
import { FALLBACK, isPlaybook } from '../playbooks/registry.js';
import { normalizePaths, redundantScope } from '../playbooks/scope.js';

/**
 * Accepting a rule applies it at the default minConfidence (config 0.5), however few quotes it has. Above the floor
 * the score is the evidence (store.addEvidence scores again as quotes arrive, never lower), so a minConfidence over
 * 0.6 keeps back the accepted rules with little support until they are said again.
 */
const ACCEPTED_FLOOR = 0.6;

/**
 * How an accepted suggestion that contradicts an accepted rule is settled: `replace` deletes that rule, `keep-both`
 * keeps it. Without one, Core.review refuses to accept it.
 */
export type Resolve = 'replace' | 'keep-both';

export type ReviewAction =
  | { kind: 'accept'; resolve?: Resolve }
  | { kind: 'edit'; text: string; resolve?: Resolve }
  /** Where it applies; with `paths`, also its path limits (null or [] clears them). */
  | { kind: 'scope'; scope: Scope; paths?: string[] | null }
  /** Files the suggestion under another playbook (a combined rule takes what it was written from along). */
  | { kind: 'domain'; domain: DomainId }
  | { kind: 'reject' }
  /**
   * Same as this accepted rule: its quotes go to the rule and the suggestion goes away. With `text`, the rule is also
   * rewritten to it (the developer merged the two wordings). Core.review does the rule side.
   */
  | { kind: 'attach'; ruleId: string; text?: string }
  /** Not the same as this accepted rule: stop suggesting it. */
  | { kind: 'not-similar'; ruleId: string };

export function review(db: Db, id: string, action: ReviewAction, upsert: (rule: Rule) => void): Rule | null {
  const row = db.prepare("SELECT * FROM candidates WHERE id = ? AND status = 'pending'").get(id);
  if (!row) return null;
  const c = rowToCandidate(row as never);
  const ts = new Date().toISOString();

  if (action.kind === 'reject') {
    tx(db, () => {
      db.prepare("UPDATE candidates SET status = 'rejected', updated_at = ? WHERE id = ?").run(ts, id);
      // Rejecting a combined rule brings back the suggestions it stood for, to review one by one.
      if (c.combines) db.prepare("UPDATE candidates SET related_to = NULL, updated_at = ? WHERE related_to = ? AND status = 'pending'").run(ts, id);
    });
    return null;
  }
  if (action.kind === 'attach') {
    tx(db, () => {
      if (c.combines) settleFamily(db, id, ts);
      db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'").run(id);
    });
    return null;
  }
  if (action.kind === 'not-similar') {
    const not = [...new Set([...(c.notSimilar ?? []), action.ruleId])];
    db.prepare('UPDATE candidates SET not_similar = ?, similar_to = CASE WHEN similar_to = ? THEN NULL ELSE similar_to END, updated_at = ? WHERE id = ?').run(JSON.stringify(not), action.ruleId, ts, id);
    return null;
  }
  if (action.kind === 'scope') {
    if (action.paths === undefined) db.prepare('UPDATE candidates SET scope = ?, updated_at = ? WHERE id = ?').run(action.scope, ts, id);
    else {
      const paths = normalizePaths(action.paths);
      db.prepare('UPDATE candidates SET scope = ?, paths = ?, updated_at = ? WHERE id = ?').run(action.scope, paths ? JSON.stringify(paths) : null, ts, id);
    }
    return null;
  }
  if (action.kind === 'domain') {
    tx(db, () => {
      const rows = db.prepare("SELECT id, scope FROM candidates WHERE (id = ? OR related_to = ?) AND status = 'pending'").all(id, id) as { id: string; scope: string }[];
      // Filed under a testing playbook, a scope that only names its platform says nothing more (as editRule does).
      const q = db.prepare('UPDATE candidates SET domain = ?, scope = ?, updated_at = ? WHERE id = ?');
      for (const r of rows) q.run(action.domain, redundantScope(action.domain, r.scope) ? 'global' : r.scope, ts, r.id);
    });
    return null;
  }

  return tx(db, () => {
    const evidenceIds = [...c.evidenceIds];
    // A promotion made from a still-pending candidate becomes the rule with that candidate's id; fold the source in
    // (its evidence too) so accepting it later cannot overwrite the promoted rule with the old scope.
    if (c.promotionOf) {
      const src = db.prepare("SELECT * FROM candidates WHERE id = ? AND status = 'pending'").get(c.promotionOf);
      if (src) {
        for (const e of rowToCandidate(src as never).evidenceIds) if (!evidenceIds.includes(e)) evidenceIds.push(e);
        db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'").run(c.promotionOf);
      }
    }
    let text = c.text;
    if (action.kind === 'edit' && action.text.trim() && action.text.trim() !== c.text) {
      text = action.text.trim();
      const evId = recordEditEvidence(db, { text: `Edited rule from "${c.text}" to "${text}"`, ref: `candidate:${id}`, ts });
      evidenceIds.push(evId);
    }
    db.prepare("UPDATE candidates SET status = 'accepted', text = ?, evidence_ids = ?, updated_at = ? WHERE id = ?").run(text, JSON.stringify(evidenceIds), ts, id);
    // Accepting a combined rule settles the suggestions it stood for.
    if (c.combines) settleFamily(db, id, ts);
    const rule: Rule = {
      id: c.promotionOf ?? c.id,
      // A suggestion filed under a playbook deleted since (e.g. while learning was still running) is not lost unseen.
      domain: isPlaybook(db, c.domain) ? c.domain : FALLBACK,
      type: c.type,
      scope: c.scope,
      ...(c.paths ? { paths: c.paths } : {}),
      text,
      evidenceIds,
      // The user's approval is strong evidence: make sure an accepted rule clears the default apply threshold.
      confidence: Math.max(c.confidence, ACCEPTED_FLOOR),
      updatedAt: ts,
    };
    upsert(rule);
    return rule;
  });
}
