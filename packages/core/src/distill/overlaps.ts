/**
 * Accepted rules compared with each other: ones that say much the same are offered as one merged rule, and pairs that
 * contradict are flagged, both on the Apply page before they reach an agent. Dedupe (dedupe.ts) only ever decides
 * suggestions, so rules accepted or reworded one at a time can drift into each other unseen. Nothing is changed here:
 * the developer merges, edits, deletes or keeps apart (Core.mergeRules, keepApart).
 *
 * One model call, only when a rule is new or changed since the last look. Best-effort: a failure finds nothing.
 */
import { randomUUID } from 'node:crypto';
import { deleteSetting, getSetting, setSetting, type Db } from '../db.js';
import { normalizePaths, parseScope, pathsOverlap } from '../playbooks/scope.js';
import { containsSecret } from '../redact.js';
import { parseJson, type Runner } from '../runner/ask.js';
import type { Learner, RunError } from '../runner/run.js';
import type { Rule, Scope } from '../types.js';
import { nearbyChunks } from './dedupe.js';
import { defaultSay, extraLine, line, type Say } from './prompts.js';
import { clearPass, failedPass, resting } from './rest.js';

/** What was found and not decided yet. */
const FOUND = 'rules:overlaps';
/** The rules compared so far, by mark: a new, reworded or rescoped one is compared again. */
const COMPARED = 'rules:compared';
/** Pairs the developer keeps apart: merges by the rules' ids, contradictions by their marks (a reworded rule may clash anew). */
const APART = 'rules:apart';

/** A longer merged rule is several habits in one. */
const MAX_MERGED_WORDS = 70;

type Marked = Pick<Rule, 'id' | 'type' | 'scope' | 'text' | 'paths'>;
const mark = (r: Marked) => JSON.stringify([r.id, r.type, r.scope, normalizePaths(r.paths) ?? [], r.text]);
const pairKey = (a: string, b: string) => [a, b].sort().join(' ');
const pairs = <T>(xs: readonly T[]): [T, T][] => xs.flatMap((a, i) => xs.slice(i + 1).map((b): [T, T] => [a, b]));

/** Stored findings name their rules by id and mark: one is dropped as soon as a rule in it is changed or gone. */
interface StoredMerge { id: string; rules: { id: string; mark: string }[]; text: string; type: Rule['type'] }
interface StoredClash { id: string; rules: { id: string; mark: string }[]; why: string }
interface Found { merges: StoredMerge[]; clashes: StoredClash[] }

export interface Merge { id: string; rules: Rule[]; text: string; type: Rule['type']; scope: Scope }
export interface RuleClash { id: string; rules: [Rule, Rule]; /** What cannot both be done, in a sentence. */ why: string }
export interface Overlaps {
  merges: Merge[];
  clashes: RuleClash[];
  /** Rules new or changed since rules were last compared. */
  uncompared: number;
}

const read = <T>(db: Db, key: string, none: T): T => JSON.parse(getSetting(db, key) ?? 'null') ?? none;
const write = (db: Db, key: string, v: unknown) => setSetting(db, key, JSON.stringify(v));
const found = (db: Db) => read<Found>(db, FOUND, { merges: [], clashes: [] });
const apart = (db: Db) => new Set(read<string[]>(db, APART, []));
const compared = (db: Db) => new Set(read<string[]>(db, COMPARED, []));

/** Every rule is compared again on the next look (Settings → Prompts, after an edit). */
export function compareAgain(db: Db): void {
  deleteSetting(db, COMPARED);
  clearPass(db, COMPARED);
}

/**
 * Where a merged rule applies, or null when these rules cannot be one: a project's rule stays with its project, a red
 * line is only merged with red lines, and path limits must be the same.
 */
export function mergedScope(rules: readonly Rule[]): Scope | null {
  if (rules.some((r) => r.type === 'redline') && !rules.every((r) => r.type === 'redline')) return null;
  if (new Set(rules.map((r) => (normalizePaths(r.paths) ?? []).join(','))).size > 1) return null;
  const scopes = [...new Set(rules.map((r) => r.scope))];
  if (scopes.length === 1) return scopes[0]!;
  return scopes.includes('global') && scopes.every((s) => parseScope(s).kind !== 'project') ? 'global' : null;
}

