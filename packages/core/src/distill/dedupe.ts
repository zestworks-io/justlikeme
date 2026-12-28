/**
 * LLM dedupe pass. Token-Jaccard merging (merge.ts) misses paraphrases, so after it runs we ask the agent,
 * one domain at a time, which items state the same rule. The model only groups ids it was shown; all
 * merging, attaching and suppressing is done here, and only between items of the same type and polarity.
 * Best-effort: any failure leaves every candidate as it was.
 */
import { randomUUID } from 'node:crypto';
import { deleteSetting, getSetting, setSetting, settingsLike, tx, type Db } from '../db.js';
import { getEvidence } from '../evidence.js';
import { runAgent, type Learner, type RunError } from '../runner/run.js';
import { type DomainId, type Rule } from '../types.js';
import { playbookIds } from '../playbooks/registry.js';
import { pathsOverlap } from '../playbooks/scope.js';
import { learnedPending, listCandidates, rowToCandidate, STOP_LEARNING, type StoredCandidate } from './extract.js';
import { parseJson, type Runner } from '../runner/ask.js';
import { kindOf, negated, similar } from './merge.js';
import { containsSecret } from '../redact.js';
import { pool } from './pool.js';
import { score } from './score.js';
import { refold, settleFamily } from './families.js';
import { clearPass, failedPass, resting } from './rest.js';
import { defaultSay, extraLine, line, type Say } from './prompts.js';

/** Most recent rejections a pass looks among, and the most it shows, to keep the prompt bounded as rejections pile up. */
const MAX_REJECTED = 100;
const MAX_REJECTED_SENT = 30;
/** An area with more items than this sends only what is new plus each new item's nearest neighbours. */
const MAX_ITEMS = 60;
const NEIGHBOURS = 6;
/** Areas looked at at once. */
const CONCURRENCY = 3;

/** `about`: one of the new items this prompt is for, not one shown to compare them with. */
type Item = { label: string; about: boolean } & ({ kind: 'candidate' | 'rejected'; c: StoredCandidate } | { kind: 'accepted'; r: Rule });

export interface DedupeOptions {
  /** The accepted rules, read again after each model call: one deleted or reworded meanwhile takes no suggestion. */
  rules?: () => readonly Rule[];
  onRuleEvidence?: (ruleId: string, evidenceIds: string[]) => void;
  model?: string;
  now?: Date;
  domains?: DomainId[];
  /** The user's own instructions (prompts.ts). */
  say?: Say;
}

export interface DedupeResult {
  /** Pending candidates folded into another pending candidate. */
  merged: number;
  /** Pending candidates turned into evidence on an accepted rule. */
  attached: number;
  /** Pending candidates marked rejected because they restate a rejected one. */
  suppressed: number;
  /** Pending candidates folded under a combined rule (pass across areas). */
  related: number;
  /** Combined rules written, one per same-habit group. */
  combined: number;
  /** Pending suggestions removed as product decisions (what one app does, not how the developer works). */
  products: number;
  /** Contradicting pairs found (pass across areas). */
  conflicts: number;
  errors: string[];
}

const IDS = { type: 'object', additionalProperties: false, required: ['ids'], properties: { ids: { type: 'array', items: { type: 'string' } } } } as const;

/**
 * Every pass reports duplicates (clusters, merged), same-habit or overlapping groups (related, written as one combined
 * rule) and contradictions. Each area's pass finds them among a few dozen items, which the model does far more reliably
 * than in one list of everything; the pass across areas catches the ones filed under different areas.
 */
export const DEDUPE_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['clusters', 'related', 'conflicts', 'product'],
  properties: {
    clusters: { type: 'array', items: IDS },
    product: { type: 'array', items: { type: 'string' } },
    related: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['ids', 'text', 'type'],
        properties: {
          ids: { type: 'array', items: { type: 'string' } },
          text: { type: 'string' },
          type: { type: 'string', enum: ['rule', 'procedure', 'environment', 'redline'] },
        },
      },
    },
    conflicts: { type: 'array', items: IDS },
  },
} as const;

/**
 * A combined rule longer than this is several habits in one: too much to accept or reject as one, and a worse
 * instruction for an agent. The model is asked to stay under it; a longer one is not written (its items stay apart).
 */
