import { TYPES, bold, cyan, dim, green, plural, red, scopeWords, yellow } from './format.js';
import { findById, shortId } from './ids.js';
import type { Service, Status } from './service.js';
import type { Prompt } from './tty.js';

/** A suggestion as the Inbox lists it (server.ts GET /api/candidates): how many quotes back it, and the strongest one. */
export interface Suggestion {
  id: string;
  domain: string;
  type: string;
  scope: string;
  text: string;
  confidence: number;
  evidenceCount: number;
  quote?: string;
  /** The file it was imported from: it has no quotes. */
  imported?: string;
  createdAt: string;
  combines?: string[];
  relatedTo?: string;
  similar?: { id: string; text: string };
  conflictsRule?: { id: string; text: string };
}

export interface Listing {
  pending: Suggestion[];
  waiting: Suggestion[];
  conflicts: [string, string][];
}

/** What else waits in the Inbox that only the app decides (core status counts). */
export interface Elsewhere {
  covered: number;
  waiting: number;
  playbooks: number;
  notFollowed: number;
}

/** What the review reads and changes: through the running service, or this process's own core (service.ts). */
export type ReviewService = Pick<Service, 'candidates' | 'review' | 'status'>;

/** Playbook titles by id, and what only the app decides, from the status. */
function contextOf(s: Status): { titles: Map<string, string>; elsewhere: Elsewhere } {
  const c = s.counts;
  return {
    titles: new Map(s.playbooks.map((p) => [p.id, p.title])),
    elsewhere: { covered: c.covered ?? 0, waiting: c.waiting ?? 0, playbooks: c.playbooks ?? 0, notFollowed: c.notFollowed ?? 0 },
  };
}

/** Every decision waiting, with playbook titles and what only the app decides: what `jlm review list` shows. */
export async function listing(svc: ReviewService): Promise<{ decisions: Decision[]; titles: Map<string, string>; elsewhere: Elsewhere }> {
  const [l, s] = await Promise.all([svc.candidates(), svc.status()]);
  return { decisions: decisions(l), ...contextOf(s) };
}

/**
 * One decision, as the Inbox asks it: a suggestion (with the members of a combined rule, which go with it), or two
 * suggestions that disagree. A suggestion with `conflictsRule` contradicts a rule you accepted.
 */
export type Decision = { kind: 'rule'; c: Suggestion; members: Suggestion[] } | { kind: 'pair'; newer: Suggestion; older: Suggestion };

/** Within ten, at most three red lines, so they cannot crowd out the rest (the app's reviewOrder). */
const BATCH = 10;
const REDLINES = 3;

/** The app's review order: in each ten the surest, red lines first, at most three of them while others are left. */
function reviewOrder(list: Suggestion[]): Suggestion[] {
  const sure = (a: Suggestion, b: Suggestion) => b.confidence - a.confidence || b.evidenceCount - a.evidenceCount || b.createdAt.localeCompare(a.createdAt);
  const reds = list.filter((c) => c.type === 'redline').sort(sure);
  const rest = list.filter((c) => c.type !== 'redline').sort(sure);
  const out: Suggestion[] = [];
  while (reds.length || rest.length) {
    const r = reds.splice(0, REDLINES);
    const o = rest.splice(0, BATCH - r.length);
    r.push(...reds.splice(0, BATCH - r.length - o.length));
    out.push(...r, ...o);
  }
  return out;
}

/**
 * Every decision waiting, in the app's order: two suggestions that disagree, suggestions that contradict a rule you
 * accepted, then new rules. Members of a combined rule (or of a same-habit group) are decided through it, and what an
 * accepted rule already covers only adds quotes (the app settles it), so neither is asked on its own.
 */
