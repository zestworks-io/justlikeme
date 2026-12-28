/**
 * What the Inbox asks, and in which order: one place for the app (packages/ui) and `jlm review`. No imports, so the
 * UI can bundle it: nothing here may need Node or the rest of core.
 */

/** What the order looks at, as both the service's list and the UI hold a suggestion. */
export interface Orderable {
  id: string;
  type: string;
  confidence: number;
  /** How many quotes back it, or the quotes' ids where the list carries those. */
  evidenceCount?: number;
  evidenceIds?: readonly string[];
  createdAt?: string;
  relatedTo?: string;
  combines?: readonly string[];
  conflictsRule?: unknown;
  similar?: unknown;
  imported?: string;
}

/** How many rules the Inbox shows at a time, and how many of those may be red lines, so they cannot crowd out the rest. */
const REVIEW_BATCH = 10;
const REDLINES_PER_BATCH = 3;

const quotes = (c: Orderable) => c.evidenceCount ?? c.evidenceIds?.length ?? 0;
/** Surest first; many rules reach 100%, so ties go to what you said most often, then to the newest. */
const sure = (a: Orderable, b: Orderable) => b.confidence - a.confidence || quotes(b) - quotes(a) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');

/**
 * One batch after another: each holds the surest suggestions left, red lines first, at most REDLINES_PER_BATCH of them
 * while others are left. Slicing the result to n shows the first n in that order.
 */
export function reviewOrder<C extends Orderable>(list: readonly C[]): C[] {
  const red = list.filter((c) => c.type === 'redline').sort(sure);
  const rest = list.filter((c) => c.type !== 'redline').sort(sure);
  const out: C[] = [];
  while (red.length || rest.length) {
    const r = red.splice(0, REDLINES_PER_BATCH);
    const o = rest.splice(0, REVIEW_BATCH - r.length);
    // Too few others to fill the batch: more red lines rather than a short batch.
    r.push(...red.splice(0, REVIEW_BATCH - r.length - o.length));
    out.push(...r, ...o);
  }
  return out;
}

export interface InboxGroups<C> {
  /** Two suggestions that disagree, the newer one first. */
  pairs: [newer: C, older: C][];
  /** They contradict a rule you accepted. */
  clashes: C[];
  /** New rules: imported ones first (you just asked for them), then what was learned. */
  imported: C[];
  learned: C[];
  /** An accepted rule already says it: only adds quotes, so it is no decision. */
  covered: C[];
  /** By the id of the suggestion they are decided through: never asked on their own. */
  members: Map<string, C[]>;
}

/** The Inbox's suggestions (GET /api/candidates) in the groups they are asked in, each in review order. */
export function inboxGroups<C extends Orderable>(l: { pending: readonly C[]; waiting?: readonly C[]; conflicts: readonly (readonly [string, string])[] }): InboxGroups<C> {
  const byId = new Map([...l.pending, ...(l.waiting ?? [])].map((c) => [c.id, c]));
  const ready = new Set(l.pending.map((c) => c.id));
  // Members of a group point at their lead (a combined rule, or an older same-habit group's). A combined rule with too
  // few quotes waits while its members come in `pending`: they are still its members. A waiting lead of an older
  // same-habit group keeps none: its members were each shown on their own.
  const members = new Map<string, C[]>();
  for (const c of l.pending) {
    const lead = c.relatedTo && c.relatedTo !== c.id ? byId.get(c.relatedTo) : undefined;
    if (lead && (ready.has(lead.id) || lead.combines)) members.set(lead.id, [...(members.get(lead.id) ?? []), c]);
  }
  const elsewhere = new Set([...l.conflicts.flat(), ...[...members.values()].flat().map((c) => c.id)]);
  const units = reviewOrder(l.pending.filter((c) => !elsewhere.has(c.id)));
  const fresh = units.filter((c) => !c.conflictsRule && !c.similar);
  return {
    pairs: l.conflicts.flatMap(([n, o]): [C, C][] => (byId.has(n) && byId.has(o) ? [[byId.get(n)!, byId.get(o)!]] : [])),
    clashes: units.filter((c) => c.conflictsRule),
    imported: fresh.filter((c) => c.imported),
    learned: fresh.filter((c) => !c.imported),
    covered: units.filter((c) => !c.conflictsRule && c.similar),
    members,
  };
}