const MAX_COMBINED_WORDS = 40;
const words = (text: string) => text.trim().split(/\s+/).filter(Boolean).length + (text.match(/\p{Script=Han}/gu)?.length ?? 0) / 2;

const groupInstructions = (say: Say) => [
  '',
  'Also report two more kinds of group. Neither is merged; the developer sees each group together and picks.',
  ...line(say('combining.related'), '- "related": ', ' A candidate that overlaps an "accepted" rule goes in a group with that rule (it will be offered as a merge into it). For each related group also write "text": ONE rule that keeps what the items say, as one concise imperative sentence or short ordered steps (at most ' + MAX_COMBINED_WORDS + ' words), in the language the items use; if it cannot be said that briefly, the items are separate habits: leave them out of "related". And "type": procedure if it has ordered steps, otherwise the type most of the items have (redline only if one of them is a redline).'),
  ...line(say('combining.conflicts'), '- "conflicts": exactly two items '),
  '- "rejected" items are only for spotting restatements in "clusters": leave them out of "related" and "conflicts".',
  ...line(say('combining.product'), '- "product": ids of "candidate" items that are '),
  ...extraLine(say, 'combining'),
  '- An id may appear in "clusters", "related" and "conflicts" groups at most once each. A related group has at least two ids; a conflict has exactly two.',
  '',
  'Return only JSON: {"clusters":[{"ids":["p1","p4"]}],"related":[{"ids":["p2","p7","p9"],"text":"…","type":"procedure"}],"conflicts":[{"ids":["p3","p5"]}],"product":["p6"]}',
];

type Unlabelled = { kind: 'candidate'; c: StoredCandidate; fresh: boolean } | { kind: 'accepted'; r: Rule; fresh: boolean };
type Pick = Unlabelled | { kind: 'rejected'; c: StoredCandidate; fresh: false };

/** Fresh items per prompt when there are too many for one (after a rebuild everything is fresh). */
const FRESH_PER_PROMPT = 20;

/**
 * The prompts a pass sends, each a list of labelled items. A small area is shown whole. A big one shows what is new
 * since the last pass (new suggestions, newly accepted rules) and, for each, its nearest neighbours by words (merge.ts
 * similar) among the rest, so the prompt grows with what changed, not with everything ever learned. Rejections go along
 * as neighbours, capped. When much is new (a rebuild makes everything new), the new items are split over several
 * prompts, FRESH_PER_PROMPT each, and every prompt stays within MAX_ITEMS: a chunk's neighbours are drawn from the
 * other chunks too, so duplicates across chunks still meet, the nearest first.
 */
export function nearbyChunks(all: Unlabelled[], rejected: StoredCandidate[] = []): Item[][] {
  const text = (u: Pick) => (u.kind === 'accepted' ? u.r.text : u.c.text);
  const rej: Pick[] = rejected.map((c) => ({ kind: 'rejected' as const, c, fresh: false as const }));
  if (all.length + Math.min(rej.length, MAX_REJECTED_SENT) <= MAX_ITEMS) return [label([...all, ...rej.slice(-MAX_REJECTED_SENT)], (p) => p.fresh)];
  const fresh = all.filter((u) => u.fresh);
  const out: Item[][] = [];
  for (let from = 0; from < fresh.length; from += FRESH_PER_PROMPT) {
    const chunk = fresh.slice(from, from + FRESH_PER_PROMPT);
    const inChunk = new Set<Pick>(chunk);
    const others: Pick[] = [...all.filter((u) => !inChunk.has(u)), ...rej];
    // Each new item's nearest neighbours, taken in rounds (every item's nearest, then every item's second…) until full.
    const lists = chunk.map((f) =>
      others
        .map((o) => ({ o, s: similar(text(f), text(o)) }))
        .filter((x) => x.s > 0)
        .sort((a, b) => b.s - a.s)
        .slice(0, NEIGHBOURS)
        .map((x) => x.o),
    );
    const near = new Set<Pick>();
    let rejSent = 0;
    for (let rank = 0; rank < NEIGHBOURS; rank++)
      for (const l of lists) {
        const o = l[rank];
        if (!o || near.has(o) || chunk.length + near.size >= MAX_ITEMS) continue;
        if (o.kind === 'rejected' && rejSent++ >= MAX_REJECTED_SENT) continue;
        near.add(o);
      }
    out.push(label([...chunk, ...near], (p) => inChunk.has(p)));
  }
  return out;
}