export function decisions(l: Listing): Decision[] {
  const byId = new Map([...l.pending, ...l.waiting].map((c) => [c.id, c]));
  const ready = new Set(l.pending.map((c) => c.id));
  const members = new Map<string, Suggestion[]>();
  for (const c of l.pending) {
    const lead = c.relatedTo && c.relatedTo !== c.id ? byId.get(c.relatedTo) : undefined;
    if (lead && (ready.has(lead.id) || lead.combines)) members.set(lead.id, [...(members.get(lead.id) ?? []), c]);
  }
  const grouped = new Set([...members.values()].flat().map((c) => c.id));
  const paired = new Set(l.conflicts.flat());
  const units = reviewOrder(l.pending.filter((c) => !paired.has(c.id) && !grouped.has(c.id)));
  const rule = (c: Suggestion): Decision => ({ kind: 'rule', c, members: members.get(c.id) ?? [] });
  return [
    ...l.conflicts.flatMap(([n, o]): Decision[] => (byId.has(n) && byId.has(o) ? [{ kind: 'pair', newer: byId.get(n)!, older: byId.get(o)! }] : [])),
    ...units.filter((c) => c.conflictsRule).map(rule),
    ...units.filter((c) => !c.conflictsRule && !c.similar).map(rule),
  ];
}

/** A decision's suggestions, the first one leading. */
const suggestionsOf = (d: Decision): Suggestion[] => (d.kind === 'pair' ? [d.newer, d.older] : [d.c]);

/** One suggestion: what it is and where it applies, its text, and the quote it came from. */
function card(c: Suggestion, titles: Map<string, string>, indent: string, ids: boolean): string {
  const type = TYPES[c.type] ?? c.type;
  const facts = dim([titles.get(c.domain) ?? c.domain, scopeWords(c.scope), c.imported ? `imported from ${c.imported}` : plural(c.evidenceCount, 'quote')].join(' · '));
  const lines = [`${indent}${ids ? `${cyan(shortId(c.id))}  ` : ''}${c.type === 'redline' ? red(type) : dim(type)}${dim(' · ')}${facts}`, `${indent}${bold(c.text)}`];
  if (c.quote) lines.push(`${indent}${dim(`“${c.quote.replace(/\s+/g, ' ').trim()}”`)}`);
  return lines.join('\n');
}

/** A decision in full, for reading it before deciding; `ids` for the list, where they are needed to decide one. */
export function describeDecision(d: Decision, titles: Map<string, string>, ids = false): string {
  if (d.kind === 'pair')
    return `${yellow("These two disagree. Keep the one that's true now.")}\n${cyan('1')} ${dim('Newer')}\n${card(d.newer, titles, '  ', ids)}\n${cyan('2')} ${dim('Older')}\n${card(d.older, titles, '  ', ids)}`;
  const lines = [card(d.c, titles, '', ids)];
  if (d.c.conflictsRule) lines.unshift(yellow(`Contradicts your rule: ${d.c.conflictsRule.text}`));
  if (d.members.length) lines.push(dim(`Combines ${d.members.length === 1 ? '1 suggestion that says' : `${d.members.length} suggestions that say`} the same.`));
  return lines.join('\n');
}

/** What only the app decides, when anything does. */
function elsewhereWords(e: Elsewhere): string | null {
  const parts = [
    e.playbooks && plural(e.playbooks, 'suggested playbook'),
    e.notFollowed && `${plural(e.notFollowed, 'rule')} your agents are not following`,
    e.covered && `${plural(e.covered, 'suggestion')} your rules already cover`,
  ].filter(Boolean);
  return parts.length ? `Also in the app (jlm ui): ${parts.join(', ')}.` : null;
}

/** `jlm review list`: every decision, with the ids `jlm review accept|skip|reject` take. */
export function describeList(ds: Decision[], titles: Map<string, string>, elsewhere: Elsewhere): string {
  const out: string[] = [];
  const clashes = ds.filter((d) => d.kind === 'pair' || d.c.conflictsRule);
  const fresh = ds.filter((d) => d.kind === 'rule' && !d.c.conflictsRule);
  const item = (d: Decision) => describeDecision(d, titles, true).split('\n').map((l) => `  ${l}`).join('\n');
  if (clashes.length) out.push(`${bold('Contradictions')}\n${clashes.map(item).join('\n\n')}`);
  if (fresh.length) out.push(`${bold('New rules')}\n${fresh.map(item).join('\n\n')}`);
  out.push(ds.length ? `${plural(ds.length, 'decision')} waiting. Run jlm review in a terminal to go through them, or jlm review accept|skip|reject <id>.` : 'Nothing to review.');
  if (elsewhere.waiting) out.push(dim(elsewhere.waiting === 1 ? '1 suggestion waits until you have said it more often.' : `${elsewhere.waiting} suggestions wait until you have said them more often.`));
  const more = elsewhereWords(elsewhere);
  if (more) out.push(more);
  return out.join('\n\n');
}

