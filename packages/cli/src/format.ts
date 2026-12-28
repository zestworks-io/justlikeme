import { basename } from 'node:path';
import type { ApplyChange, UninstallResult } from '@justlikeme/core';

/** Colors only in a terminal, and never with NO_COLOR set. */
const colored = !!process.stdout.isTTY && !process.env.NO_COLOR && process.env.TERM !== 'dumb';
const paint = (code: number) => (s: string) => (colored ? `\x1b[${code}m${s}\x1b[0m` : s);
export const bold = paint(1);
export const dim = paint(2);
export const red = paint(31);
export const green = paint(32);
export const yellow = paint(33);
export const cyan = paint(36);

/** "1 file", "2 files". */
export const plural = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

/** Label and value lines, values aligned. */
export const table = (rows: readonly [string, string][]): string => rows.map(([k, v]) => `${dim(k.padEnd(Math.max(...rows.map(([x]) => x.length))))}  ${v}`).join('\n');

const KINDS: Record<string, string> = {
  block: 'rules section', file: 'skill', 'project-file': 'Cursor rule file', 'rule-file': 'rule file', gitignore: 'ignore lines',
  'skill-link': 'skill link', 'skill-copy': 'skill copy', 'skill-unlink': 'skill removed',
};
/** What kind of file an apply writes, in words. */
const kindWords = (kind: string): string => KINDS[kind] ?? kind;

const REASONS: Record<string, string> = {
  'not-managed': 'something with this name exists that JustLikeMe did not make (a skill can be replaced on the Apply page: jlm ui)',
  symlink: 'it is a symlink or points outside the project, so it is never written',
  'unknown-project': 'JustLikeMe has seen no session in this project, or its folder is gone',
  'unreadable-manifest': 'the record of an earlier apply cannot be read',
  'changed-since-plan': 'it changed while applying: run jlm apply again',
  'not-utf8': 'it is not saved as UTF-8, so writing to it would damage your text: save it as UTF-8, then {again}',
  'cannot-read': "JustLikeMe cannot read it: check the file's permissions, then {again}",
  'unclosed-marker': 'its JustLikeMe section is damaged: fix or remove the justlikeme markers',
  'duplicate-markers': 'its JustLikeMe section is damaged: fix or remove the justlikeme markers',
};
/** Why a file was left as it is, in words; `again`: what to do once that is fixed. A reason that is a sentence already stays. */
export const reasonWords = (reason: string, again = 'apply again'): string => (REASONS[reason] ?? reason).replace('{again}', again);

/** Unchanged lines shown around each change. */
const CONTEXT = 3;
/** Past this many line pairs, a changed stretch is shown as taken out and put in whole rather than compared. */
const MAX_PAIRS = 4_000_000;

/** A text's lines; the newline at its end is not one more. */
const linesOf = (text: string | null): string[] => (text ? text.replace(/\n$/, '').split('\n') : []);