/** Candidates first, then accepted rules, then rejections, as the prompt has always listed them. */
function label(picked: Pick[], about: (p: Pick) => boolean): Item[] {
  const order = { candidate: 0, accepted: 1, rejected: 2 } as const;
  const prefix = { candidate: 'p', accepted: 'a', rejected: 'x' } as const;
  const n = { candidate: 0, accepted: 0, rejected: 0 };
  return [...picked]
    .sort((a, b) => order[a.kind] - order[b.kind])
    .map((p): Item => {
      const label = `${prefix[p.kind]}${++n[p.kind]}`;
      return p.kind === 'accepted' ? { label, about: about(p), kind: 'accepted', r: p.r } : { label, about: about(p), kind: p.kind, c: p.c };
    });
}

const textOf = (i: Item) => (i.kind === 'accepted' ? i.r.text : i.c.text);
const typeOf = (i: Item) => (i.kind === 'accepted' ? i.r.type : i.c.type);
const domainOf = (i: Item) => (i.kind === 'accepted' ? i.r.domain : i.c.domain);

function buildDedupePrompt(domain: DomainId | 'all', items: Item[], say: Say): string {
  return combiningTemplate(say, domain, items.map((i) => JSON.stringify({ id: i.label, kind: i.kind, type: typeOf(i), text: textOf(i) })));
}

/** The combining prompt around its items. */
export function combiningTemplate(say: Say, domain: string, items: readonly string[]): string {
  return [
    domain === 'all'
      ? 'Below are rules about one developer\'s working standards, from every area of their work. Some say the same thing in different words, filed under different areas.'
      : `Below are rules about one developer's working standards (domain: ${domain}). Some say the same thing in different words.`,
    'Group the ids of items that state the same rule: same meaning, same scope of action, same direction.',
    ...line(say('combining.same')),
    '- Never group "do X" with "don\'t X".',
    '- "accepted" and "rejected" items are decisions the developer already made; group a "candidate" with one only if it restates it.',
    '- Use only ids listed below, each in at most one group. A group has at least two ids. Leave out items with no duplicate.',
    '- If nothing is duplicated, "clusters" is empty.',
    ...groupInstructions(say),
    '',
    'Items (one JSON object per line):',
    ...items,
  ].join('\n');
}

/** Validated clusters: every id exists in this batch, no id is reused, at least two ids. Anything else is ignored. */
function validClusters(raw: unknown, byLabel: Map<string, Item>): Item[][] {
  const list = (raw as { clusters?: unknown })?.clusters;
  if (!Array.isArray(list)) throw new Error('missing clusters array');
  const used = new Set<string>();
  const out: Item[][] = [];
  for (const cl of list) {
    const ids = (cl as { ids?: unknown })?.ids;
    if (!Array.isArray(ids) || !ids.every((x) => typeof x === 'string')) continue;
    const uniq = [...new Set(ids as string[])];
    if (uniq.length < 2 || uniq.some((id) => !byLabel.has(id) || used.has(id))) continue;
    uniq.forEach((id) => used.add(id));
    out.push(uniq.map((id) => byLabel.get(id)!));
  }
  return out;
}

/**
 * What each pass last looked at, per area. The version is bumped when the prompt changes what it finds (v2: overlaps
 * and conflicts with accepted rules; v3: each area's pass finds them too; v4: product decisions dropped, combined rules
 * kept short), so the pending suggestions are looked at once more with it.
 */
const MARKER_PREFIX = 'dedupe:v4:';
/** The next pass looks at every area again (Settings → Prompts, after an edit). */
export const combineAgain = (db: Db) => settingsLike(db, 'dedupe:').forEach(({ key }) => deleteSetting(db, key));
const markerKey = (d: DomainId | 'all') => `${MARKER_PREFIX}${d}`;
/** Accepted rules are remembered in the markers too, by id and text (an edited rule is looked at again). */
const ruleMark = (r: Rule) => `rule:${r.id}:${r.text}`;
const markOf = (i: Item) => (i.kind === 'accepted' ? ruleMark(i.r) : i.c.id);

