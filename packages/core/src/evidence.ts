/** Evidence rows: reading them (quotes, estimates) and recording the user's rule edits as evidence. */
import { randomUUID } from 'node:crypto';
import { tx, type Db } from './db.js';
import type { EvidenceBatch } from './distill/batch.js';
import { pruneCandidates } from './distill/extract.js';
import { redact } from './redact.js';
import type { Evidence } from './types.js';

/**
 * Records one `edit` evidence row, a rule the user reworded, and returns its id. It backs the rule as a quote and is
 * never learned from (distill reads LEARNED_KINDS only). The text is redacted here; `ref` points at the source.
 */
export function recordEditEvidence(db: Db, e: { text: string; ref: string; ts: string }): string {
  const id = `edit-${randomUUID()}`;
  db.prepare(
    `INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, distilled_at) VALUES (?, 'edit', ?, 'justlikeme', ?, ?, NULL, NULL, ?, ?)`,
  ).run(id, redact(e.text).text, e.ts, e.ref, e.ts, e.ts);
  return id;
}

/**
 * Forgets prompts that turned out not to be the user's words: the rows go, and so do the quotes they gave accepted
 * rules and pending suggestions (a suggestion left with none goes too).
 */
export function forgetEvidence(db: Db, ids: readonly string[]): void {
  const drop = new Set(ids);
  tx(db, () => {
    const del = db.prepare('DELETE FROM evidence WHERE id = ?');
    for (const id of drop) del.run(id);
    const rows = db.prepare('SELECT id, evidence_ids FROM rules_meta').all() as { id: string; evidence_ids: string }[];
    const upd = db.prepare('UPDATE rules_meta SET evidence_ids = ? WHERE id = ?');
    for (const r of rows) {
      const ev = JSON.parse(r.evidence_ids) as string[];
      if (ev.some((e) => drop.has(e))) upd.run(JSON.stringify(ev.filter((e) => !drop.has(e))), r.id);
    }
  });
  pruneCandidates(db);
}

/** Quotes accepted rules still point at that are gone (forgotten by an older version): dropped. Returns how many. */
export function pruneRuleEvidence(db: Db): number {
  const alive = db.prepare('SELECT 1 FROM evidence WHERE id = ?');
  const upd = db.prepare('UPDATE rules_meta SET evidence_ids = ? WHERE id = ?');
  let n = 0;
  tx(db, () => {
    for (const r of db.prepare('SELECT id, evidence_ids FROM rules_meta').all() as { id: string; evidence_ids: string }[]) {
      const ev = JSON.parse(r.evidence_ids) as string[];
      const keep = ev.filter((e) => alive.get(e));
      if (keep.length !== ev.length) {
        upd.run(JSON.stringify(keep), r.id);
        n += ev.length - keep.length;
      }
    }
  });
  return n;
}

export interface EvidenceRow extends Evidence {
  sessionId: string | null;
  context: string | null;
}

export function getEvidence(db: Db, ids: string[]): EvidenceRow[] {
  if (!ids.length) return [];
  const q = `SELECT id, kind, text, project, ts, ref, session_id AS sessionId, context FROM evidence WHERE id IN (${ids.map(() => '?').join(',')})`;
  return db.prepare(q).all(...ids) as unknown as EvidenceRow[];
}

/**
 * A batch without the messages forgotten since it was made (their project or session was left out, say). When the
 * first of the messages that say the same goes, the next one is sent in its place.
 */
export function stillThere(db: Db, b: EvidenceBatch): EvidenceBatch {
  const alive = new Set(getEvidence(db, b.evidence.map((e) => e.id)).map((e) => e.id));
  if (b.evidence.every((e) => alive.has(e.id))) return b;
  const kept = <T>(m: Record<string, T> | undefined) => m && Object.fromEntries(Object.entries(m).filter(([id]) => alive.has(id)));
  /** The message sent for each one that repeats another: the first of them that is left. */
  const first = new Map<string, string>();
  const dupOf: Record<string, string> = {};
  const evidence = b.evidence.filter((e) => alive.has(e.id));
  for (const { id } of evidence) {
    const said = b.dupOf?.[id] ?? id;
    if (first.has(said)) dupOf[id] = first.get(said)!;
    else first.set(said, id);
  }
  return { evidence, context: kept(b.context)!, dupOf, ...(b.pasted ? { pasted: kept(b.pasted) } : {}), ...(b.files ? { files: kept(b.files) } : {}) };
}

export function estimate(db: Db, since: string): { sessions: number; prompts: number; chars: number } {
  const r = db
    .prepare(
      `SELECT COUNT(DISTINCT session_id) AS sessions, COUNT(*) AS prompts, COALESCE(SUM(LENGTH(text)), 0) AS chars
       FROM evidence WHERE kind = 'prompt' AND ts >= ?`,
    )
    .get(since) as { sessions: number; prompts: number; chars: number };
  return { sessions: Number(r.sessions), prompts: Number(r.prompts), chars: Number(r.chars) };
}
