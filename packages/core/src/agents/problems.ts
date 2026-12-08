/**
 * The Agents page: what each agent gets (its targets, from the same plan apply uses) and what is wrong, each problem
 * with the fixes the agent page offers (Core.fixAgent carries them out).
 */
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { agentOf, forAgents, managedTargets, type ApplyChange, type ReaderOptions } from '../apply/apply.js';
import { blockBody } from '../apply/blocks.js';
import { isDir, isInside } from '../fsutil.js';
import { claudeHome } from '../paths.js';
import { agentByKey, type AgentDescriptor, type AgentKey } from './descriptors.js';

export type ProblemId = 'opencode-fallback' | 'skills-twice' | 'signed-out' | 'no-cli' | 'changes-waiting' | 'cannot-write';

export interface AgentProblem {
  id: ProblemId;
  /** For `signed-out`, the command to sign in; for `cannot-write`, the reason. */
  detail?: string;
  /** What the page can do about it (POST /api/agents/:key/fix); empty when it can only explain. */
  fixes: string[];
  /** The file it is about, when one. */
  target?: string;
}

export interface AgentTarget {
  /** A file, or for `skills` a skills folder. */
  path: string;
  kind: ApplyChange['kind'] | 'skills';
  /** Rules it carries (bullets), or for `skills` how many playbook skills. */
  rules: number;
  /** For a path-rule file: the patterns it applies to. */
  paths?: string[];
  /** A Claude Code file this agent reads itself. */
  via?: 'claude' | 'gemini';
  /** The next apply changes it. */
  pending: boolean;
}

const read = (f: string): string | null => {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
};

/** Bullets in the part of a file JustLikeMe owns (its block, or the whole file it owns). */
function countRules(text: string | null, kind: ApplyChange['kind']): number {
  if (!text) return 0;
  const body = kind === 'block' ? (blockBody(text) ?? '') : text;
  return body.split('\n').filter((l) => /^(?:-|\d+\.) /.test(l)).length;
}

/** The patterns a path-rule file says it applies to (its "When working on" title). */
function patternsOf(text: string | null): string[] | undefined {
  const line = text?.split('\n').find((l) => l.startsWith('# ') && l.includes('When working on'));
  const ps = line ? [...line.matchAll(/`([^`]+)`/g)].map((m) => m[1]) : [];
  return ps.length ? ps : undefined;
}

/** Change kinds that link or unlink a playbook skill. */
export const SKILL_KINDS: ReadonlySet<ApplyChange['kind']> = new Set<ApplyChange['kind']>(['skill-link', 'skill-copy', 'skill-unlink']);
const isClaudeFile = (p: string) => isInside(claudeHome(), p);

/**
 * What one agent gets: the files the plan changes for it (pending), and the files an earlier apply wrote that it still
 * reads. Skill links are shown as one row per skills folder. Claude Code's files are marked for the agents that only
 * borrow them. The skill source and .gitignore lines are JustLikeMe's own bookkeeping, not shown.
 */
export function targetsFor(key: AgentKey, changes: readonly ApplyChange[], o: ReaderOptions = {}): AgentTarget[] {
  const mine = (c: Pick<ApplyChange, 'target' | 'agent'>) => forAgents([c as ApplyChange], [key], o).length > 0;
  const shown = (c: Pick<ApplyChange, 'agent' | 'kind'>) => c.agent !== 'shared' && c.kind !== 'gitignore';
  const rows = new Map<string, AgentTarget>();
  const lender = agentByKey(key).rulesFrom;
  const via = (p: string) =>
    key !== 'claude' && isClaudeFile(p) ? { via: 'claude' as const } : lender === 'gemini' && agentOf(p) === 'gemini' ? { via: 'gemini' as const } : {};
  const pendingSkills = new Set<string>();
  for (const c of changes) {
    if (!shown(c) || !mine(c)) continue;
    if (SKILL_KINDS.has(c.kind)) {
      pendingSkills.add(dirname(c.target));
      continue;
    }
    const text = c.error ? c.before : c.after;
    rows.set(c.target, { path: c.target, kind: c.kind, rules: countRules(text, c.kind), ...(c.kind === 'rule-file' ? { paths: patternsOf(text) } : {}), ...via(c.target), pending: !c.error });
  }
  const skillDirs = new Set(pendingSkills);
  for (const m of managedTargets()) {
    const c = { target: m.target, kind: m.kind, agent: agentOf(m.target) };
    if (!shown(c) || !mine(c) || rows.has(m.target)) continue;
    if (SKILL_KINDS.has(m.kind)) {
      skillDirs.add(dirname(m.target));
      continue;
    }
    const text = read(m.target);
    rows.set(m.target, { path: m.target, kind: m.kind, rules: countRules(text, m.kind), ...(m.kind === 'rule-file' ? { paths: patternsOf(text) } : {}), ...via(m.target), pending: false });
  }
  for (const dir of skillDirs) {
    const n = isDir(dir) ? readdirSync(dir).filter((x) => x.startsWith('jlm-')).length : 0;
    rows.set(dir, { path: dir, kind: 'skills', rules: n, ...via(dir), pending: pendingSkills.has(dir) });
  }
  return [...rows.values()];
}

/** Our skills in an agent's own skills folder when it also reads Claude Code's: it would see each playbook twice. */
export function ownSkillCopies(d: AgentDescriptor): string[] {
  if (d.key === 'claude' || !d.readsClaude.skills) return [];
  const dir = join(d.home(), 'skills');
  try {
    return readdirSync(dir).filter((n) => n.startsWith('jlm-')).map((n) => join(dir, n));
  } catch {
    return [];
  }
}

export function agentProblems(o: {
  d: AgentDescriptor;
  installed: boolean;
  rulesOn: boolean;
  /** The agent that runs learning (config.agent). */
  isLearner: boolean;
  loggedIn?: boolean;
  signInHint?: string;
  /** OpenCode: no AGENTS.md of its own and no choice saved yet. */
  undecidedFallback?: boolean;
  /** Used here, but its command is not found. */
  noCli?: boolean;
  ownSkills: readonly string[];
  targets: readonly AgentTarget[];
  errors: readonly { target: string; error: string }[];
}): AgentProblem[] {
  if (!o.installed) return [];
  const out: AgentProblem[] = [];
  if (o.isLearner && o.noCli) out.push({ id: 'no-cli', detail: o.signInHint ?? '', fixes: [] });
  else if (o.isLearner && o.loggedIn === false) out.push({ id: 'signed-out', detail: o.signInHint ?? (o.d.key === 'codex' ? 'codex login' : o.d.key === 'gemini' ? 'gemini' : 'claude auth login'), fixes: [] });
  if (o.rulesOn && o.undecidedFallback) out.push({ id: 'opencode-fallback', fixes: ['keep', 'own'] });
  if (o.ownSkills.length) out.push({ id: 'skills-twice', fixes: ['claude-only'], target: dirname(o.ownSkills[0]) });
  if (o.rulesOn && o.targets.some((t) => t.pending)) out.push({ id: 'changes-waiting', fixes: ['apply'] });
  for (const e of o.errors) out.push({ id: 'cannot-write', detail: e.error, fixes: [], target: e.target });
  return out;
}