export async function dedupe(db: Db, agent: Learner, run: Runner = runAgent, opts: DedupeOptions = {}): Promise<DedupeResult> {
  const now = opts.now ?? new Date();
  const say = opts.say ?? defaultSay;
  const res: DedupeResult = { merged: 0, attached: 0, suppressed: 0, related: 0, combined: 0, conflicts: 0, products: 0, errors: [] };

  // Markers of an older prompt version are never read again.
  for (const { key } of settingsLike(db, 'dedupe:')) if (!key.startsWith(MARKER_PREFIX)) deleteSetting(db, key);
  unfoldLongCombined(db, now.toISOString());
  const rulesNow = () => opts.rules?.() ?? [];
  let fatal = false;

  /**
   * Looks at one area, or across them all: a prompt per chunk of what is new. What a chunk was about is marked as seen
   * with its results, so a pass cut short goes on from there.
   */
  const look = async (area: DomainId | 'all'): Promise<void> => {
    const here = (x: { domain: DomainId }) => area === 'all' || x.domain === area;
    // Members folded under a combined rule are reviewed through it, so they are left out here too.
    const pendingHere = () => learnedPending(db).filter(here);
    const pending = pendingHere();
    const rules = rulesNow().filter(here);
    if (!pending.length) return;
    // Duplicates inside one area are that area's pass; the one across areas only exists for the others.
    if (area === 'all' && new Set([...pending, ...rules].map((x) => x.domain)).size < 2) return;
    // Nothing new since the last successful pass: don't pay for the same answer twice.
    // A rule accepted since then counts as new: pending suggestions may restate it.
    const key = markerKey(area);
    const seen = new Set<string>(JSON.parse(getSetting(db, key) ?? '[]'));
    const unseen = () => [...pendingHere().map((c) => c.id), ...rulesNow().filter(here).map(ruleMark)].filter((m) => !seen.has(m));
    if (!unseen().length) return;
    const looksAt = () => [agent, opts.model ?? '', ...unseen()];
    if (resting(db, key, looksAt(), now)) return;
    const chunks = nearbyChunks(
      [
        ...pending.map((c) => ({ kind: 'candidate' as const, c, fresh: !seen.has(c.id) })),
        ...rules.map((r) => ({ kind: 'accepted' as const, r, fresh: !seen.has(ruleMark(r)) })),
      ],
      area === 'all' ? [] : listCandidates(db, 'rejected').filter(here).slice(-MAX_REJECTED),
    );

    const isPending = db.prepare("SELECT 1 FROM candidates WHERE id = ? AND status = 'pending'");
    for (const chunk of chunks) {
      if (fatal) return;
      // Decided, or forgotten with a project left out, during the calls before this one: not sent any more.
      const items = chunk.filter((i) => i.kind !== 'candidate' || isPending.get(i.c.id));
      let groups: Groups | undefined;
      // One item alone has nothing to be compared with.
      if (items.length >= 2) {
        const failed = (error: RunError, message: string) => {
          res.errors.push(`${area}: ${message}`);
          if (STOP_LEARNING.includes(error)) fatal = true;
          failedPass(db, key, looksAt(), now, error);
        };
        try {
          const r = await run({ agent, prompt: buildDedupePrompt(area, items, say), model: opts.model, jsonSchema: DEDUPE_SCHEMA });
          if (!r.ok) return failed(r.error, `${r.error}: ${r.message}`);
          groups = parseGroups(parseJson(r.text, 'clusters'), new Map(items.map((i) => [i.label, i])), say);
        } catch (e) {
          return failed('bad-output', (e as Error).message);
        }
      }

      // The model call is slow: the user may have accepted or rejected items meanwhile, so apply() re-reads them.
      tx(db, () => {
        const before = new Set(pendingHere().map((c) => c.id));
        if (groups) {
          const g = stillThere(groups, rulesNow());
          dropProducts(db, g.product, res);
          apply(db, area === 'all' ? g.clusters.filter((cl) => new Set(cl.map(domainOf)).size > 1) : g.clusters, opts, now, res);
          applyGroups(db, g.related, g.conflicts, now, res);
        }
        for (const i of items) if (i.about) seen.add(markOf(i));
        const after = pendingHere().map((c) => c.id);
        // The combined rules it just wrote are its own answer.
        for (const id of after) if (!before.has(id)) seen.add(id);
        setSetting(db, key, JSON.stringify([...after, ...rules.map(ruleMark)].filter((m) => seen.has(m))));
      });
    }
    clearPass(db, key);
  };

  await pool(opts.domains ?? playbookIds(db), CONCURRENCY, (area) => look(area));
  // The same rule is often filed under two areas (a photo red line under testing, design and work style), which
  // the per-domain passes cannot see. One more pass over every pending candidate catches those. Only a full run
  // does it, and the same type + polarity guard in apply() still decides what may merge. Accepted rules take part too:
  // a suggestion filed under another area that restates one is attached to it.
  if (!fatal && !opts.domains) await look('all');
  return res;
}

