import { sep } from 'node:path';
import { appliesTo, type RuleType } from '@justlikeme/core';
import { UsageError } from './args.js';
import { TYPES, bold, cyan, dim, green, plural, red, scopeWords, yellow } from './format.js';
import { findById, shortId } from './ids.js';
import type { HeldRule, Playbook, Repo, Service, Status } from './service.js';
import type { Option, Prompt } from './tty.js';

/** The repo JustLikeMe knows that a folder is in, if any. */
export function repoAt(repos: readonly Repo[], cwd: string): Repo | undefined {
  return repos.filter((r) => cwd === r.root || cwd.startsWith(r.root.endsWith(sep) ? r.root : r.root + sep)).sort((a, b) => b.root.length - a.root.length)[0];
}

/** Playbooks with only the rules that apply in `cwd` (by their scope, as apply decides), when it is given. */
export function rulesFor(books: readonly Playbook[], cwd?: string): Playbook[] {
  return books.map((b) => ({ ...b, rules: cwd === undefined ? b.rules : b.rules.filter((r) => appliesTo(r.scope, cwd)) })).filter((b) => b.rules.length);
}

/** A rule's type, where it applies and whether it is sent, in one line. */
function facts(r: HeldRule, title?: string): string {
  const type = TYPES[r.type] ?? r.type;
  const rest = [title, scopeWords(r.scope), r.paths?.length ? `files: ${r.paths.join(', ')}` : '', r.held ? yellow('held back') : ''].filter(Boolean);
  return `${r.type === 'redline' ? red(type) : dim(type)}${dim(` · ${rest.join(' · ')}`)}`;
}

/** `jlm rules list`: by playbook, each rule with the id `jlm rules hold|send|delete` take. */
export function describeRules(books: readonly Playbook[], status: Status, here?: Repo | null): string {
  const out: string[] = [];
  if (here) out.push(dim(`Rules that apply in ${here.name} (${here.root}):`));
  else if (here === null) out.push(dim('This folder is in no project JustLikeMe has seen a session in: only rules for all projects apply in it.'));
  for (const b of books) out.push(`${bold(b.title)}\n${b.rules.map((r) => `  ${cyan(shortId(r.id))}  ${facts(r)}\n  ${r.text}`).join('\n\n')}`);
  const rules = books.flatMap((b) => b.rules);
  if (!rules.length) out.push('No rules yet. Accept suggestions with jlm review, or add one: jlm add "…"');
  else {
    const held = rules.filter((r) => r.held).length;
    const unapplied = status.counts.unapplied ?? 0;
    out.push([plural(rules.length, 'rule'), held && `${held} held back`, unapplied && `${unapplied} not applied yet: jlm apply`].filter(Boolean).join(' · '));
  }
  return out.join('\n\n');
}

export type RuleVerb = 'hold' | 'send' | 'delete';
export const RULE_VERBS: readonly RuleVerb[] = ['hold', 'send', 'delete'];

/** One change to one rule from the command line; returns the rule it was. Deleting asks first (`confirm`). */
export async function changeRule(svc: Service, verb: RuleVerb, id: string, confirm: (r: HeldRule) => Promise<boolean>): Promise<{ rule: HeldRule; done: boolean }> {
  const rule = findById((await svc.playbooks()).flatMap((b) => b.rules), id, 'rule', 'jlm rules list');
  if (verb === 'delete') {
    if (!(await confirm(rule))) return { rule, done: false };
    await svc.deleteRule(rule.id);
  } else await svc.holdRule(rule.id, verb === 'hold');
  return { rule, done: true };
}

/** What a change did, in words. */
export const changed: Record<RuleVerb, string> = {
  hold: 'Held back: it stays in its playbook, and the next apply takes it out of your agents',
  send: 'Sent: the next apply gives it to your agents',
  delete: 'Deleted: learning will not suggest it again',
};

/** Where a rule can apply: everywhere, or one repo JustLikeMe knows (a trait scope it already has stays offered). */
function scopeOptions(repos: readonly Repo[], current: string): Option<string>[] {
  const opts: Option<string>[] = [{ label: 'All projects', value: 'global' }, ...repos.map((r) => ({ label: `Only ${r.name}`, hint: r.root, value: `project:${r.root}` }))];
  if (!opts.some((o) => o.value === current)) opts.unshift({ label: scopeWords(current), hint: 'as it is', value: current });
  return opts;
}