/** Whether both rules can reach an agent at once: two rules for different projects never do. */
function meet(a: Rule, b: Rule): boolean {
  const [x, y] = [parseScope(a.scope), parseScope(b.scope)];
  if (x.kind === 'project' && y.kind === 'project' && !x.refs.some((r) => y.refs.includes(r))) return false;
  return pathsOverlap(a.paths, b.paths);
}

/** The findings that still hold for `rules` (the ones agents get). */
export function overlaps(db: Db, rules: readonly Rule[]): Overlaps {
  const now = new Map(rules.map((r) => [r.id, { r, m: mark(r) }]));
  const current = (xs: { id: string; mark: string }[]) => {
    const out = xs.flatMap((x) => (now.get(x.id)?.m === x.mark ? [now.get(x.id)!.r] : []));
    return out.length === xs.length ? out : null;
  };
  const f = found(db);
  const seen = compared(db);
  return {
    merges: f.merges.flatMap((x) => {
      const rs = current(x.rules);
      const scope = rs && mergedScope(rs);
      return rs && scope ? [{ id: x.id, rules: rs, text: x.text, type: x.type, scope }] : [];
    }),
    clashes: f.clashes.flatMap((x) => {
      const rs = current(x.rules);
      return rs ? [{ id: x.id, rules: rs as [Rule, Rule], why: x.why }] : [];
    }),
    uncompared: rules.length < 2 ? 0 : [...now.values()].filter((x) => !seen.has(x.m)).length,
  };
}

/** The developer keeps these rules as they are: this merge or contradiction is not offered again. */
export function keepApart(db: Db, x: Merge | RuleClash): void {
  const keys = 'why' in x ? [pairKey(mark(x.rules[0]), mark(x.rules[1]))] : pairs(x.rules).map(([a, b]) => pairKey(a.id, b.id));
  write(db, APART, [...new Set([...apart(db), ...keys])]);
  drop(db, x.id);
}

function drop(db: Db, id: string): void {
  const f = found(db);
  write(db, FOUND, { merges: f.merges.filter((x) => x.id !== id), clashes: f.clashes.filter((x) => x.id !== id) });
}

/**
 * After `x` became `merged`: a contradiction with one of its rules is now one with the merged rule, so merging never
 * hides it; one between two of them is settled.
 */
export function settleMerge(db: Db, x: Merge, merged: Rule): void {
  drop(db, x.id);
  const f = found(db);
  const was = new Set(x.rules.map((r) => r.id));
  const seen = new Set<string>();
  const clashes = f.clashes.flatMap((c) => {
    const rules = c.rules.map((r) => (was.has(r.id) ? { id: merged.id, mark: mark(merged) } : r));
    const key = pairKey(rules[0]!.id, rules[1]!.id);
    if (rules[0]!.id === rules[1]!.id || seen.has(key)) return [];
    seen.add(key);
    return [{ ...c, rules }];
  });
  write(db, FOUND, { ...f, clashes });
}

const TYPES: Rule['type'][] = ['rule', 'procedure', 'environment', 'redline'];
const ids = { type: 'array', items: { type: 'string' } } as const;
const SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['merge', 'conflicts'],
  properties: {
    merge: {
      type: 'array',
      items: { type: 'object', additionalProperties: false, required: ['ids', 'text', 'type'], properties: { ids, text: { type: 'string' }, type: { type: 'string', enum: TYPES } } },
    },
    conflicts: { type: 'array', items: { type: 'object', additionalProperties: false, required: ['ids', 'why'], properties: { ids, why: { type: 'string' } } } },
  },
} as const;