/** The members a combined rule was written from (rejecting it rejects them too, as the app does). */
function membersOf(l: Listing, id: string): Suggestion[] {
  for (const d of decisions(l)) if (d.kind === 'rule' && d.c.id === id) return d.members;
  return [];
}

export type Verb = 'accept' | 'skip' | 'reject';
export const VERBS: readonly Verb[] = ['accept', 'skip', 'reject'];

/** The service's word for each. "Skip" is the app's "Not now". */
const KIND: Record<Verb, string> = { accept: 'accept', skip: 'dismiss', reject: 'reject' };

/** One decision on one suggestion, from the command line. A suggestion that contradicts your rule needs the app or the interactive review. */
export async function decideOne(svc: ReviewService, verb: Verb, id: string): Promise<Suggestion> {
  const l = await svc.candidates();
  const c = findById([...l.pending, ...l.waiting], id, 'suggestion', 'jlm review list');
  if (verb === 'accept' && c.conflictsRule)
    throw new Error(`it contradicts your rule "${c.conflictsRule.text}": run jlm review to replace that rule or keep both`);
  await svc.review(c.id, { kind: KIND[verb] });
  if (verb === 'reject') for (const m of membersOf(l, c.id)) await svc.review(m.id, { kind: 'reject' });
  return c;
}

export interface Tally {
  accepted: number;
  skipped: number;
  rejected: number;
  left: number;
}

/** The interactive review: each decision in turn, one key each. Returns what was decided. */
export async function interactive(svc: ReviewService, io: Prompt): Promise<Tally> {
  const { titles, elsewhere } = contextOf(await svc.status());
  const queue = decisions(await svc.candidates());
  const tally: Tally = { accepted: 0, skipped: 0, rejected: 0, left: 0 };
  if (!queue.length) {
    io.out('Nothing to review.');
    const more = elsewhereWords(elsewhere);
    if (more) io.out(more);
    return tally;
  }
  io.out(dim(`${plural(queue.length, 'decision')} waiting. One key each; q stops, and the rest wait for next time.`));
  let quit = false;
  for (const [n, queued] of queue.entries()) {
    if (quit) {
      tally.left++;
      continue;
    }
    // Decided meanwhile (in the app, or with an earlier one here): skipped, as it is no longer asked.
    const d = decisions(await svc.candidates()).find((x) => suggestionsOf(x).map((c) => c.id).join() === suggestionsOf(queued).map((c) => c.id).join());
    if (!d) continue;
    io.out(`\n${dim(`${n + 1}/${queue.length}`)}\n${describeDecision(d, titles)}`);
    const outcome = d.kind === 'pair' ? await askPair(d, svc, io) : await askRule(d, svc, io);
    if (outcome === 'quit') {
      quit = true;
      tally.left++;
    } else if (outcome === 'next') tally.left++;
    else {
      for (const k of ['accepted', 'skipped', 'rejected'] as const) tally[k] += outcome[k];
    }
  }
  io.out(`\n${summary(tally)}`);
  const more = elsewhereWords(elsewhere);
  if (more) io.out(more);
  return tally;
}

type Outcome = 'quit' | 'next' | { accepted: number; skipped: number; rejected: number };
const decided = (accepted: number, skipped: number, rejected: number): Outcome => ({ accepted, skipped, rejected });