/** The groups without rules deleted or reworded during the model call: what was said about those no longer holds. */
function stillThere(g: Groups, rules: readonly Rule[]): Groups {
  const now = new Set(rules.map(ruleMark));
  const there = (i: Item) => i.kind !== 'accepted' || now.has(ruleMark(i.r));
  return {
    product: g.product,
    clusters: g.clusters.map((cl) => cl.filter(there)),
    related: g.related.filter((x) => x.items.every(there)),
    conflicts: g.conflicts.filter((cl) => cl.every(there)),
  };
}

type Combined = { items: Item[]; text: string; type: Rule['type'] };
type Groups = { clusters: Item[][]; related: Combined[]; conflicts: Item[][]; product: StoredCandidate[] };

/**
 * A pass's answer: duplicates (required), and same-habit groups and contradictions (missing or junk: none). A check the
 * user turned off (its section emptied) finds nothing, whatever the model answers.
 */
function parseGroups(raw: unknown, byLabel: Map<string, Item>, say: Say): Groups {
  const r = raw as { related?: unknown; conflicts?: unknown; product?: unknown };
  const product = Array.isArray(r?.product) ? r.product.flatMap((id) => { const i = typeof id === 'string' ? byLabel.get(id) : undefined; return i?.kind === 'candidate' ? [i.c] : []; }) : [];
  return {
    clusters: validClusters(raw, byLabel),
    related: say('combining.related') ? combinedGroups(r?.related, byLabel) : [],
    conflicts: say('combining.conflicts') ? optionalClusters(r?.conflicts, byLabel).filter((cl) => cl.length === 2) : [],
    product: say('combining.product') ? product : [],
  };
}

/**
 * Product decisions are not the developer's skill, so they are not suggested at all: each one is deleted, with any
 * suggestions folded under it. Their quotes stay in the history. Only pending suggestions are touched.
 */
function dropProducts(db: Db, product: StoredCandidate[], res: DedupeResult): void {
  const del = db.prepare("DELETE FROM candidates WHERE (id = ? OR related_to = ?) AND status = 'pending'");
  for (const c of product) res.products += Number(del.run(c.id, c.id).changes);
}

/**
 * A combined rule too long to decide as one (written before MAX_COMBINED_WORDS) is taken apart: it goes and the
 * suggestions folded under it come back, for this pass to look at again.
 */
function unfoldLongCombined(db: Db, ts: string): void {
  const long = listCandidates(db, 'pending').filter((c) => c.combines && words(c.text) > MAX_COMBINED_WORDS);
  for (const c of long) {
    db.prepare("UPDATE candidates SET related_to = NULL, updated_at = ? WHERE related_to = ? AND status = 'pending'").run(ts, c.id);
    db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'").run(c.id);
    // Its area (and the pass across areas) looks again: the suggestions that came back may group differently now.
    deleteSetting(db, markerKey(c.domain));
    deleteSetting(db, markerKey('all'));
  }
}
const TYPES: Rule['type'][] = ['rule', 'procedure', 'environment', 'redline'];

