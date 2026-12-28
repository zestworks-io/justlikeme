/**
 * The rules the Apply page shows, worked out from a plan (apply.ts): which go out, which come out and why. Nothing is
 * read or written here but whether a project's folder still exists.
 */
import type { Config } from '../config.js';
import { isDir } from '../fsutil.js';
import type { Rule } from '../types.js';
import { linePlaces, lineText, ruleLine, ruleLines, withoutScope, type AgentChoice, type ApplyChange } from './apply.js';

/** A rule line an earlier apply put in or took out (Core.appliedRules); `rule` when it still has that wording. */
export interface AppliedLine { text: string; rule?: Rule; agents: AgentChoice[] }

/**
 * Why an apply takes a line out of agents' files: the rule is `held` back; the line is `old` (reworded or deleted);
 * rules are turned `off` for the agent; the rule is `unsure` (below minConfidence); its project's folder is `missing` or
 * is `left-out`; its `scope` no longer covers the project (or, without projects, everywhere); it is `global` now; or it
 * `moved` to another file of the same agent.
 */
export interface RemovalWhy {
  kind: 'held' | 'old' | 'off' | 'unsure' | 'missing' | 'left-out' | 'scope' | 'global' | 'moved';
  /** The project roots it is about (missing, left-out, scope). */
  projects?: string[];
  /** The agents turned off (off). */
  agents?: AgentChoice[];
}

/** The Apply page's rules (Core.applyRules). */
export interface ApplyRules {
  /** `blocked`: the next apply cannot write it anywhere, as the file it goes into for these agents cannot be written. */
  going: { rule: Rule; change: 'new' | 'changed' | 'more'; agents: AgentChoice[]; blocked?: true }[];
  /** `rule` when the line is a current rule's (marked when held back): one coming out for an agent turned off, a held one. */
  removing: { text: string; rule?: Rule & { held?: true }; agents: AgentChoice[]; why: RemovalWhy[] }[];
  held: (Rule & { held: true })[];
}

/** What Core knows about the rules, next to the plan. */
export interface PendingInput {
  rules: readonly Rule[];
  /** The ids of the rules held back (health.held). */
  held: ReadonlySet<string>;
  /** The rules no agent has as they are now (health.notApplied). */
  notApplied: readonly { rule: Rule; change: 'new' | 'changed' }[];
  /** Whether a project root is left out (Sessions). */
  leftOut: (root: string) => boolean;
  config: Pick<Config, 'agents' | 'minConfidence'>;
}

/** Each rule with a place it goes to, each line that comes out with why, and the rules held back (Core.applyRules says more). */
export function pendingRules(plan: readonly ApplyChange[], o: PendingInput): ApplyRules {
  const changes = plan.filter((c) => !c.error && c.agent !== 'shared');
  const { rules, held, leftOut, config } = o;
  const byLine = new Map(rules.map((r) => [ruleLine(r), r]));
  const why = new Map(o.notApplied.map((x) => [x.rule.id, x.change]));
  const going = new Map<string, { rule: Rule; change: 'new' | 'changed' | 'more'; agents: Set<AgentChoice> }>();
  const removing = new Map<string, { text: string; rule?: Rule & { held?: true }; agents: Set<AgentChoice>; why: RemovalWhy[] }>();
  /** A line whose rule only changed scope: its "(… projects only)" note differs, the rule is the same. */
  const byBare = new Map(rules.map((r) => [withoutScope(ruleLine(r)), r]));
  /** Where each agent gets a line it did not have there: a line taken out of one file for another has moved. */
  const arrives = new Set<string>();
  for (const c of changes) for (const l of ruleLines(c).added) for (const p of linePlaces(c, l).added) arrives.add(JSON.stringify([c.agent, p, withoutScope(l)]));
  const whyOut = (c: ApplyChange, l: string, rule: Rule | undefined): RemovalWhy[] => {
    const agent = c.agent as AgentChoice;
    if (rule && held.has(rule.id)) return [{ kind: 'held' }];
    // Off, and the file (or our block in it) goes whole: Claude Code's can stay for an agent that reads it.
    if (!config.agents[agent].rules && (c.body === null || !c.after)) return [{ kind: 'off', agents: [agent] }];
    if (!rule) return [{ kind: 'old' }];
    if (rule.confidence < config.minConfidence) return [{ kind: 'unsure' }];
    return linePlaces(c, l).removed.flatMap((p): RemovalWhy[] => {
      if (arrives.has(JSON.stringify([agent, p, withoutScope(l)]))) return [{ kind: 'moved' }];
      if (p && !isDir(p)) return [{ kind: 'missing', projects: [p] }];
      if (p && leftOut(p)) return [{ kind: 'left-out', projects: [p] }];
      if (rule.scope === 'global') return p ? [{ kind: 'global' }] : [];
      return [p ? { kind: 'scope', projects: [p] } : { kind: 'scope' }];
    });
  };
  /** One reason per kind, naming every project or agent it is about. */
  const addWhy = (to: RemovalWhy[], w: RemovalWhy) => {
    const same = to.find((x) => x.kind === w.kind && !x.projects === !w.projects);
    if (!same) return void to.push({ ...w });
    if (w.projects) same.projects = [...new Set([...same.projects!, ...w.projects])];
    if (w.agents) same.agents = [...new Set([...same.agents!, ...w.agents])];
  };
  for (const c of changes) {
    const agent = c.agent as AgentChoice;
    const { added, removed } = ruleLines(c);
    for (const l of added) {
      const rule = byLine.get(l);
      if (!rule) continue;
      if (!going.has(rule.id)) going.set(rule.id, { rule, change: why.get(rule.id) ?? 'more', agents: new Set() });
      going.get(rule.id)!.agents.add(agent);
    }
    for (const l of removed) {
      const rule = byLine.get(l) ?? byBare.get(withoutScope(l));
      if (!removing.has(l)) removing.set(l, { text: rule?.text ?? lineText(l), ...(rule ? { rule: held.has(rule.id) ? { ...rule, held: true as const } : rule } : {}), agents: new Set(), why: [] });
      const out = removing.get(l)!;
      out.agents.add(agent);
      for (const w of whyOut(c, l, rule)) addWhy(out.why, w);
    }
  }
  const order = new Map(rules.map((r, i) => [r.id, i]));
  return {
    going: [...going.values()].sort((a, b) => order.get(a.rule.id)! - order.get(b.rule.id)!).map((g) => ({ ...g, agents: [...g.agents] })),
    removing: [...removing.values()].map((x) => ({ ...x, agents: [...x.agents] })),
    held: rules.filter((r) => held.has(r.id)).map((r) => ({ ...r, held: true as const })),
  };
}
