/**
 * Rule health: whether the rules that reached the user's agents are working.
 *
 * - Not followed: the user said a rule again, in SAID_AGAIN_SESSIONS or more agent sessions (not review comments)
 *   that started after it was applied, in a project where it applies. The agent had the rule and still needed telling, so the rule needs
 *   firmer wording or to become a red line. Restatements reach a rule as quotes (merge and dedupe attach them) or wait
 *   in the Inbox as suggestions it already covers; both count.
 * - Stale: a rule scoped to projects or platforms the user has not worked in for STALE_DAYS (or whose folders are
 *   gone), and that nobody has said in that time either. A global rule only after GLOBAL_STALE_DAYS without a new
 *   quote: a rule the agent follows is rarely repeated, so silence says little, and it is only offered for a look.
 *
 * What was applied, when, is recorded per rule with the wording, type and scope it was applied with: a rule changed
 * since counts as not applied until the next apply, so a reworded rule starts with a clean count.
 */
import { deleteSetting, getSetting, setSetting, type Db } from './db.js';
import { isDir } from './fsutil.js';
import { appliesTo, parseScope } from './playbooks/scope.js';
import { projectOf } from './projects.js';
import { hasAny } from './traits.js';
import { defaultSay, extraLine, line, type Say } from './distill/prompts.js';
import { clearPass, failedPass, resting } from './distill/rest.js';
import { parseJson, type Runner } from './runner/ask.js';
import type { Learner, RunError } from './runner/run.js';
import type { AgentId, Rule } from './types.js';

/** Sessions (after the rule was applied) in which the user said it again before it is flagged. */
const SAID_AGAIN_SESSIONS = 2;
/** Days without work in a rule's scope, and without anyone saying it, before it is offered for removal. */
const STALE_DAYS = 90;
/** Days since a global rule's newest quote before it is offered for a look (it may just be followed). */
const GLOBAL_STALE_DAYS = 120;
const DAY = 86_400_000;

const APPLIED = 'rules:applied';
const WATCH = 'rules:watch';
const KEPT = 'rules:kept';
const STRONGER = 'rules:stronger:v2';
/** Wording suggested before it was checked against the other rules: dropped, so it is asked for again. */
const STRONGER_UNCHECKED = 'rules:stronger';
/** Per rule: the wording it was asked for and what was offered ('' for nothing better); `again`: to be asked once more. */
type Stronger = Record<string, { forText: string; text: string; again?: true }>;
/** Rules held back: kept in their playbook, not written for the agents (Hold back, on the Apply page and Playbooks). */
const HELD = 'rules:held';

/** Per rule: when it was applied in its current form, by which apply, and which agents (session sources) got it. */
type Applied = Record<string, { at: string; sig: string; applyId: string; agents?: AgentId[] }>;
const read = <T>(db: Db, key: string): T => JSON.parse(getSetting(db, key) ?? '{}') as T;
const write = (db: Db, key: string, v: unknown) => setSetting(db, key, JSON.stringify(v));
const sig = (r: Pick<Rule, 'type' | 'scope' | 'text' | 'paths'>) => `${r.type}|${r.scope}|${(r.paths ?? []).join(',')}|${r.text}`;

/**
 * After an apply: each rule written for `agents` is applied from now, unless it already was in this form (then the
 * agents it reached are added).
 */
export function markApplied(db: Db, rules: readonly Rule[], applyId: string, now: Date, agents: readonly AgentId[]): void {
  const applied = read<Applied>(db, APPLIED);
  for (const r of rules) {
    const a = applied[r.id];
    applied[r.id] = a?.sig === sig(r) ? { ...a, agents: [...new Set([...(a.agents ?? []), ...agents])] } : { at: now.toISOString(), sig: sig(r), applyId, agents: [...agents] };
  }
  write(db, APPLIED, applied);
}

/** Rules held back: the apply leaves them out, so their agents' files lose them on the next apply. */
export function held(db: Db): Set<string> {
  return new Set(Object.keys(read<Record<string, string>>(db, HELD)));
}

