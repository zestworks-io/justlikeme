/**
 * Suggests new playbooks from what the user actually says. Rules that fit nowhere land in the catch-all (Work style),
 * and a playbook can grow until it holds several topics; when a group of them shares one theme that no playbook
 * covers, the model proposes a playbook for it. The user accepts or rejects it in the Inbox (core.ts moves the rules).
 *
 * One model call, only when enough has changed since the last look. Best-effort: a failure suggests nothing.
 */
import { randomUUID } from 'node:crypto';
import { getSetting, setSetting, type Db } from '../db.js';
import { runAgent, type Learner, type RunError } from '../runner/run.js';
import { parseJson, type Runner } from '../runner/ask.js';
import { FALLBACK, playbookDefs, type PlaybookDef } from '../playbooks/registry.js';
import type { DomainId, Rule } from '../types.js';
import { learnedPending } from './extract.js';
import { containsSecret } from '../redact.js';
import { defaultSay, extraLine, line, type Say } from './prompts.js';
import { clearPass, failedPass, resting } from './rest.js';

/** A theme needs this many rules to be worth its own playbook. */
export const MIN_THEME = 4;
/** A playbook this big is looked at for a theme to split out. */
const BIG_PLAYBOOK = 20;
/** Look again once this many rules are new to the playbooks being looked at. */
const NEW_ENOUGH = 3;
const MAX_SUGGESTIONS = 3;
/** The first look (onboarding's first learning run) reads every rule and may suggest more at once. */
const MAX_FIRST = 6;
const KEY = 'playbook-suggestions:v1';
const SEEN = 'playbook-suggest:seen';
/** The next look reads every rule as new (Settings → Prompts, after an edit); it stays a later look, not the first. */
export function playbooksAgain(db: Db): void {
  if (getSetting(db, SEEN) !== undefined) setSetting(db, SEEN, '[]');
  clearPass(db, SEEN);
}

type SuggestedItem = { kind: 'candidate' | 'rule'; id: string };
export interface PlaybookSuggestion {
  id: string;
  title: string;
  covers: string;
  when: string;
  items: SuggestedItem[];
  status: 'pending' | 'accepted' | 'rejected';
  createdAt: string;
}

export const suggestions = (db: Db): PlaybookSuggestion[] => JSON.parse(getSetting(db, KEY) ?? '[]') as PlaybookSuggestion[];
export const saveSuggestions = (db: Db, xs: PlaybookSuggestion[]) => setSetting(db, KEY, JSON.stringify(xs));

const SUGGEST_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['suggestions'],
  properties: {
    suggestions: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['title', 'covers', 'when', 'items'],
        properties: { title: { type: 'string' }, covers: { type: 'string' }, when: { type: 'string' }, items: { type: 'array', items: { type: 'string' } } },
      },
    },
  },
} as const;

type Item = { label: string; ref: SuggestedItem; domain: DomainId; text: string };

/**
 * The rules worth looking at: everything in the catch-all, and every rule in a playbook big enough to split. The first
 * look takes every rule, so a theme spread across several playbooks is found too.
 */
function itemsToLook(db: Db, rules: Rule[], first: boolean): Item[] {
  const pending = learnedPending(db);
  const all = [
    ...pending.map((c) => ({ ref: { kind: 'candidate' as const, id: c.id }, domain: c.domain, text: c.text })),
    ...rules.map((r) => ({ ref: { kind: 'rule' as const, id: r.id }, domain: r.domain, text: r.text })),
  ];
  const count = new Map<DomainId, number>();
  for (const x of all) count.set(x.domain, (count.get(x.domain) ?? 0) + 1);
  const look = (d: DomainId) => (d === FALLBACK ? (count.get(d) ?? 0) >= MIN_THEME : (count.get(d) ?? 0) >= BIG_PLAYBOOK);
  return all.filter((x) => first || look(x.domain)).map((x, i) => ({ ...x, label: `i${i + 1}` }));
}

function buildSuggestPrompt(playbooks: PlaybookDef[], items: Item[], rejected: string[], max: number, say: Say): string {
  return playbooksTemplate(say, {
    playbooks: playbooks.map((p) => `- ${p.id}: ${p.title}${p.covers ? ` — ${p.covers}` : ''}`),
    rejected,
    rules: items.map((x) => `${x.label} [${x.domain}] ${x.text.replace(/\s+/g, ' ').slice(0, 300)}`),
  }, max);
}

