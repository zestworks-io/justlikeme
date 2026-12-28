import { SCOPE_RE, type DomainId, type Rule, type RuleType, type Scope } from '../types.js';
import { ID_RE } from './registry.js';
import { normalizePaths, validPaths } from './scope.js';


const SECTIONS: [RuleType, string][] = [
  ['rule', 'Rules'],
  ['procedure', 'Procedures'],
  ['environment', 'Environment'],
  ['redline', 'Red lines'],
];
const SECTION_BY_TITLE = new Map(SECTIONS.map(([t, title]) => [title.toLowerCase(), t]));

export type ParsedRule = Omit<Rule, 'evidenceIds' | 'confidence'>;
export interface ParsedPlaybook {
  domain: DomainId;
  /** The title in its frontmatter (what it was called when last written). */
  title?: string;
  rules: ParsedRule[];
  /** Unknown `##` sections, kept verbatim. */
  passthrough: string;
  /** User text between the title and the first section. */
  preamble?: string;
  /** Non-rule text the user wrote inside a known section (intro lines, code blocks, …), kept verbatim. */
  notes?: Partial<Record<RuleType, string>>;
  /** Texts of rules whose scope or path limits could not be read: kept without them here, refused by an import (transfer.ts). */
  unclear?: string[];
}

/** Longest rule text, in characters. */
export const RULE_MAX = 4000;

/**
 * A rule line without the comment renderPlaybook ends it with, and what that says: `<!-- jlm:<id> scope=… paths=… -->`,
 * or without the id in an exported file (transfer.ts). `paths=` takes everything up to the end, so a hand-edited pattern
 * with a space never leaks into the scope. Read from the end in single steps, never by one regex over the line: a file
 * someone sends can repeat the comment's start thousands of times.
 */
function splitComment(line: string): { text: string; id: string; scope: string; paths?: string } | null {
  const l = line.trimEnd();
  const at = l.lastIndexOf('<!-- jlm');
  if (at < 0 || !l.endsWith(' -->')) return null;
  const m = /^(?::(\S+))? scope=(.+)$/.exec(l.slice(at + '<!-- jlm'.length, -' -->'.length));
  if (!m) return null;
  const p = m[2]!.indexOf(' paths=', 1);
  return { text: l.slice(0, at).trimEnd(), id: m[1] ?? '', scope: p < 0 ? m[2]! : m[2]!.slice(0, p), ...(p < 0 ? {} : { paths: m[2]!.slice(p + ' paths='.length) }) };
}
const ITEM = /^(?:[-*]|\d+\.)\s+(.*)$/;

/** The `key: value` lines at the top of a playbook file, and the line the rest starts at. Only counts when it is closed; otherwise the lines are ordinary text. */
function frontmatterOf(lines: readonly string[]): { fields: Record<string, string>; end: number } {
  const close = lines[0]?.trim() === '---' ? lines.findIndex((l, k) => k > 0 && l.trim() === '---') : -1;
  const fields: Record<string, string> = {};
  for (let k = 1; k < close; k++) {
    const m = lines[k].match(/^([a-z-]+):\s*(.+)$/);
    if (m) fields[m[1]] = m[2].trim();
  }
  return { fields, end: close > 0 ? close + 1 : 0 };
}

const linesOf = (md: string) => md.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').split('\n');
export const frontmatter = (md: string): Record<string, string> => frontmatterOf(linesOf(md)).fields;