/** How to accept a suggestion that contradicts your rule: replace that rule, or keep both. Null: not now. */
async function resolution(c: Suggestion, io: Prompt): Promise<Record<string, unknown> | null> {
  if (!c.conflictsRule) return {};
  io.out(`  ${cyan('r')} replace your rule (it is deleted)   ${cyan('k')} keep both (they apply in different situations)   ${cyan('c')} cancel`);
  const k = await io.key('rkcq');
  return k === 'r' ? { resolve: 'replace' } : k === 'k' ? { resolve: 'keep-both' } : null;
}

async function askRule(d: Extract<Decision, { kind: 'rule' }>, svc: ReviewService, io: Prompt): Promise<Outcome> {
  const keys = `${cyan('a')} accept   ${cyan('e')} edit   ${cyan('s')} not now   ${cyan('r')} reject   ${cyan('n')} next   ${cyan('q')} quit`;
  for (;;) {
    io.out(keys);
    const k = await io.key('aesrnq');
    if (k === 'q') return 'quit';
    if (k === 'n') return 'next';
    if (k === 's') {
      await svc.review(d.c.id, { kind: 'dismiss' });
      io.out(dim('Not now: it comes back if you keep saying it.'));
      return decided(0, 1, 0);
    }
    if (k === 'r') {
      await svc.review(d.c.id, { kind: 'reject' });
      for (const m of d.members) await svc.review(m.id, { kind: 'reject' });
      io.out(red('✗ Rejected: it is never suggested again.'));
      return decided(0, 0, 1);
    }
    let text: string | null = null;
    if (k === 'e') {
      text = await io.line('Rule: ', d.c.text);
      if (!text) continue;
    }
    const resolve = await resolution(d.c, io);
    if (!resolve) continue;
    await svc.review(d.c.id, text !== null && text !== d.c.text ? { kind: 'edit', text, ...resolve } : { kind: 'accept', ...resolve });
    io.out(green('✓ Accepted.'));
    return decided(1, 0, 0);
  }
}

async function askPair(d: Extract<Decision, { kind: 'pair' }>, svc: ReviewService, io: Prompt): Promise<Outcome> {
  io.out(`${cyan('1')} keep the newer   ${cyan('2')} keep the older   ${cyan('b')} keep both   ${cyan('s')} not now   ${cyan('r')} reject both   ${cyan('n')} next   ${cyan('q')} quit`);
  const k = await io.key('12bsrnq');
  if (k === 'q') return 'quit';
  if (k === 'n') return 'next';
  if (k === 's') {
    for (const c of [d.newer, d.older]) await svc.review(c.id, { kind: 'dismiss' });
    io.out(dim('Not now: they come back if you keep saying them.'));
    return decided(0, 2, 0);
  }
  if (k === 'r') {
    for (const c of [d.newer, d.older]) await svc.review(c.id, { kind: 'reject' });
    io.out(red('✗ Rejected both: they are never suggested again.'));
    return decided(0, 0, 2);
  }
  if (k === 'b') {
    // Once the first is a rule, the second contradicts it: keeping both is what was chosen.
    await svc.review(d.newer.id, { kind: 'accept' });
    await svc.review(d.older.id, { kind: 'accept', resolve: 'keep-both' });
    io.out(green('✓ Accepted both.'));
    return decided(2, 0, 0);
  }
  const [keep, drop] = k === '1' ? [d.newer, d.older] : [d.older, d.newer];
  await svc.review(keep.id, { kind: 'accept' });
  await svc.review(drop.id, { kind: 'reject' });
  io.out(green(`✓ Kept the ${k === '1' ? 'newer' : 'older'}, rejected the other.`));
  return decided(1, 0, 1);
}

function summary(t: Tally): string {
  const done = [t.accepted && `${t.accepted} accepted`, t.skipped && `${t.skipped} not now`, t.rejected && `${t.rejected} rejected`].filter(Boolean);
  const lines = [done.length ? `Done: ${done.join(', ')}.` : 'Nothing decided.'];
  if (t.left) lines.push(`${plural(t.left, 'decision')} left for next time: jlm review`);
  if (t.accepted) lines.push('Accepted rules reach your agents when you apply: jlm apply --dry-run to see the change, jlm apply to write it.');
  return lines.join('\n');
}