/** Holds a rule back, or sends it again. */
export function hold(db: Db, ruleId: string, on: boolean, now: Date): void {
  const m = read<Record<string, string>>(db, HELD);
  if (on) m[ruleId] = now.toISOString();
  else delete m[ruleId];
  write(db, HELD, m);
}

/** Rules an apply took out of every agent's files (held back): not applied any more, so sending one again is new. */
export function unmarkApplied(db: Db, ids: readonly string[]): void {
  const applied = read<Applied>(db, APPLIED);
  if (ids.some((id) => id in applied)) write(db, APPLIED, Object.fromEntries(Object.entries(applied).filter(([id]) => !ids.includes(id))));
}

/**
 * An undone apply: the rules it applied in their current form are not applied any more. `first`, when known, are the
 * ones no agent had before it; the others are back in the form agents had, so they stay on record as changed.
 */
export function forgetApply(db: Db, applyId: string, first?: readonly string[]): void {
  const out: Applied = {};
  for (const [id, a] of Object.entries(read<Applied>(db, APPLIED))) {
    if (a.applyId !== applyId && !(a.sig === '' && first?.includes(id))) out[id] = a;
    else if (first && !first.includes(id)) out[id] = { ...a, sig: '' };
  }
  write(db, APPLIED, out);
}

/**
 * Rules that have not reached the agents in their current form: `new` never applied, `changed` applied before in
 * other wording, type or scope. What the next apply sends, rule by rule.
 */
export function notApplied(db: Db, rules: readonly Rule[]): { rule: Rule; change: 'new' | 'changed' }[] {
  const applied = read<Applied>(db, APPLIED);
  return rules.flatMap((rule) => {
    const a = applied[rule.id];
    return a?.sig === sig(rule) ? [] : [{ rule, change: a ? ('changed' as const) : ('new' as const) }];
  });
}

/** When the rule reached the agents in its current form, if it has. */
function appliedAt(db: Db, r: Rule, applied = read<Applied>(db, APPLIED)): string | undefined {
  const a = applied[r.id];
  return a && a.sig === sig(r) ? a.at : undefined;
}

export interface NotFollowed {
  ruleId: string;
  /** Sessions since it was applied (or since the user chose to keep watching) in which they said it again. */
  sessions: number;
  /** When it reached the agents in its current form. */
  appliedAt: string;
  /** Where counting starts: the apply, or a later "Keep watching". */
  since: string;
  lastSaidAt: string;
  /** The quotes that said it again, newest first. */
  evidenceIds: string[];
  /** Firmer wording the model suggested for exactly this text, if it has. */
  stronger?: string;
}

/**
 * Applied rules the user keeps saying again. `covered` maps a rule to the pending suggestions that restate it (the
 * Inbox's "already covered" ones), whose quotes count too. Only prompts to agents that got the rule count: the ones
 * it was applied to, among `agents` (those the user still gives rules to).
 */
export function notFollowed(db: Db, rules: readonly Rule[], covered: ReadonlyMap<string, readonly string[]>, agents: readonly AgentId[]): NotFollowed[] {
  const applied = read<Applied>(db, APPLIED);
  const watch = read<Record<string, string>>(db, WATCH);
  const stronger = read<Stronger>(db, STRONGER);
  // Only prompts typed to an agent: a review comment says nothing about whether agents follow the rules.
  const ev = db.prepare(
    `SELECT e.id, e.project, e.ts, s.started_at AS started, e.session_id AS session, s.agent
     FROM evidence e JOIN sessions s ON s.id = e.session_id WHERE e.id = ? AND e.kind = 'prompt'`,
  );
  const out: NotFollowed[] = [];
  for (const r of rules) {
    const at = appliedAt(db, r, applied);
    if (!at) continue;
    const since = watch[r.id] && watch[r.id]! > at ? watch[r.id]! : at;
    const got = new Set((applied[r.id]!.agents ?? agents).filter((a) => agents.includes(a)));
    const rows = [...new Set([...r.evidenceIds, ...(covered.get(r.id) ?? [])])]
      .map((id) => ev.get(id) as { id: string; project: string; ts: string; started: string; session: string; agent: AgentId } | undefined)
      // Only sessions with an agent that got the rule, started after the apply (so it had the rule loaded).
      .filter((x): x is NonNullable<typeof x> => !!x && got.has(x.agent) && x.started > since && appliesTo(r.scope, x.project))
      .sort((a, b) => b.ts.localeCompare(a.ts));
    const sessions = new Set(rows.map((x) => x.session)).size;
    if (sessions < SAID_AGAIN_SESSIONS) continue;
    const s = stronger[r.id];
    out.push({ ruleId: r.id, sessions, appliedAt: at, since, lastSaidAt: rows[0]!.ts, evidenceIds: rows.map((x) => x.id), ...(s?.forText === r.text && s.text ? { stronger: s.text } : {}) });
  }
  return out;
}