/** The playbook prompt around its data. */
export function playbooksTemplate(say: Say, d: Record<'playbooks' | 'rejected' | 'rules', readonly string[]>, max = MAX_SUGGESTIONS): string {
  return [
    'These are one developer\'s working standards, sorted into playbooks. Each playbook becomes a skill their coding agent loads when the work matches.',
    max > MAX_SUGGESTIONS
      ? 'Below is every rule they have so far: find the kinds of work they keep coming back to that no playbook covers yet.'
      : 'Some of the rules below sit in the catch-all (workstyle) or in a playbook that has grown to cover several topics.',
    '',
    'Their playbooks (id: what it covers):',
    ...d.playbooks,
    '',
    'Suggest a new playbook only where:',
    `- at least ${MIN_THEME} of the rules below share one theme, a kind of work the agent would recognise on its own ("Desktop apps", "Privacy & compliance", "Progress & loading states");`,
    ...line(say('playbooks.worth')),
    `At most ${max}. If nothing qualifies, return {"suggestions": []}.`,
    ...(d.rejected.length ? ['', `The developer already turned these down; never suggest them again or under another name: ${d.rejected.join('; ')}.`] : []),
    ...extraLine(say, 'playbooks'),
    '',
    'For each: title (2–4 words, in the language of the rules), covers (one line: what belongs, and what stays in other playbooks), when (when an agent should load it, as a gerund phrase such as "building or packaging desktop apps"), items (the labels of the rules that move into it).',
    '',
    'Return only JSON: {"suggestions":[{"title","covers","when","items"}]}',
    '',
    'Rules (label [playbook] text):',
    ...d.rules,
  ].join('\n');
}

export async function suggestPlaybooks(
  db: Db,
  agent: Learner,
  run: Runner = runAgent,
  opts: { rules?: Rule[]; model?: string; now?: Date; say?: Say } = {},
): Promise<{ suggested: number; error?: string }> {
  const before = getSetting(db, SEEN);
  const first = before === undefined;
  const max = first ? MAX_FIRST : MAX_SUGGESTIONS;
  const items = itemsToLook(db, opts.rules ?? [], first);
  const seen = new Set<string>(JSON.parse(before ?? '[]'));
  const fresh = items.filter((x) => !seen.has(x.ref.id)).length;
  if (items.length < MIN_THEME || fresh < Math.min(NEW_ENOUGH, items.length)) return { suggested: 0 };

  const at = opts.now ?? new Date();
  const of = [agent, opts.model ?? '', ...items.map((x) => x.ref.id)];
  if (resting(db, SEEN, of, at)) return { suggested: 0 };
  const failed = (kind: RunError, message: string) => {
    failedPass(db, SEEN, of, at, kind);
    return { suggested: 0, error: `${kind}: ${message}` };
  };

  const rejectedTitles = () => suggestions(db).filter((s) => s.status === 'rejected').map((s) => s.title);
  const res = await run({ agent, prompt: buildSuggestPrompt(playbookDefs(db), items, rejectedTitles(), max, opts.say ?? defaultSay), model: opts.model, jsonSchema: SUGGEST_SCHEMA });
  if (!res.ok) return failed(res.error, res.message);
  let list: unknown;
  try {
    list = (parseJson(res.text, 'suggestions') as { suggestions?: unknown })?.suggestions;
  } catch {
    return failed('bad-output', 'not JSON');
  }
  if (!Array.isArray(list)) return failed('bad-output', 'missing suggestions');

  // Read again after the model call: the user may have decided a suggestion or added a playbook meanwhile.
  const all = suggestions(db);
  const byLabel = new Map(items.map((x) => [x.label, x]));
  const taken = new Set([...playbookDefs(db).map((p) => p.title.toLowerCase()), ...rejectedTitles().map((t) => t.toLowerCase())]);
  const now = at.toISOString();
  const out: PlaybookSuggestion[] = [];
  for (const s of list.slice(0, max) as { title?: unknown; covers?: unknown; when?: unknown; items?: unknown }[]) {
    if (typeof s?.title !== 'string' || !Array.isArray(s.items)) continue;
    const title = s.title.replace(/\s+/g, ' ').trim().slice(0, 60);
    const refs = [...new Set(s.items.filter((l): l is string => typeof l === 'string'))].map((l) => byLabel.get(l)?.ref).filter((r): r is SuggestedItem => !!r);
    if (!title || taken.has(title.toLowerCase()) || refs.length < MIN_THEME) continue;
    taken.add(title.toLowerCase());
    const str = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');
    const covers = str(s.covers, 400);
    const when = str(s.when, 200);
    // Model output is stored and becomes a skill's description: never a secret, however it got there.
    if ([title, covers, when].some(containsSecret)) continue;
    out.push({ id: randomUUID(), title, covers, when, items: refs, status: 'pending', createdAt: now });
  }
  // A new look replaces the open suggestions (their rules were looked at again); decided ones are kept.
  saveSuggestions(db, [...all.filter((s) => s.status !== 'pending'), ...out]);
  setSetting(db, SEEN, JSON.stringify(items.map((x) => x.ref.id)));
  clearPass(db, SEEN);
  return { suggested: out.length };
}
