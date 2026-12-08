/**
 * Rules limited to file paths (Rule.paths), written in each agent's own format: Claude Code's `.claude/rules` file with
 * `paths:`, a Cursor `.mdc` with `globs:`, a Copilot `.instructions.md` with `applyTo:`. Agents with no path matching
 * get them under a "When working on …:" heading in their rules block (apply.ts renderRules).
 */
import type { PathFormat } from '../agents/index.js';
import { normalizePaths } from '../playbooks/scope.js';
import type { DomainId, Rule } from '../types.js';

export const OURS = 'managed by JustLikeMe';

export interface PathGroup {
  domain: DomainId;
  paths: string[];
  rules: Rule[];
  /** File name stem: `jlm-<domain>`, then `jlm-<domain>-2`, … for further pattern sets in the same playbook. */
  file: string;
}

/** One group per playbook per identical (normalized) pattern set; playbooks in first-seen order, pattern sets sorted. */
export function groupPathRules(rules: readonly Rule[]): PathGroup[] {
  const byDomain = new Map<DomainId, Map<string, Rule[]>>();
  for (const r of rules) {
    const paths = normalizePaths(r.paths);
    if (!paths) continue;
    const sets = byDomain.get(r.domain) ?? new Map<string, Rule[]>();
    const key = paths.join(',');
    sets.set(key, [...(sets.get(key) ?? []), r]);
    byDomain.set(r.domain, sets);
  }
  const out: PathGroup[] = [];
  for (const [domain, sets] of byDomain) {
    [...sets.keys()].sort().forEach((key, i) => {
      out.push({ domain, paths: key.split(','), rules: sets.get(key)!, file: i ? `jlm-${domain}-${i + 1}` : `jlm-${domain}` });
    });
  }
  return out;
}

/** The heading path-limited rules go under, in a block or a skill. */
export function pathHeading(paths: readonly string[]): string {
  return `When working on ${paths.map((p) => `\`${p}\``).join(', ')}:`;
}

const yamlString = (s: string) => JSON.stringify(s);

/** A whole file JustLikeMe owns for one group: frontmatter in the agent's format, our marker, then the rules. */
export function renderPathFile(format: Exclude<PathFormat, 'heading'>, group: PathGroup, title: string, body: string): string {
  const front: string[] =
    format === 'claude-rules'
      ? ['paths:', ...group.paths.map((p) => `  - ${yamlString(p)}`)]
      : format === 'cursor-globs'
        ? [`description: ${yamlString(`${title} — how this user works (${OURS})`)}`, `globs: ${group.paths.join(', ')}`, 'alwaysApply: false']
        : [`applyTo: '${group.paths.join(', ').replaceAll("'", "''")}'`];
  return ['---', ...front, '---', '', `<!-- ${OURS}: edit in the app; changes here are overwritten -->`, '', `# ${title} — ${pathHeading(group.paths)}`, '', body, ''].join('\n');
}