/** "Keep watching": counting starts again from now. */
export function keepWatching(db: Db, ruleId: string, now: Date): void {
  write(db, WATCH, { ...read<Record<string, string>>(db, WATCH), [ruleId]: now.toISOString() });
}

export interface Stale {
  ruleId: string;
  /**
   * `gone`: none of its projects is on this computer any more; `quiet`: no sessions where it applies in STALE_DAYS;
   * `unsaid`: a global rule nobody said in GLOBAL_STALE_DAYS (`lastSaidAt`).
   */
  reason: 'gone' | 'quiet' | 'unsaid';
  /** The last session where it applies, if any. */
  lastWorkedAt?: string;
  /** When it was last said (its newest quote). */
  lastSaidAt?: string;
  /** Why, in a sentence, for a reason the Inbox has no wording of its own for. */
  detail?: string;
}

/**
 * Scoped rules whose projects or platforms went quiet (or whose folders are gone) and that nobody said in STALE_DAYS.
 * `repos`: the repos sessions ran in that still exist, with when the last one started. A rule the user chose to keep
 * is offered again only after another STALE_DAYS.
 */
export function stale(db: Db, rules: readonly Rule[], repos: readonly { root: string; traits: readonly string[]; lastAt: string }[], now: Date): Stale[] {
  const cutoff = new Date(now.getTime() - STALE_DAYS * DAY).toISOString();
  const globalCutoff = new Date(now.getTime() - GLOBAL_STALE_DAYS * DAY).toISOString();
  const kept = read<Record<string, string>>(db, KEPT);
  const lastSaid = db.prepare(`SELECT MAX(ts) AS ts FROM evidence WHERE id IN (SELECT value FROM json_each(?))`);
  // A global rule learned from old history may have been decided just now: silence counts from when it was accepted (or reached the
  // agents in its current form), not only from its newest quote. The suggestion accepted as the rule has its id (a
  // promotion's row has its own and names the rule in promotion_of).
  const acceptedAt = db.prepare(`SELECT MAX(updated_at) AS ts FROM candidates WHERE status = 'accepted' AND (id = ? OR promotion_of = ?)`);
  const applied = read<Applied>(db, APPLIED);
  /** When the developer took the rule on: accepted, or applied in its current form, whichever is later. */
  const decidedAt = (r: Rule) => [(acceptedAt.get(r.id, r.id) as { ts: string | null }).ts ?? '', appliedAt(db, r, applied) ?? ''].sort().at(-1)!;
  const out: Stale[] = [];
  for (const r of rules) {
    const p = parseScope(r.scope);
    if (p.kind === 'global') {
      // A rule with no quotes was written by hand: nothing to go stale.
      if (!r.evidenceIds.length || (kept[r.id] ?? '') > globalCutoff) continue;
      const said = (lastSaid.get(JSON.stringify(r.evidenceIds)) as { ts: string | null }).ts;
      if (!said || said > globalCutoff || decidedAt(r) > globalCutoff) continue;
      const days = Math.floor((now.getTime() - Date.parse(said)) / DAY);
      out.push({ ruleId: r.id, reason: 'unsaid', lastSaidAt: said, detail: `You haven't said this in ${days} days. If your agents follow it, keep it; if your work changed, remove it.` });
      continue;
    }
    if ((kept[r.id] ?? '') > cutoff) continue;
    const said = (lastSaid.get(JSON.stringify(r.evidenceIds)) as { ts: string | null }).ts ?? r.updatedAt;
    if (said > cutoff) continue;
    let reason: Stale['reason'] = 'quiet';
    let mine: typeof repos;
    if (p.kind === 'project') {
      const roots = p.refs.map((ref) => projectOf(ref).root).filter((x): x is string => !!x && isDir(x));
      if (!roots.length && p.refs.every((ref) => !ref.startsWith('github:'))) reason = 'gone';
      mine = repos.filter((x) => roots.includes(x.root));
    } else mine = repos.filter((x) => hasAny(x.traits, p.traits));
    const lastWorkedAt = mine.map((x) => x.lastAt).sort().at(-1);
    if (reason === 'quiet' && lastWorkedAt && lastWorkedAt > cutoff) continue;
    out.push({ ruleId: r.id, reason, ...(lastWorkedAt ? { lastWorkedAt } : {}) });
  }
  return out;
}