/** The comparing prompt around its rules. */
export function comparingTemplate(say: Say, rules: readonly string[]): string {
  return [
    "Below are the rules in one developer's agent instructions, from every playbook. They were accepted one at a time, so some repeat each other and some contradict.",
    ...line(say('comparing.merge'), '- "merge": '),
    `  For each merge group also write "text": the one rule that replaces them, imperative, in the language they use, at most ${MAX_MERGED_WORDS} words. Keep every distinct requirement, trigger, tool name and exception; add none. If that does not fit, make smaller groups or leave them apart. And "type": procedure if it has ordered steps, else the type most of them have. A redline is only merged with redlines, and a rule scoped "project:…" only with rules of the same scope.`,
    ...line(say('comparing.conflicts'), '- "conflicts": exactly two rules ', ' "why": one short plain sentence, in the language of the rules, saying what cannot both be done.'),
    '- Rules that contradict each other are never in one merge group. An id is in at most one merge group; it may be in several conflicts.',
    ...extraLine(say, 'comparing'),
    '',
    'Return only JSON: {"merge":[{"ids":["a1","a4"],"text":"…","type":"rule"}],"conflicts":[{"ids":["a2","a3"],"why":"…"}]}. Empty lists when nothing qualifies.',
    '',
    'Rules (one JSON object per line):',
    ...rules,
  ].join('\n');
}

const words = (text: string) => text.split(/\s+/).filter(Boolean).length + (text.match(/\p{Script=Han}/gu)?.length ?? 0) / 2;

/**
 * Compares the rules when any is new or changed. `rules` is read again after each model call: a rule changed or
 * deleted meanwhile takes what was found about it along. What a call was about is marked as compared with its findings,
 * so a comparison cut short goes on from there.
 */
export async function compareRules(
  db: Db,
  agent: Learner,
  run: Runner,
  rules: () => readonly Rule[],
  /** `asked`: the developer pressed Check now, so it is tried however often it failed (rest.ts). */
  opts: { model?: string; say?: Say; now?: Date; asked?: boolean } = {},
): Promise<{ found: number; error?: string }> {
  const say = opts.say ?? defaultSay;
  const all = rules();
  const seen = compared(db);
  if (all.length < 2 || all.every((r) => seen.has(mark(r)))) return { found: 0 };
  if (!say('comparing.merge') && !say('comparing.conflicts')) return { found: 0 };
  const now = opts.now ?? new Date();
  const done = new Set(seen);
  const left = () => [agent, opts.model ?? '', ...rules().map(mark).filter((m) => !done.has(m))];
  if (!opts.asked && resting(db, COMPARED, left(), now)) return { found: 0 };
  let n = 0;
  const failed = (kind: RunError, message: string) => {
    failedPass(db, COMPARED, left(), now, kind);
    return { found: n, error: `${kind}: ${message}` };
  };
  const chunks = nearbyChunks(all.map((r) => ({ kind: 'accepted' as const, r, fresh: !seen.has(mark(r)) })));
  for (const items of chunks) {
    const byLabel = new Map(items.flatMap((i) => (i.kind === 'accepted' ? [[i.label, i.r] as const] : [])));
    if (byLabel.size >= 2) {
      const prompt = comparingTemplate(say, [...byLabel].map(([id, r]) => JSON.stringify({ id, playbook: r.domain, type: r.type, scope: r.scope, ...(r.paths ? { paths: r.paths } : {}), text: r.text })));
      const res = await run({ agent, prompt, model: opts.model, jsonSchema: SCHEMA });
      if (!res.ok) return failed(res.error, res.message);
      let raw: { merge?: unknown; conflicts?: unknown };
      try {
        raw = parseJson(res.text, 'merge') as typeof raw;
      } catch {
        return failed('bad-output', 'not JSON');
      }
      if (!Array.isArray(raw?.merge) || !Array.isArray(raw.conflicts)) return failed('bad-output', 'missing merge or conflicts');
      n += save(db, raw.merge, raw.conflicts, byLabel, rules(), seen, say);
    }
    // What was looked at, as it was then: a rule changed during the call is compared next time.
    for (const i of items) if (i.about && i.kind === 'accepted') done.add(mark(i.r));
    write(db, COMPARED, all.map(mark).filter((m) => done.has(m)));
  }
  clearPass(db, COMPARED);
  return { found: n };
}