/** `jlm rules` in a terminal: choose a rule, then what to do with it, until q. */
export async function browseRules(svc: Service, io: Prompt, cwd?: string): Promise<void> {
  let at = 0;
  for (;;) {
    const books = rulesFor(await svc.playbooks(), cwd);
    const rules = books.flatMap((b) => b.rules.map((r) => ({ r, title: b.title })));
    if (!rules.length) {
      io.out(cwd === undefined ? 'No rules yet. Accept suggestions with jlm review, or add one: jlm add' : 'No rules apply in this folder.');
      return;
    }
    const id = await io.select(
      cwd === undefined ? `Your rules (${rules.length})` : `Rules for this folder (${rules.length})`,
      rules.map(({ r, title }) => ({ label: r.text, hint: `${TYPES[r.type] ?? r.type} · ${title} · ${scopeWords(r.scope)}${r.held ? ' · held back' : ''}`, value: r.id })),
      at,
    );
    if (id === null) return;
    at = rules.findIndex((x) => x.r.id === id);
    const { r, title } = rules[at];
    io.out(`\n${facts(r, title)}\n${bold(r.text)}`);
    const action = await io.select('Do what', [
      { label: 'Edit the wording', value: 'edit' },
      r.held ? { label: 'Send to agents', hint: 'it goes out with the next apply', value: 'send' } : { label: 'Hold back', hint: 'it stays here, and is not sent to your agents', value: 'hold' },
      { label: 'Change where it applies', value: 'scope' },
      { label: 'Delete', hint: 'learning will not suggest it again', value: 'delete' },
      { label: 'Back', value: 'back' },
    ] as Option<string>[]);
    if (action === null || action === 'back') continue;
    if (action === 'edit') {
      const text = await io.line('Rule: ', r.text);
      if (!text || text === r.text) continue;
      await svc.editRule(r.id, { text });
      io.out(green('✓ Saved.'));
    } else if (action === 'scope') {
      const opts = scopeOptions(await svc.repos(), r.scope);
      const scope = await io.select('Applies to', opts, Math.max(0, opts.findIndex((o) => o.value === r.scope)));
      if (scope === null || scope === r.scope) continue;
      await svc.editRule(r.id, { scope });
      io.out(green(`✓ Now: ${scopeWords(scope)}.`));
    } else if (action === 'delete') {
      io.out(`Delete it? Learning will not suggest it again. ${cyan('y')} yes   ${cyan('n')} no`);
      if ((await io.key('yn')) !== 'y') continue;
      await svc.deleteRule(r.id);
      io.out(red('✗ Deleted.'));
    } else {
      await svc.holdRule(r.id, action === 'hold');
      io.out(green(`✓ ${changed[action as RuleVerb]}.`));
    }
  }
}

const TYPE_WORDS: Record<string, RuleType> = { rule: 'rule', procedure: 'procedure', setup: 'environment', environment: 'environment', redline: 'redline', 'red-line': 'redline' };

/** The playbook a word names: its id, its title, or the start of either. */
export function findPlaybook(books: readonly { id: string; title: string }[], word: string): { id: string; title: string } {
  const w = word.toLowerCase();
  const exact = books.find((b) => b.id === w || b.title.toLowerCase() === w);
  if (exact) return exact;
  const hits = books.filter((b) => b.id.startsWith(w) || b.title.toLowerCase().startsWith(w));
  if (hits.length === 1) return hits[0];
  throw new UsageError(`${hits.length ? `${word} fits more than one playbook` : `no playbook is called ${word}`}: ${playbookList(books)}`);
}
const playbookList = (books: readonly { id: string; title: string }[]) => books.map((b) => `${b.id} (${b.title})`).join(', ');

export interface AddInput {
  text?: string;
  playbook?: string;
  type?: string;
  here: boolean;
  cwd: string;
}

/**
 * `jlm add`: a rule of your own, accepted at once. What is missing is asked in a terminal (`io`); from a script, the
 * playbook must be given, and the rest defaults (a rule, for every project). Null: given up in the terminal.
 */
export async function addRule(svc: Service, io: Prompt | null, o: AddInput): Promise<{ rule: { id: string; text: string; type: string; scope: string }; playbook: string } | null> {
  const type = o.type === undefined ? undefined : TYPE_WORDS[o.type.toLowerCase()];
  if (o.type !== undefined && !type) throw new UsageError(`--type ${o.type}: use rule, procedure, setup or redline`);
  if (!o.text?.trim() && !io) throw new UsageError('add needs the rule\'s words: jlm add "Run the tests before saying it is done"');
  const text = o.text?.trim() || (await io!.line('Rule: ', ''));
  if (!text) return null;
  const books = (await svc.status()).playbooks;
  let book = o.playbook === undefined ? undefined : findPlaybook(books, o.playbook);
  if (!book) {
    if (!io) throw new UsageError(`add needs --playbook: ${playbookList(books)}`);
    const id = await io.select('Playbook', books.map((b) => ({ label: b.title, value: b.id })));
    if (id === null) return null;
    book = books.find((b) => b.id === id)!;
  }
  let kind = type;
  if (!kind && io) {
    const picked = await io.select<RuleType>('Type', [
      { label: 'Rule', hint: 'how to work', value: 'rule' },
      { label: 'Red line', hint: 'something never to do', value: 'redline' },
      { label: 'Procedure', hint: 'steps to follow', value: 'procedure' },
      { label: 'Setup', hint: 'how the environment is set up', value: 'environment' },
    ]);
    if (picked === null) return null;
    kind = picked;
  }
  const repo = repoAt(await svc.repos(), o.cwd);
  if (o.here && !repo) throw new Error('--here: JustLikeMe has seen no session in this folder\'s project, so a rule cannot be limited to it');
  let scope = o.here && repo ? `project:${repo.root}` : 'global';
  if (!o.here && repo && io) {
    const picked = await io.select('Applies to', [{ label: 'All projects', value: 'global' }, { label: `Only ${repo.name}`, hint: repo.root, value: `project:${repo.root}` }]);
    if (picked === null) return null;
    scope = picked;
  }
  const rule = await svc.addRule({ domain: book.id, type: kind ?? 'rule', text, scope });
  return { rule, playbook: book.title };
}