/** "Keep it": not offered for removal again for another STALE_DAYS. */
export function keepRule(db: Db, ruleId: string, now: Date): void {
  write(db, KEPT, { ...read<Record<string, string>>(db, KEPT), [ruleId]: now.toISOString() });
}

/** Forgets what was recorded about deleted rules. */
export function forgetRules(db: Db, ids: readonly string[]): void {
  for (const key of [APPLIED, WATCH, KEPT, STRONGER, HELD]) {
    const m = read<Record<string, unknown>>(db, key);
    if (ids.some((id) => id in m)) write(db, key, Object.fromEntries(Object.entries(m).filter(([id]) => !ids.includes(id))));
  }
}

const STRONGER_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['rules'],
  properties: { rules: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['id', 'text'], properties: { id: { type: 'string' }, text: { type: 'string' } } } } },
} as const;

/** The firmer-wording prompt around its rules; `others` are the rules it must not contradict. */
export function wordingTemplate(say: Say, rules: readonly string[], others: readonly string[] = []): string {
  return [
    "Each rule below is in a developer's agent instructions (CLAUDE.md, AGENTS.md, GEMINI.md or Cursor rules), yet they had to say it again in later sessions: the agent did not follow it.",
    ...line(say('wording.how')),
    ...extraLine(say, 'wording'),
    ...(others.length ? ['- The new wording must hold together with "Their other rules" below: never contradict one (a red line above all), and do not repeat what one already says.'] : []),
    '',
    'Return only JSON: {"rules":[{"id","text"}]}',
    '',
    ...rules,
    ...(others.length ? ['', 'Their other rules:', ...others] : []),
  ].join('\n');
}

const CLASH_SCHEMA = { type: 'object', additionalProperties: false, required: ['conflicts'], properties: { conflicts: { type: 'array', items: { type: 'string' } } } } as const;

/** Asks which of the new wordings cannot be followed together with another rule. */
const clashPrompt = (wordings: readonly string[], others: readonly string[]) =>
  [
    "A developer's agent instructions are about to get the new wordings below. Find the ones an agent could not follow without breaking another of their rules in the same situation, e.g. \"when asked to commit, push to main\" against \"commit never means push\". Overlap or repetition is not a conflict.",
    'Return only JSON: {"conflicts":["id"]}, the ids of those new wordings; an empty list when there are none.',
    '',
    'New wordings:',
    ...wordings,
    '',
    'Their other rules:',
    ...others,
  ].join('\n');

/** Firmer wording is asked for once more (Settings → Prompts, after an edit); what was offered stays until then. */
export function strongerAgain(db: Db): void {
  const m = read<Stronger>(db, STRONGER);
  write(db, STRONGER, Object.fromEntries(Object.entries(m).map(([id, x]) => [id, { ...x, again: true }])));
  clearPass(db, STRONGER);
}

/**
 * Asks the model once for firmer wording of the rules that are not followed and have no suggestion for their current
 * text yet, shown the other rules (`rules`), and checks what it wrote against them. Best-effort, like the playbook suggestions: a failure suggests nothing and a later learning run tries again (rest.ts).
 */