/** Adds what an answer found, checked, to what still stands. Returns how many findings are new. */
function save(db: Db, merge: unknown[], conflicts: unknown[], byLabel: Map<string, Rule>, now: readonly Rule[], seen: ReadonlySet<string>, say: Say): number {
  const marks = new Map(now.map((r) => [r.id, mark(r)]));
  /** The rules an answer names, each once: null when one is unknown or changed during the call. */
  const named = (x: unknown): Rule[] | null => {
    const labels = (x as { ids?: unknown } | null)?.ids;
    if (!Array.isArray(labels)) return null;
    const rs = [...new Set(labels)].map((l) => byLabel.get(l as string));
    return rs.length >= 2 && rs.every((r) => r && marks.get(r.id) === mark(r)) ? (rs as Rule[]) : null;
  };
  const str = (v: unknown) => (typeof v === 'string' ? v.replace(/[^\S\n]+/g, ' ').trim() : '');
  const refs = (rs: Rule[]) => rs.map((r) => ({ id: r.id, mark: mark(r) }));
  const kept = apart(db);
  const old = overlaps(db, now);
  const stored = found(db);
  const f: Found = { merges: stored.merges.filter((x) => old.merges.some((o) => o.id === x.id)), clashes: stored.clashes.filter((x) => old.clashes.some((o) => o.id === x.id)) };
  // One carried over to a merged rule (settleMerge) was found about the old wording: it stands only if found again.
  const shown = new Set([...byLabel.values()].map(mark));
  const reported = new Set(conflicts.flatMap((x) => ((rs) => (rs?.length === 2 ? [pairKey(rs[0]!.id, rs[1]!.id)] : []))(named(x))));
  f.clashes = f.clashes.filter((c) => !c.rules.every((r) => shown.has(r.mark)) || c.rules.every((r) => seen.has(r.mark)) || reported.has(pairKey(c.rules[0]!.id, c.rules[1]!.id)));
  const clashKeys = new Set(f.clashes.map((c) => pairKey(c.rules[0]!.id, c.rules[1]!.id)));
  let n = 0;
  for (const x of say('comparing.conflicts') ? conflicts : []) {
    const rs = named(x);
    const why = str((x as { why?: unknown } | null)?.why).slice(0, 300);
    if (rs?.length !== 2 || !why || containsSecret(why) || !meet(rs[0]!, rs[1]!)) continue;
    const key = pairKey(rs[0]!.id, rs[1]!.id);
    if (clashKeys.has(key) || kept.has(pairKey(mark(rs[0]!), mark(rs[1]!)))) continue;
    clashKeys.add(key);
    f.clashes.push({ id: randomUUID(), rules: refs(rs), why });
    n++;
  }
  const used = new Set<string>();
  for (const x of say('comparing.merge') ? merge : []) {
    const rs = named(x);
    const text = str((x as { text?: unknown } | null)?.text);
    if (!rs || !text || words(text) > MAX_MERGED_WORDS || containsSecret(text)) continue;
    if (rs.some((r) => used.has(r.id)) || !mergedScope(rs)) continue;
    const ps = pairs(rs).map(([a, b]) => pairKey(a.id, b.id));
    // Merging two rules that contradict would settle it silently; one the developer kept apart stays apart.
    if (ps.some((p) => clashKeys.has(p) || kept.has(p))) continue;
    rs.forEach((r) => used.add(r.id));
    const type = (x as { type?: Rule['type'] }).type;
    const same = f.merges.find((m) => m.rules.length === rs.length && m.rules.every((r) => rs.some((y) => y.id === r.id)));
    if (same) continue;
    // A new group over some of the same rules replaces the earlier one.
    f.merges = f.merges.filter((m) => !m.rules.some((r) => rs.some((y) => y.id === r.id)));
    f.merges.push({ id: randomUUID(), rules: refs(rs), text, type: rs[0]!.type === 'redline' ? 'redline' : type && type !== 'redline' && TYPES.includes(type) ? type : 'rule' });
    n++;
  }
  // A contradiction found now rules out an earlier merge of the same two.
  f.merges = f.merges.filter((m) => !pairs(m.rules).some(([a, b]) => clashKeys.has(pairKey(a.id, b.id))));
  write(db, FOUND, f);
  return n;
}
