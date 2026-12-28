/**
 * What one learning run learned, as Activity shows it. Suggestions are merged, combined and deleted while a run goes on
 * and decided after it, so the run keeps its own copy: what is there at its end that was not at its start. What became
 * of each since is looked up when the run is opened (learnedNow).
 */
import type { Db } from '../db.js';
import type { DomainId, Rule, RuleType } from '../types.js';
import { listCandidates } from './extract.js';
import { suggestions } from './suggest.js';

/** A rule as it read when the run ended. */
export interface LearnedRule {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: string;
  text: string;
}

/** A suggestion (`id`) and the suggestion or accepted rule it contradicts, as the Inbox asks about them. */
export interface Clash {
  id: string;
  text: string;
  againstId: string;
  against: string;
}

export interface Learned {
  /** New suggestions. */
  new: LearnedRule[];
  /** Rules and suggestions there already that gained quotes. */
  more: LearnedRule[];
  /** Contradictions that came up. */
  clashes?: Clash[];
  /** Playbooks suggested. */
  playbooks?: { id: string; title: string }[];
}

/** What there is at one moment: at a run's start, to compare its end with. */
export interface Snapshot {
  /** How many quotes each rule and suggestion has, by id. */
  quotes: Map<string, number>;
  clashes: Set<string>;
  /** Titles: each look for playbooks writes the open suggestions anew, with new ids. */
  playbooks: Set<string>;
}

const clashKey = (c: Clash) => [c.id, c.againstId].sort().join(' ');
const openPlaybooks = (db: Db) => suggestions(db).filter((s) => s.status === 'pending');

export function snapshot(db: Db, rules: readonly Rule[], clashes: readonly Clash[]): Snapshot {
  return {
    quotes: new Map([...listCandidates(db), ...rules].map((r) => [r.id, r.evidenceIds.length])),
    clashes: new Set(clashes.map(clashKey)),
    playbooks: new Set(openPlaybooks(db).map((s) => s.title)),
  };
}

export function learnedSince(before: Snapshot, db: Db, rules: readonly Rule[], clashes: readonly Clash[]): Learned {
  const copy = (r: Rule | ReturnType<typeof listCandidates>[number]): LearnedRule => ({ id: r.id, domain: r.domain, type: r.type, scope: r.scope, text: r.text });
  const gained = (r: { id: string; evidenceIds: string[] }) => r.evidenceIds.length > (before.quotes.get(r.id) ?? Infinity);
  const out: Learned = { new: [], more: rules.filter(gained).map(copy) };
  // A suggestion folded under a combined rule shows as that rule; "use everywhere?" (promotionOf) says nothing new.
  // One decided while the run went on was still learned by it, unless it was turned down; one imported was not learned.
  for (const c of listCandidates(db).filter((x) => !x.relatedTo && !x.promotionOf && !x.imported)) {
    if (before.quotes.has(c.id)) {
      if (c.status === 'pending' && gained(c)) out.more.push(copy(c));
      continue;
    }
    if (c.status !== 'pending' && c.status !== 'accepted' && c.status !== 'dismissed') continue;
    // Only suggestions from before, put together: nothing was learned.
    if (c.combines?.length && c.combines.every((id) => before.quotes.has(id))) continue;
    out.new.push(copy(c));
  }
  const newClashes = clashes.filter((c) => !before.clashes.has(clashKey(c)));
  if (newClashes.length) out.clashes = newClashes;
  const playbooks = openPlaybooks(db).filter((s) => !before.playbooks.has(s.title)).map(({ id, title }) => ({ id, title }));
  if (playbooks.length) out.playbooks = playbooks;
  return out;
}

/**
 * What became of something a run learned: `inbox` and `waiting` (too few quotes yet) are still undecided, `combined`
 * is now part of another rule, `cleared` was left undecided too long, `gone` was merged into another rule or removed.
 */
export type LearnedState = 'inbox' | 'waiting' | 'accepted' | 'rejected' | 'skipped' | 'cleared' | 'combined' | 'deleted' | 'gone';
export interface LearnedNow {
  state: LearnedState;
  /** The playbook an accepted rule is in. */
  domain?: DomainId;
}

/** The state now of everything `learned` names, by id. `waiting`: the suggestions with too few quotes. */
export function learnedNow(learned: Learned, db: Db, rules: readonly Rule[], waiting: ReadonlySet<string>): Record<string, LearnedNow> {
  const accepted = new Map(rules.map((r) => [r.id, r]));
  const candidates = new Map(listCandidates(db).map((c) => [c.id, c]));
  const playbooks = new Map(suggestions(db).map((s) => [s.id, s]));
  const stateOf = (id: string): LearnedNow => {
    const rule = accepted.get(id);
    if (rule) return { state: 'accepted', domain: rule.domain };
    const c = candidates.get(id);
    if (!c) return { state: 'gone' };
    if (c.status === 'accepted') return { state: 'deleted' };
    // Folded under a combined rule, or settled with it when it was accepted.
    if (c.relatedTo && (c.status === 'pending' || c.status === 'rejected')) return { state: 'combined' };
    if (c.status === 'pending') return { state: waiting.has(id) ? 'waiting' : 'inbox' };
    return { state: c.status === 'dismissed' ? 'skipped' : c.status === 'expired' ? 'cleared' : 'rejected' };
  };
  const out: Record<string, LearnedNow> = {};
  for (const { id } of [...learned.new, ...learned.more, ...(learned.clashes ?? [])]) out[id] = stateOf(id);
  for (const { id } of learned.playbooks ?? []) {
    const s = playbooks.get(id)?.status;
    out[id] = { state: s === 'pending' ? 'inbox' : (s ?? 'gone') };
  }
  return out;
}
