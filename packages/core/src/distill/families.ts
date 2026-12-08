/**
 * Combined rules and the suggestions folded under them (related_to). A combined rule can itself be folded under a
 * newer one, so these walk the whole family, not just direct members.
 */
import type { Db } from '../db.js';

const DESCENDANTS = `WITH RECURSIVE d(id) AS (
  SELECT id FROM candidates WHERE related_to = ?
  UNION SELECT c.id FROM candidates c JOIN d ON c.related_to = d.id
)`;

/** Accepting a combined rule settles everything folded under it, at any depth. */
export function settleFamily(db: Db, id: string, ts: string): void {
  db.prepare(`${DESCENDANTS} UPDATE candidates SET status = 'rejected', updated_at = ? WHERE id IN (SELECT id FROM d) AND status = 'pending'`).run(id, ts);
}

/** Moves the suggestions folded under `from` to `to` (a combined rule that is merged away keeps its members). */
export function refold(db: Db, from: string, to: string, ts: string): string[] {
  const ids = (db.prepare("SELECT id FROM candidates WHERE related_to = ? AND status = 'pending'").all(from) as { id: string }[]).map((r) => r.id);
  if (!ids.length) return [];
  db.prepare("UPDATE candidates SET related_to = ?, updated_at = ? WHERE related_to = ? AND status = 'pending'").run(to, ts, from);
  const row = db.prepare('SELECT combines FROM candidates WHERE id = ?').get(to) as { combines: string | null } | undefined;
  const combines = [...new Set([...(row?.combines ? (JSON.parse(row.combines) as string[]) : []), ...ids])].filter((x) => x !== from);
  db.prepare('UPDATE candidates SET combines = ?, updated_at = ? WHERE id = ?').run(JSON.stringify(combines), ts, to);
  return ids;
}

/**
 * Repairs suggestions folded under a rule that is no longer pending (left by older versions): if the family ends in
 * an accepted rule they are settled by it; otherwise (rejected by the developer, or deleted) they come back to be
 * reviewed one by one. Returns how many were settled and how many came back.
 */
export function repairOrphans(db: Db, ts: string): { settled: number; unfolded: number; flattened: number } {
  const total = { settled: 0, unfolded: 0, flattened: 0 };
  // Settling one level can leave the next level orphaned, so repeat until nothing changes.
  for (let round = 0; round < 20; round++) {
    const r = repairOnce(db, ts);
    total.settled += r.settled;
    total.unfolded += r.unfolded;
    total.flattened += r.flattened;
    if (!r.settled && !r.unfolded && !r.flattened) break;
  }
  return total;
}

function repairOnce(db: Db, ts: string): { settled: number; unfolded: number; flattened: number } {
  // A combined rule folded under another pending one (nesting from older versions): its members move up and it goes.
  const nested = db
    .prepare(
      `SELECT DISTINCT p.id, p.related_to FROM candidates c JOIN candidates p ON p.id = c.related_to
       JOIN candidates g ON g.id = p.related_to
       WHERE c.status = 'pending' AND p.status = 'pending' AND g.status = 'pending'`,
    )
    .all() as { id: string; related_to: string }[];
  for (const n of nested) {
    refold(db, n.id, n.related_to, ts);
    db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'").run(n.id);
  }
  const status = db.prepare('SELECT status, related_to FROM candidates WHERE id = ?');
  const orphans = db
    .prepare(
      `SELECT c.id, c.related_to FROM candidates c LEFT JOIN candidates p ON p.id = c.related_to
       WHERE c.status = 'pending' AND c.related_to IS NOT NULL AND (p.id IS NULL OR p.status <> 'pending')`,
    )
    .all() as { id: string; related_to: string }[];
  let settled = 0;
  let unfolded = 0;
  for (const o of orphans) {
    // Walk up: a parent rejected because a rule above it was accepted points at that rule.
    let cur: string | null = o.related_to;
    let accepted = false;
    for (let hops = 0; cur && hops < 20; hops++) {
      const p = status.get(cur) as { status: string; related_to: string | null } | undefined;
      if (!p) break;
      if (p.status === 'accepted') {
        accepted = true;
        break;
      }
      cur = p.related_to;
    }
    if (accepted) {
      db.prepare("UPDATE candidates SET status = 'rejected', updated_at = ? WHERE id = ?").run(ts, o.id);
      settled++;
    } else {
      db.prepare('UPDATE candidates SET related_to = NULL, updated_at = ? WHERE id = ?').run(ts, o.id);
      unfolded++;
    }
  }
  return { settled, unfolded, flattened: nested.length };
}