/** Related groups with the combined rule the model wrote; a group without usable text is left out. */
function combinedGroups(list: unknown, byLabel: Map<string, Item>): Combined[] {
  if (!Array.isArray(list)) return [];
  const groups = optionalClusters(list, byLabel);
  const out: Combined[] = [];
  for (const g of list as { ids?: unknown; text?: unknown; type?: unknown }[]) {
    const items = groups.find((x) => Array.isArray(g?.ids) && x.length === g.ids.length && x.every((i) => (g.ids as unknown[]).includes(i.label)));
    const text = typeof g?.text === 'string' ? g.text.trim() : '';
    // Model output is stored and shown: never a secret, however it got there.
    if (!items || !text || words(text) > MAX_COMBINED_WORDS || containsSecret(text)) continue;
    out.push({ items, text, type: TYPES.includes(g.type as Rule['type']) ? (g.type as Rule['type']) : 'rule' });
  }
  return out;
}

function optionalClusters(list: unknown, byLabel: Map<string, Item>): Item[][] {
  try {
    return Array.isArray(list) ? validClusters({ clusters: list }, byLabel) : [];
  } catch {
    return [];
  }
}

/**
 * Each same-habit group becomes one combined rule the developer reviews instead of the members: a new pending candidate
 * with the model's text, every member's evidence and `combines` = the member ids; each member points at it
 * (related_to) and is shown folded under it. Accepting the combined rule rejects the members; rejecting it brings them
 * back (review.ts). Contradictions mark both sides (conflicts_with), as merge.ts does; against an accepted rule only the
 * suggestion is marked, with the rule's id. Only pending candidates are changed.
 */