export function parsePlaybook(md: string): ParsedPlaybook {
  const lines = linesOf(md);
  const { fields, end } = frontmatterOf(lines);
  let i = end;
  const domain: DomainId = ID_RE.test(fields.domain ?? '') ? fields.domain : 'workstyle';
  const title = fields.title ?? '';
  const rules: ParsedRule[] = [];
  const unclear: string[] = [];
  const passthrough: string[] = [];
  const preamble: string[] = [];
  const notes: Partial<Record<RuleType, string[]>> = {};
  let section: RuleType | 'unknown' | null = null;
  let current: ParsedRule | null = null;
  let currentUnclear = false;
  let blankPending = false;
  let inFence = false;
  /** Inside a code fence that is part of the current rule's text (an indented ``` continuation line). */
  let inRuleFence = false;
  /** Width of the current item's marker plus its space: the indent renderPlaybook gives continuation lines. */
  let indent = 2;
  const flush = () => {
    if (current && current.text.trim()) {
      rules.push({ ...current, text: current.text.trim() });
      if (currentUnclear) unclear.push(current.text.trim());
    }
    current = null;
    currentUnclear = false;
    blankPending = false;
    inRuleFence = false;
  };
  /** A continuation line with the rule indent removed, keeping any deeper indentation (code inside a fence). */
  const unindent = (line: string) => (line.startsWith('\t') ? line.slice(1) : line.replace(new RegExp(`^ {0,${indent}}`), ''));
  const note = (t: RuleType, line: string) => (notes[t] ??= []).push(line);

  for (; i < lines.length; i++) {
    const line = lines[i];
    const h2 = !inFence && /^##\s+\S/.test(line) ? line.slice(2).trim() : null;
    if (h2) {
      flush();
      const t = SECTION_BY_TITLE.get(h2.toLowerCase());
      section = t ?? 'unknown';
      if (section === 'unknown') passthrough.push(line);
      continue;
    }
    if (section === 'unknown') {
      passthrough.push(line);
      continue;
    }
    if (!section) {
      if (/^#\s/.test(line) && line.slice(2).trim() === title) continue; // generated title
      if (line.trim() === '---' || /^(domain|title|updatedAt):/.test(line)) continue; // stray frontmatter
      preamble.push(line);
      continue;
    }
    if (current && (inRuleFence || /^(\s{2,}|\t)```/.test(line))) {
      // A fence inside a rule: everything up to the closing fence is rule text, verbatim (blank lines included).
      if (/^\s*```/.test(line)) inRuleFence = !inRuleFence;
      const cur: ParsedRule = current;
      cur.text += (blankPending ? '\n\n' : '\n') + (line.trim() ? unindent(line) : '');
      blankPending = false;
      continue;
    }
    if (/^\s*```/.test(line)) {
      flush();
      inFence = !inFence;
      note(section, line);
      continue;
    }
    if (inFence) {
      note(section, line);
      continue;
    }
    const item = line.match(ITEM);
    if (item) {
      flush();
      indent = line.length - item[1].length;
      let text = item[1];
      let id = '';
      let scope: Scope = 'global';
      let paths: string[] | undefined;
      const c = splitComment(text);
      if (c) {
        id = c.id;
        if (SCOPE_RE.test(c.scope.trim())) scope = c.scope.trim() as Scope;
        else currentUnclear = true;
        // A pattern that is not valid (hand-edited) is read as no limit: the rule is kept.
        const ps = c.paths?.split(',');
        if (validPaths(ps)) paths = normalizePaths(ps);
        else if (ps) currentUnclear = true;
        text = c.text;
      }
      current = { id, domain, type: section, scope, text, updatedAt: '', ...(paths ? { paths } : {}) };
      continue;
    }
    if (current && /^(\s{2,}|\t)\S/.test(line)) {
      current.text += (blankPending ? '\n\n' : '\n') + line.trim();
      blankPending = false;
      continue;
    }
    if (!line.trim()) {
      if (current) blankPending = true;
      else if (notes[section]?.length) note(section, '');
      continue;
    }
    flush();
    note(section, line);
  }
  flush();
  const trimmedNotes: Partial<Record<RuleType, string>> = {};
  for (const [t, ls] of Object.entries(notes)) if (ls?.join('\n').trim()) trimmedNotes[t as RuleType] = ls.join('\n').trim();
  return { domain, title: title || undefined, rules, passthrough: passthrough.join('\n').trim(), preamble: preamble.join('\n').trim(), notes: trimmedNotes, ...(unclear.length ? { unclear } : {}) };
}

/** `exported`: more frontmatter lines, for a file to give away (transfer.ts); its rules carry no ids. */
export function renderPlaybook(
  domain: DomainId,
  title: string,
  rules: Rule[] | ParsedRule[],
  passthrough = '',
  extra: { preamble?: string; notes?: Partial<Record<RuleType, string>>; exported?: string[] } = {},
): string {
  const out: string[] = ['---', `domain: ${domain}`, `title: ${title}`, ...(extra.exported ?? []), '---', '', `# ${title}`, ''];
  if (extra.preamble?.trim()) out.push(extra.preamble.trim(), '');
  for (const [type, heading] of SECTIONS) {
    out.push(`## ${heading}`, '');
    if (extra.notes?.[type]?.trim()) out.push(extra.notes[type]!.trim(), '');
    const items = rules.filter((r) => r.type === type);
    items.forEach((r, idx) => {
      if (!r.id && !extra.exported) throw new Error(`cannot render a rule without an id: "${r.text.slice(0, 40)}"`);
      const [first, ...rest] = r.text.split('\n');
      const marker = type === 'procedure' ? `${idx + 1}.` : '-';
      const indent = ' '.repeat(marker.length + 1);
      const paths = normalizePaths(r.paths);
      out.push(`${marker} ${first} <!-- jlm${extra.exported ? '' : `:${r.id}`} scope=${r.scope}${paths ? ` paths=${paths.join(',')}` : ''} -->`);
      for (const l of rest) out.push(l ? indent + l : '');
    });
    if (items.length) out.push('');
  }
  if (passthrough.trim()) out.push(passthrough.trim(), '');
  return out.join('\n');
}