export async function suggestStronger(
  db: Db,
  agent: Learner,
  run: Runner,
  rules: readonly Rule[],
  flagged: readonly NotFollowed[],
  quote: (evidenceIds: string[]) => string[],
  model?: string,
  say: Say = defaultSay,
  now = new Date(),
): Promise<{ suggested: number; error?: string }> {
  deleteSetting(db, STRONGER_UNCHECKED);
  const byId = new Map(rules.map((r) => [r.id, r]));
  const stronger = read<Stronger>(db, STRONGER);
  // Asked once per wording: an answer that offered nothing better is remembered too (an empty text).
  const todo = flagged.filter((f) => byId.has(f.ruleId) && (stronger[f.ruleId]?.forText !== byId.get(f.ruleId)!.text || stronger[f.ruleId].again));
  if (!todo.length) return { suggested: 0 };
  const of = [agent, model ?? '', ...todo.map((f) => `${f.ruleId}:${byId.get(f.ruleId)!.text}`)];
  if (resting(db, STRONGER, of, now)) return { suggested: 0 };
  const failed = (kind: RunError, message: string) => {
    failedPass(db, STRONGER, of, now, kind);
    return { suggested: 0, error: `${kind}: ${message}` };
  };
  const asked = new Set(todo.map((f) => f.ruleId));
  const ruleLine = (r: Rule) => `- [${r.type}, ${r.scope}] ${r.text}`;
  const others = rules.filter((r) => !asked.has(r.id)).map(ruleLine);
  const prompt = wordingTemplate(
    say,
    todo.flatMap((f) => [`id ${f.ruleId}: ${byId.get(f.ruleId)!.text}`, ...quote(f.evidenceIds.slice(0, 3)).map((q) => `  said again: ${q.replace(/\s+/g, ' ').slice(0, 300)}`)]),
    others,
  );
  const res = await run({ agent, prompt, model, jsonSchema: STRONGER_SCHEMA });
  if (!res.ok) return failed(res.error, res.message);
  let list: unknown;
  try {
    list = (parseJson(res.text, 'rules') as { rules?: unknown })?.rules;
  } catch {
    return failed('bad-output', 'not JSON');
  }
  if (!Array.isArray(list)) return failed('bad-output', 'missing rules');
  const offered = new Map<string, string>();
  for (const x of list as { id?: unknown; text?: unknown }[]) {
    const r = typeof x?.id === 'string' ? byId.get(x.id) : undefined;
    const text = typeof x?.text === 'string' ? x.text.replace(/\s+/g, ' ').trim().slice(0, 500) : '';
    if (!r || !text || text === r.text || !asked.has(r.id)) continue;
    offered.set(r.id, text);
  }
  // Checked on its own before it is offered: one that contradicts another rule is not. Unchecked, nothing is kept and
  // a later learning run asks again.
  if (offered.size && rules.length > 1) {
    const unchanged = rules.filter((r) => !offered.has(r.id)).map(ruleLine);
    // The rules being reworded are each other's "other rules" too, in the wording they have now.
    const current = [...offered.keys()].map((id) => `- (now ${id}) ${ruleLine(byId.get(id)!).slice(2)}`);
    const check = await run({ agent, prompt: clashPrompt([...offered].map(([id, text]) => `id ${id}: ${text}`), [...unchanged, ...(offered.size > 1 ? current : [])]), model, jsonSchema: CLASH_SCHEMA });
    if (!check.ok) return failed(check.error, check.message);
    let conflicts: unknown;
    try {
      conflicts = (parseJson(check.text, 'conflicts') as { conflicts?: unknown })?.conflicts;
    } catch {
      return failed('bad-output', 'not JSON');
    }
    if (!Array.isArray(conflicts)) return failed('bad-output', 'missing conflicts');
    for (const id of conflicts) offered.delete(id as string);
  }
  for (const f of todo) {
    const forText = byId.get(f.ruleId)!.text;
    const had = stronger[f.ruleId];
    // Asked again and nothing better came: what was offered before still stands.
    stronger[f.ruleId] = { forText, text: offered.get(f.ruleId) ?? (had?.forText === forText ? had.text : '') };
  }
  write(db, STRONGER, stronger);
  clearPass(db, STRONGER);
  return { suggested: offered.size };
}