function applyGroups(db: Db, related: Combined[], conflicts: Item[][], now: Date, res: DedupeResult): void {
  const ts = now.toISOString();
  const pendingNow = (i: Item): StoredCandidate | undefined => {
    if (i.kind !== 'candidate') return undefined;
    const row = db.prepare("SELECT * FROM candidates WHERE id = ? AND status = 'pending'").get(i.c.id);
    return row ? rowToCandidate(row as never) : undefined;
  };
  const setRelated = db.prepare("UPDATE candidates SET related_to = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
  const setConflict = db.prepare("UPDATE candidates SET conflicts_with = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
  const insert = db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, combines, created_at, updated_at, paths)
     VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?)`,
  );
  for (const group of related) {
    // A habit the developer already accepted: each suggestion in it is offered as a restatement of that rule instead.
    const accepted = group.items.find((i) => i.kind === 'accepted');
    if (accepted?.kind === 'accepted') {
      for (const i of group.items) if (i.kind === 'candidate') markSimilar(db, i.c.id, accepted.r.id, ts);
      continue;
    }
    const members = group.items.flatMap((i) => pendingNow(i) ?? []);
    if (members.length < 2) continue;
    // Area and scope come from the best-supported member (the developer can change the scope when reviewing).
    const [lead] = [...members].sort((a, b) => b.evidenceIds.length - a.evidenceIds.length || b.confidence - a.confidence);
    const scope = lead.scope;
    const evidence = [...new Set(members.flatMap((m) => m.evidenceIds))];
    const id = randomUUID();
    insert.run(id, lead.domain, group.type, scope, group.text, JSON.stringify(evidence), score(getEvidence(db, evidence), now), JSON.stringify(members.map((m) => m.id)), ts, ts, sharedPaths(members));
    // A combined rule in the group is replaced by the new one: its members move under the new rule (no nesting).
    for (const m of members) {
      if (m.combines) {
        refold(db, m.id, id, ts);
        db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'").run(m.id);
      } else setRelated.run(id, ts, m.id);
    }
    res.related += members.length;
    res.combined++;
  }
  for (const pair of conflicts) {
    // Against an accepted rule: the suggestion is marked with the rule's id, and the inbox warns before accepting it.
    const rule = pair.find((i) => i.kind === 'accepted');
    if (rule?.kind === 'accepted') {
      const c = pair.map(pendingNow).find(Boolean);
      if (c && !c.notSimilar?.includes(rule.r.id) && pathsOverlap(c.paths, rule.r.paths)) {
        setConflict.run(rule.r.id, ts, c.id);
        res.conflicts++;
      }
      continue;
    }
    const [a, b] = pair.map(pendingNow);
    if (!a || !b || a.id === b.id || !pathsOverlap(a.paths, b.paths)) continue;
    setConflict.run(b.id, ts, a.id);
    setConflict.run(a.id, ts, b.id);
    res.conflicts++;
  }
}

/** Path limits every member shares (JSON), else none: a habit said for different folders is not narrowed to one. */
function sharedPaths(members: readonly StoredCandidate[]): string | null {
  const keys = new Set(members.map((m) => (m.paths ?? []).join(',')));
  return keys.size === 1 && members[0].paths?.length ? JSON.stringify(members[0].paths) : null;
}

/** Records that a pending suggestion restates an accepted rule it could not be attached to (type or wording differ). */
function markSimilar(db: Db, id: string, ruleId: string, ts: string): void {
  const row = db.prepare("SELECT not_similar FROM candidates WHERE id = ? AND status = 'pending' AND similar_to IS NULL").get(id) as { not_similar: string | null } | undefined;
  if (!row || (row.not_similar && (JSON.parse(row.not_similar) as string[]).includes(ruleId))) return;
  db.prepare('UPDATE candidates SET similar_to = ?, updated_at = ? WHERE id = ?').run(ruleId, ts, id);
}

function apply(db: Db, clusters: Item[][], opts: DedupeOptions, now: Date, res: DedupeResult): void {
  const ts = now.toISOString();
  // Every write is guarded by status = 'pending': a decision the user made during the model call always wins.
  const setStatus = db.prepare("UPDATE candidates SET status = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
  const del = db.prepare("DELETE FROM candidates WHERE id = ? AND status = 'pending'");
  const update = db.prepare("UPDATE candidates SET evidence_ids = ?, confidence = ?, updated_at = ? WHERE id = ? AND status = 'pending'");
  const fresh = db.prepare('SELECT * FROM candidates WHERE id = ?');
  const current = (c: StoredCandidate): StoredCandidate | undefined => {
    const row = fresh.get(c.id);
    return row ? rowToCandidate(row as never) : undefined;
  };

  for (const cluster of clusters) {
    const rejected = cluster.flatMap((i) => {
      const c = i.kind === 'rejected' ? current(i.c) : undefined;
      return c?.status === 'rejected' ? [c] : [];
    });
    const rules = cluster.flatMap((i) => (i.kind === 'accepted' ? [i.r] : []));
    // Only members still pending take part, with their current text and evidence.
    let pending = cluster.flatMap((i) => {
      const c = i.kind === 'candidate' ? current(i.c) : undefined;
      return c?.status === 'pending' ? [c] : [];
    });

    // A restated rejection stays rejected (polarity must agree, as in merge.ts; type may differ).
    pending = pending.filter((c) => {
      if (!rejected.some((x) => negated(x.text) === negated(c.text))) return true;
      setStatus.run('rejected', ts, c.id);
      res.suppressed++;
      return false;
    });

    // Group the rest by type (rule and procedure count as one) + polarity: the model's word is never enough to cross those.
    const groups = new Map<string, StoredCandidate[]>();
    for (const c of pending) {
      const k = `${kindOf(c.type)}|${negated(c.text)}`;
      groups.set(k, [...(groups.get(k) ?? []), c]);
    }
    for (const group of groups.values()) {
      const rule = rules.find((r) => kindOf(r.type) === kindOf(group[0].type) && negated(r.text) === negated(group[0].text));
      if (rule) {
        opts.onRuleEvidence?.(rule.id, [...new Set(group.flatMap((c) => c.evidenceIds))]);
        // A combined rule restating an accepted one: everything folded under it is settled by that rule too.
        for (const c of group) {
          if (c.combines) settleFamily(db, c.id, ts);
          del.run(c.id);
        }
        res.attached += group.length;
        continue;
      }
      if (group.length < 2) continue;
      // Keep the best-supported text: most evidence, then confidence, then newest.
      const keep = [...group].sort(
        (a, b) => b.evidenceIds.length - a.evidenceIds.length || b.confidence - a.confidence || b.createdAt.localeCompare(a.createdAt),
      )[0];
      const ids = [...new Set(group.flatMap((c) => c.evidenceIds))];
      update.run(JSON.stringify(ids), score(getEvidence(db, ids), now), ts, keep.id);
      for (const c of group)
        if (c.id !== keep.id) {
          refold(db, c.id, keep.id, ts);
          del.run(c.id);
        }
      res.merged += group.length - 1;
    }
    // The model said these restate an accepted rule but type or wording kept them apart: offer it in the inbox.
    if (rules.length) for (const c of pending) markSimilar(db, c.id, rules[0].id, ts);
  }
}