/** Changed lines (- and +) with a few unchanged ones around each, and how many of each. */
export function lineDiff(before: string | null, after: string | null): { text: string; add: number; del: number } {
  const a = linesOf(before);
  const b = linesOf(after);
  let start = 0;
  while (start < a.length && start < b.length && a[start] === b[start]) start++;
  let end = 0;
  while (end < a.length - start && end < b.length - start && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const x = a.slice(start, a.length - end);
  const y = b.slice(start, b.length - end);
  const rows: { op: ' ' | '-' | '+'; line: string }[] = a.slice(0, start).map((line) => ({ op: ' ', line }));
  let i = 0;
  let j = 0;
  if (x.length * y.length <= MAX_PAIRS) {
    const lcs = Array.from({ length: x.length + 1 }, () => new Uint32Array(y.length + 1));
    for (let p = x.length - 1; p >= 0; p--) for (let q = y.length - 1; q >= 0; q--) lcs[p][q] = x[p] === y[q] ? lcs[p + 1][q + 1] + 1 : Math.max(lcs[p + 1][q], lcs[p][q + 1]);
    while (i < x.length && j < y.length) {
      if (x[i] === y[j]) {
        rows.push({ op: ' ', line: x[i++] });
        j++;
      } else if (lcs[i + 1][j] >= lcs[i][j + 1]) rows.push({ op: '-', line: x[i++] });
      else rows.push({ op: '+', line: y[j++] });
    }
  }
  while (i < x.length) rows.push({ op: '-', line: x[i++] });
  while (j < y.length) rows.push({ op: '+', line: y[j++] });
  for (const line of a.slice(a.length - end)) rows.push({ op: ' ', line });

  const keep = new Set<number>();
  rows.forEach((r, n) => {
    if (r.op !== ' ') for (let k = n - CONTEXT; k <= n + CONTEXT; k++) keep.add(k);
  });
  const out: string[] = [];
  let skipped = 0;
  const gap = () => {
    if (skipped) out.push(dim(`  … ${plural(skipped, 'unchanged line')}`));
    skipped = 0;
  };
  rows.forEach((r, n) => {
    if (!keep.has(n)) return void skipped++;
    gap();
    const s = `${r.op} ${r.line}`.trimEnd();
    out.push(r.op === '+' ? green(s) : r.op === '-' ? red(s) : s);
  });
  gap();
  return { text: out.join('\n'), add: rows.filter((r) => r.op === '+').length, del: rows.filter((r) => r.op === '-').length };
}

/** One file of `jlm apply --dry-run`. */
export function describeChange(c: ApplyChange): string {
  if (c.error) return `${bold(c.target)}\n  ${yellow('skipped:')} ${reasonWords(c.error)}`;
  const head = `${bold(c.target)} ${dim(`(${kindWords(c.kind)})`)}`;
  if (c.kind === 'skill-unlink') return head;
  if (c.kind === 'skill-link' || c.kind === 'skill-copy') return `${head}\n  ${cyan('→')} ${c.after}${c.before ? dim(` (replaces ${c.before.startsWith('link:') ? c.before.slice(5) : 'a copy'})`) : ''}`;
  const d = lineDiff(c.before, c.after);
  return `${[head, d.add ? green(`+${d.add}`) : '', d.del ? red(`-${d.del}`) : ''].filter(Boolean).join(' ')}\n${d.text}`;
}

/** What a learning run did, from its record's output ("scan: …", "distill: …"), for people. */
export function learnSummary(output: string): string {
  const singular = (s: string) => s.replace(/\b1 (new sessions|review comments|new playbooks|suggestions|messages|conflicts|promotions)\b/g, (m) => m.slice(0, -1));
  const out: string[] = [];
  for (const line of output.trim().split('\n')) {
    if (line.startsWith('scan: ')) {
      const [read, skipped] = line.slice(6).split('; distill skipped ');
      out.push(`Read ${singular(read)}`);
      if (skipped) out.push('Nothing was learned yet: finish setup in the app first (jlm ui)');
    } else if (line.startsWith('distill: ')) {
      const parts = line.slice(9).split(', ').filter((p) => !p.startsWith('0 '));
      const n = Number(/^(\d+) candidates/.exec(parts[0] ?? '')?.[1] ?? 0);
      const rest = n ? parts.slice(1) : parts;
      out.push(`${n ? plural(n, 'new suggestion') : 'No new suggestions'}${rest.length ? ` (${singular(rest.join(', '))})` : ''}`);
      if (n) out.push('The ones you have said often enough are waiting for you: jlm review');
    } else out.push(singular(line));
  }
  return out.join('\n');
}

export function describeUninstall(r: UninstallResult, keepData: boolean): string {
  const out: string[] = [];
  out.push(r.removed.length ? `Removed:\n${r.removed.map((x) => `  ${x.target} ${dim(`(${x.what})`)}`).join('\n')}` : 'Nothing written for your agents was left to remove.');
  if (r.autostart.removed) out.push(`Turned off opening at login: removed ${r.autostart.removed}`);
  if (r.autostart.instructions) out.push(`Opening at login: ${r.autostart.instructions}`);
  if (r.data.deleted) out.push(`Deleted ${r.data.path}`);
  // Not when there was no data folder: then nothing is left in it.
  else if (!keepData && r.left.some((x) => x.target.startsWith(r.data.path))) out.push(`Not deleted: ${r.data.path} (why is below)`);
  const left = [...r.left, { target: 'The JustLikeMe app, if installed', reason: 'move it to the Trash yourself' }];
  out.push(`Left behind:\n${left.map((x) => `  ${x.target}: ${reasonWords(x.reason, 'uninstall again')}`).join('\n')}`);
  return out.join('\n\n');
}

/** A rule's type, in words (core's `environment` is the app's Setup). */
export const TYPES: Record<string, string> = { rule: 'Rule', procedure: 'Procedure', environment: 'Setup', redline: 'Red line' };

/** Where a rule applies, in words: projects by their folder's name (playbooks/scope.ts formats). */
export function scopeWords(scope: string): string {
  if (scope.startsWith('has:')) return `${scope.slice(4).split(',').join(' or ')} projects`;
  if (scope.startsWith('project:')) {
    const names = scope.slice(8).split('|').filter(Boolean).map((p) => basename(p.replace(/[\\/]+$/, '')) || p);
    return names.length === 1 ? `Only ${names[0]}` : `${names[0]} + ${names.length - 1} more`;
  }
  return 'All projects';
}
