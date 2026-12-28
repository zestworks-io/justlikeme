import { t, type LangSetting } from './i18n';

/**
 * A table of English labels that reads back in the current language (lookups, Object.entries and spreads all go
 * through t()). The raw English is kept in LABEL_TABLES so the i18n test can check each one is translated.
 */
export const LABEL_TABLES: Record<string, string>[] = [];
function labels<T extends Record<string, string>>(o: T): T {
  LABEL_TABLES.push(o);
  return new Proxy(o, { get: (target, k) => (typeof k === 'string' && typeof target[k] === 'string' ? t(target[k]) : Reflect.get(target, k)) });
}

/** A playbook id: a built-in one (BUILTIN_TITLES) or one the user made. */
export type DomainId = string;
export type RuleType = 'rule' | 'procedure' | 'environment' | 'redline';

export interface Candidate {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: string;
  /** Only when working on files matching these patterns (core Rule.paths). */
  paths?: string[];
  text: string;
  /** Sent only where a caller needs them (rule health); the Inbox list sends evidenceCount and the card asks for the ids. */
  evidenceIds?: string[];
  /** How many quotes back it (the Inbox list). */
  evidenceCount?: number;
  confidence: number;
  status: 'pending' | 'accepted' | 'rejected' | 'dismissed';
  /** When it was set aside with "Not now" (the Inbox's Skipped group). */
  dismissedAt?: string;
  conflictsWith?: string;
  /** Pending candidate this one says roughly the same as (a same-habit group, anchored on that one). */
  relatedTo?: string;
  /** A combined rule written from a same-habit group: the suggestions it stands for (they point at it with relatedTo). */
  combines?: string[];
  promotionOf?: string;
  /** An accepted rule this looks like a restatement of (the service's dedupe or word overlap). */
  similar?: { id: string; domain: DomainId; type: RuleType; text: string };
  /** An accepted rule this contradicts: it can only be accepted by replacing that rule or keeping both. */
  conflictsRule?: { id: string; domain: DomainId; type: RuleType; text: string };
  /** The file it was imported from: someone's rule, with no quotes of yours. */
  imported?: string;
  /** The one quote shown on its card (the service picks the most pointed); every quote is in the drawer. */
  quote?: string;
  createdAt: string;
}
export interface Rule {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: string;
  /** Only when working on files matching these patterns; absent: every file. */
  paths?: string[];
  text: string;
  evidenceIds: string[];
  confidence: number;
  updatedAt: string;
  /** Held back (Playbooks, the Apply page): kept in its playbook, not written for the agents. */
  held?: true;
  /** The file it was imported from. */
  imported?: string;
}
/** GET /api/playbooks/:id/export (core playbooks/transfer.ts). */
export interface ExportedPlaybook {
  fileName: string;
  markdown: string;
  count: number;
  left: { text: string; project: string }[];
  check: { text: string; why: 'redacted' | 'folder' }[];
}
export type SkipWhy = 'have' | 'suggested' | 'rejected' | 'file' | 'project' | 'unreadable';
/** POST /api/playbooks/import, for each file; `into` null: a new playbook would be made. */
export interface ImportResult {
  title: string;
  covers: string;
  when: string;
  into: { id: DomainId; title: string } | null;
  add: { type: RuleType; scope: string; paths?: string[]; text: string }[];
  skipped: { text: string; why: SkipWhy; project?: string }[];
  ids: string[];
}
/** The same call with `dryRun`: a file that can't be imported says why. */
export type CheckedFile = ImportResult | { error: string };
/** Rule health (core health.ts): an applied rule the user keeps saying again, and a scoped rule gone stale. */
export interface NotFollowed {
  ruleId: string;
  /** Sessions since it reached the agents (or since "Keep watching") in which the user said it again. */
  sessions: number;
  /** When it reached the agents in its current form. */
  appliedAt: string;
  /** Where counting starts: the apply, or a later "Keep watching". */
  since: string;
  lastSaidAt: string;
  /** The quotes that said it again, newest first. */
  evidenceIds: string[];
  /** Firmer wording the model suggested for the rule's current text. */
  stronger?: string;
}
export interface StaleRule {
  ruleId: string;
  /** `gone`: its project folders are gone; `quiet`: no work where it applies in 90 days; `unsaid`: a global rule not said in 120 days. */
  reason: 'gone' | 'quiet' | 'unsaid';
  lastWorkedAt?: string;
  lastSaidAt?: string;
}
export interface RuleHealth {
  notFollowed: NotFollowed[];
  stale: StaleRule[];
}
export interface Evidence {
  id: string;
  kind: 'prompt' | 'review-comment' | 'edit';
  text: string;
  project: string;
  ts: string;
  ref: string;
  context?: string | null;
}
interface AgentStatus {
  installed: boolean;
  /** Used here, but its command is not found: it cannot run learning. */
  noCli?: true;
  version?: string;
  loggedIn?: boolean;
  hint?: string;
  warnings?: { code: 'anthropic-api-key' | 'settings-auth'; message: string; hint: string }[];
}
export interface Agents {
  claude: AgentStatus;
  codex: AgentStatus;
  /** Absent from an older daemon. */
  gemini?: AgentStatus;
  /** Absent until the service has looked (it checks the GitHub CLI in the background). */
  gh?: AgentStatus;
}
/** Mirrors core runner/meter.ts. */
export interface ModelUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  costUsd?: number;
}
export interface RunUsage extends ModelUsage {
  byModel: Record<string, ModelUsage>;
}

/** What a learning run learned, as it read when the run ended (core distill/learned.ts). */
export interface LearnedRule {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: string;
  text: string;
}
export interface Learned {
  new: LearnedRule[];
  /** Rules and suggestions there already that gained quotes. */
  more: LearnedRule[];
  /** A suggestion and what it contradicts. */
  clashes?: { id: string; text: string; againstId: string; against: string }[];
  playbooks?: { id: string; title: string }[];
}
/** What became since of something a run learned (core learnedNow). */
export interface LearnedNow {
  state: 'inbox' | 'waiting' | 'accepted' | 'rejected' | 'skipped' | 'cleared' | 'combined' | 'deleted' | 'gone';
  /** The playbook an accepted rule is in. */
  domain?: DomainId;
}
export interface RunRecord {
  id: string;
  task: string;
  startedAt: string;
  endedAt?: string;
  status: 'running' | 'done' | 'failed' | 'paused';
  agent?: string;
  output?: string;
  usage?: { inputTokens?: number; outputTokens?: number; costUsd?: number };
  /** Learning runs: what the model calls used, in total and per model. */
  modelUsage?: RunUsage;
  learned?: Learned;
  /** Only from /api/runs/:id: what became of what it learned, by id. */
  now?: Record<string, LearnedNow>;
  /** The model was called (only such runs count toward the daily limit). */
  agentCalled?: boolean;
  error?: string;
  /** Started by the user from the app rather than by the schedule. */
  manual?: boolean;
  /** The playbooks the run used, by area, with the version it read. */
  playbookVersions?: Record<string, string>;
}
/** The agents that can run learning (core runner/run.ts LEARNERS), in the order one is picked. */
export const LEARNERS = ['claude', 'codex', 'gemini'] as const;
export type Learner = (typeof LEARNERS)[number];

export interface Config {
  agent: Learner;
  model?: string;
  /** The model that reads history (most calls); empty: `model`, else a cheaper default (core runner/run.ts READ_MODEL). */
  extractModel?: string;
  /** Most learning may use in a month, as the agent estimates it in US dollars; empty: no limit. */
  monthlyBudgetUsd?: number;
  /** Quotes a suggestion needs before the Inbox asks about it (red lines and promotions excepted); default 4. */
  minQuotes?: number;
  /** Undecided suggestions with nothing new said about them leave the Inbox after this many days; 0: never. */
  inboxExpiryDays?: number;
  /** Days Activity is kept (0: kept); this month's always stays. */
  activityRetentionDays?: number;
  scan: { since: string };
  github: { enabled: boolean; limit: number };
  /** Leave out what an agent wrote under the user's name; a line starting with a marker makes a message an agent's. */
  agentWritten: { skip: boolean; markers: string[] };
  /** Hours between learning runs: 1, 2, 4, 6, 12 or 24. */
  learnEveryHours: number;
  catchUp: boolean;
  writeTrackedFiles: boolean;
  ui?: { theme?: 'system' | 'light' | 'dark'; language?: LangSetting };
  minConfidence: number;
  /** `auto` ("decide for me"): JustLikeMe decides the Inbox after each learning run and applies (core autoResolve). */
  review?: 'manual' | 'auto';
  /** Per agent: learn from its sessions, give it the rules (core config.ts). */
  agents?: Record<ApplyAgent, { learn: boolean; rules: boolean; claudeFallback?: 'keep' | 'own' }>;
}
/** GET /api/prompts (core distill/prompts.ts): a prompt's editable sections, and its whole text with each in its place. */
export type PromptId = 'reading' | 'combining' | 'comparing' | 'playbooks' | 'wording';
export interface PromptView {
  id: PromptId;
  sections: { id: string; text: string; default: string; edited: boolean; empty?: 'nothing' | 'off' | 'extra'; changedFrom?: string }[];
  parts: ({ text: string } | { section: string })[];
}
/** POST /api/prompts/try (Core.tryReading). */
export type TryResult =
  | { ok: true; messages: number; dropped: number; usage: RunUsage; rules: { text: string; type: Rule['type']; scope: string; domain: string; quotes: string[]; quoteCount: number }[] }
  | { ok: false; reason: 'running' | 'budget' | 'empty' | 'cancelled' }
  | { ok: false; reason: 'failed'; error: string };

export interface Learning {
  done: number;
  total: number;
  running: boolean;
}

/** How many quotes back a suggestion: the count the Inbox list sends, or its ids when it carries them. */
export const quoteCount = (c: Pick<Candidate, 'evidenceCount' | 'evidenceIds'>): number => c.evidenceCount ?? c.evidenceIds?.length ?? 0;

/** Red lines first, then the rules the history supports most. */
export const byPriority = (a: Candidate, b: Candidate) =>
  Number(b.type === 'redline') - Number(a.type === 'redline') || b.confidence - a.confidence || quoteCount(b) - quoteCount(a);

/** Within one playbook's group in the Inbox: red lines first, then what you said most often, then the newest. */
export const byEvidence = (a: Candidate, b: Candidate) =>
  Number(b.type === 'redline') - Number(a.type === 'redline') || quoteCount(b) - quoteCount(a) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');

/** How many rules the Inbox shows at a time, and how many of those may be red lines. */
const REVIEW_BATCH = 10;
const REDLINES_PER_BATCH = 3;

/**
 * Review order, one batch at a time: each batch of `size` holds the surest candidates left, with at most
 * `maxRedlines` red lines so they cannot crowd out everything else (more only when nothing else is left).
 * Within a batch red lines come first. Slicing the result to n shows the first n in that order.
 */
export function reviewOrder(pending: readonly Candidate[], size = REVIEW_BATCH, maxRedlines = REDLINES_PER_BATCH): Candidate[] {
  // Surest first; many rules reach 100%, so ties go to what you said most often, then to the newest.
  const sure = (a: Candidate, b: Candidate) => b.confidence - a.confidence || quoteCount(b) - quoteCount(a) || (b.createdAt ?? '').localeCompare(a.createdAt ?? '');
  const red = pending.filter((c) => c.type === 'redline').sort(sure);
  const rest = pending.filter((c) => c.type !== 'redline').sort(sure);
  const out: Candidate[] = [];
  while (red.length || rest.length) {
    const r = red.splice(0, maxRedlines);
    const o = rest.splice(0, size - r.length);
    // Too few others to fill the batch: more red lines rather than a short batch.
    r.push(...red.splice(0, size - r.length - o.length));
    out.push(...[...r, ...o].sort(byPriority));
  }
  return out;
}

export interface Status {
  agents: Agents;
  jobs: { name: string; cron: string; paused: boolean; pauseReason?: string; running: boolean; lastRunAt?: string; next?: string }[];
  /** Repos left out in Sessions: their root folders. */
  leftOut?: string[];
  /**
   * `pending` is what is ready for review; `covered` is what an accepted rule already covers (not counted in pending);
   * `waiting` is held back until more evidence arrives; `notFollowed` counts the rules your agents are not following (RuleHealth);
   * `playbooks` counts suggested playbooks waiting for a decision; `unapplied`, the rules an apply would put into agents'
   * files or take out (the Apply page's lists), and `unappliedFiles` the files it would change (both left out while
   * unknown; format.ts waitingToApply says them); `overlaps`, accepted rules that repeat or contradict each other (Apply page).
   */
  counts: { evidence: number; pending: number; covered?: number; waiting?: number; rules: number; notFollowed?: number; playbooks?: number; unapplied?: number; unappliedFiles?: number; overlaps?: number };
  onboarded: boolean;
  /** The agent learning runs through (config `agent`). */
  learner?: Learner;
  /** Learning progress in messages, from what is saved (survives a quit). */
  learning?: Learning;
  /** macOS folders (Documents, Desktop…) it is still asking about or that were refused; projects there are left out. */
  folders?: FolderAccess[];
  /** The user's playbooks, in order. */
  playbooks?: PlaybookName[];
  /** What learning used this calendar month (core spending()). */
  spending?: Spending;
}

export interface Spending {
  since: string;
  usd: number;
  /** Runs whose agent gave no cost (Codex). */
  unpriced: number;
  budgetUsd?: number;
  /** The budget is used up: learning makes no model calls until next month. */
  over: boolean;
}

export interface FolderAccess {
  folder: string;
  state: 'asking' | 'denied';
}

/**
 * Built-in playbook names, translated, in workflow order (core types.ts BUILTIN_DOMAINS). A renamed or user-made
 * playbook shows its own name (playbookTitle).
 */
const BUILTIN_TITLES: Record<string, string> = labels({
  design: 'Design & UX',
  ai: 'AI features',
  'testing-mobile': 'Testing — Mobile',
  'testing-web': 'Testing — Web',
  'testing-backend': 'Testing — Backend',
  voice: 'Writing & docs',
  release: 'Release',
  review: 'Review & audit',
  workstyle: 'Work style',
});

/** A playbook as every page names it (core registry.ts, sent with /api/status). */
export interface PlaybookName {
  id: DomainId;
  title: string;
  /** Renamed or the user's own: show `title`, not the translation. */
  ownTitle: boolean;
}
let known: PlaybookName[] = [];
/** The app sets this from each status, so a rename or a new playbook shows everywhere. */
export function setPlaybooks(list: PlaybookName[] | undefined): void {
  if (list) known = list;
}
export function playbookTitle(id: DomainId): string {
  const p = known.find((x) => x.id === id);
  if (p?.ownTitle) return p.title;
  return id in BUILTIN_TITLES ? BUILTIN_TITLES[id] : (p?.title ?? id);
}
/** The user's playbooks in order (the built-ins until the first status arrives). */
export function playbookList(): PlaybookName[] {
  return known.length ? known : Object.keys(BUILTIN_TITLES).map((id) => ({ id, title: BUILTIN_TITLES[id], ownTitle: false }));
}
export const TYPE_LABEL: Record<RuleType, string> = labels({ rule: 'Rule', procedure: 'Procedure', environment: 'Setup', redline: 'Red line' });

// ---- Scopes (mirrors packages/core/src/traits.ts and playbooks/scope.ts)
export type TraitGroup = 'platform' | 'stack' | 'service' | 'ai';
/** What a repo is built with, in picker order. Names are product names, so only the generic ones are translated. */
export const TRAITS: { id: string; group: TraitGroup; label: string }[] = [
  { id: 'mobile', group: 'platform', label: 'Mobile' },
  { id: 'ios', group: 'platform', label: 'iOS' },
  { id: 'android', group: 'platform', label: 'Android' },
  { id: 'web', group: 'platform', label: 'Web' },
  { id: 'backend', group: 'platform', label: 'Backend' },
  { id: 'expo', group: 'stack', label: 'Expo' },
  { id: 'react-native', group: 'stack', label: 'React Native' },
  { id: 'flutter', group: 'stack', label: 'Flutter' },
  { id: 'swiftui', group: 'stack', label: 'SwiftUI' },
  { id: 'nextjs', group: 'stack', label: 'Next.js' },
  { id: 'react', group: 'stack', label: 'React' },
  { id: 'vue', group: 'stack', label: 'Vue' },
  { id: 'svelte', group: 'stack', label: 'Svelte' },
  { id: 'node', group: 'stack', label: 'Node.js' },
  { id: 'python', group: 'stack', label: 'Python' },
  { id: 'go', group: 'stack', label: 'Go' },
  { id: 'rust', group: 'stack', label: 'Rust' },
  { id: 'ruby', group: 'stack', label: 'Ruby' },
  { id: 'supabase', group: 'service', label: 'Supabase' },
  { id: 'firebase', group: 'service', label: 'Firebase' },
  { id: 'postgres', group: 'service', label: 'Postgres' },
  { id: 'stripe', group: 'service', label: 'Stripe' },
  { id: 'revenuecat', group: 'service', label: 'RevenueCat' },
  { id: 'docker', group: 'service', label: 'Docker' },
  { id: 'llm', group: 'ai', label: 'LLM' },
  { id: 'ml', group: 'ai', label: 'ML' },
];
/** The generic trait names, translated; the rest are product names and stay as they are. */
const TRAIT_WORDS: Record<string, string> = labels({ mobile: 'Mobile', web: 'Web', backend: 'Backend' });
export const traitLabel = (id: string): string => (id in TRAIT_WORDS ? TRAIT_WORDS[id] : (TRAITS.find((x) => x.id === id)?.label ?? id));
export const TRAIT_GROUP_LABEL: Record<TraitGroup, string> = labels({ platform: 'Runs on', stack: 'Built with', service: 'Uses', ai: 'AI' });

/** A repo a rule can be scoped to (GET /api/repos). */
export interface Repo {
  root: string;
  name: string;
  github?: string;
  traits: string[];
  sessions: number;
}

export type ParsedScope = { kind: 'global' } | { kind: 'has'; traits: string[] } | { kind: 'project'; refs: string[] };
/** A stored scope, read as core reads it (playbooks/scope.ts); anything unknown reads as global. */
export function parseScope(s: string): ParsedScope {
  const m = /^has:(.+)$/.exec(s);
  if (m) return { kind: 'has', traits: m[1].split(',').filter(Boolean) };
  if (s.startsWith('project:')) return { kind: 'project', refs: s.slice(8).split('|').filter(Boolean) };
  return { kind: 'global' };
}
export function formatScope(p: ParsedScope): string {
  if (p.kind === 'has') return `has:${[...new Set(p.traits)].join(',')}`;
  if (p.kind === 'project') return `project:${[...new Set(p.refs)].join('|')}`;
  return 'global';
}

/** Whether a repo with these traits matches a trait list (detection already adds `mobile` for iOS or Android). */
export const repoMatches = (traits: readonly string[], want: readonly string[]) => want.some((w) => traits.includes(w));

/**
 * A scope, always phrased as which projects a rule covers, so every kind reads as the same choice:
 * "All projects", "iOS projects", "Supabase or Firebase projects", "Only keepic", "keepic + 2 more".
 */
export function scopeLabel(s: string): string {
  const p = parseScope(s);
  if (p.kind === 'global') return t('All projects');
  if (p.kind === 'has') return t('{traits} projects', { traits: p.traits.map(traitLabel).join(t(' or ')) });
  const names = p.refs.map((r) => projectName(r) ?? r);
  const label = names.length === 1 ? t('Only {name}', { name: names[0] }) : t('{name} + {n} more', { name: names[0], n: names.length - 1 });
  // Every repo it names is left out (Sessions): the rule is kept, but reaches no agent.
  return p.refs.length && p.refs.every((r) => [...leftOutRepos].some((x) => pathWithin(r, x))) ? t('{scope} · left out', { scope: label }) : label;
}

/** `child` is the folder `dir` or inside it, whichever separators either uses (Windows paths too). */
export function pathWithin(child: string, dir: string): boolean {
  const norm = (x: string) => x.replaceAll('\\', '/').replace(/\/+$/, '');
  const c = norm(child);
  const d = norm(dir);
  return c === d || (d !== '' && c.startsWith(`${d}/`));
}

/** Repos left out in Sessions (Status.leftOut, their root folders): nothing is learned from them or written into them. */
const leftOutRepos = new Set<string>();
export function setLeftOut(roots: readonly string[] | undefined): void {
  leftOutRepos.clear();
  for (const r of roots ?? []) leftOutRepos.add(r);
}

/**
 * A project is a git repo (core/src/projects.ts): a project scope holds its root folder, `github:owner/repo`, or a
 * name the user typed. Project scopes seen on screen are remembered so two repos with the same folder name read as
 * `parent/name` instead of looking like one project.
 */
const seenProjects = new Set<string>();
export function noteProjectScopes(scopes: readonly string[]): void {
  for (const s of scopes) {
    const p = parseScope(s);
    if (p.kind === 'project') for (const r of p.refs) seenProjects.add(r);
  }
}
const parts = (ref: string) => ref.replace(/^github:/, '').split(/[/\\]/).filter(Boolean);
export function projectName(ref: string): string | undefined {
  const p = parts(ref);
  const name = p.at(-1);
  if (!name || ref.startsWith('github:')) return name;
  const clash = [...seenProjects].some((o) => o !== ref && !o.startsWith('github:') && parts(o).at(-1)?.toLowerCase() === name.toLowerCase());
  return clash && p.length > 1 ? `${p.at(-2)}/${name}` : name;
}

/** The full folders (or repos) a project scope points at, for a tooltip; undefined for other scopes. */
export const scopeDetail = (s: string): string | undefined => {
  const p = parseScope(s);
  return p.kind === 'project' ? p.refs.join('\n') : undefined;
};

/** The last folder name of a path. */
export const baseName = (p: string) => p.split(/[/\\]/).filter(Boolean).pop() ?? p;

/** What is wrong with an agent, with the fixes the agent page offers (core agents/problems.ts). */
export interface AgentProblem {
  id: 'opencode-fallback' | 'skills-twice' | 'signed-out' | 'no-cli' | 'changes-waiting' | 'cannot-write';
  detail?: string;
  fixes: string[];
  target?: string;
}

/** A file (or skills folder) an agent reads your rules from. */
export interface AgentTarget {
  path: string;
  kind: string;
  /** Rules it carries, or for `skills` how many playbook skills. */
  rules: number;
  paths?: string[];
  via?: 'claude' | 'gemini';
  pending: boolean;
}

/** One agent in the Agents page (core Core.agents()). */
export interface AgentInfo extends AgentStatus {
  key: ApplyAgent;
  name?: string;
  /** Claude Code and Codex can run learning; the others are only read and written for. */
  runsLearning: boolean;
  sessions: number;
  lastSessionAt: string | null;
  lastAppliedAt: string | null;
  readsFrom: string;
  targets: AgentTarget[];
  problems: AgentProblem[];
  learn: boolean;
  rules: boolean;
  claudeFallback?: 'keep' | 'own';
  /** Claude Code: the agents on that keep its CLAUDE.md and skills written even with its own switch off. */
  keptBy?: string[];
  /** OpenCode: reading your CLAUDE.md (`keep`), its own file made by JustLikeMe (`own`), or one you made (`file`). */
  opencodeMode?: 'file' | 'keep' | 'own';
}

/** The agents apply writes rules for (core agents/descriptors.ts), in the order the app lists them, with their names. */
export const AGENT_NAMES = { claude: 'Claude Code', codex: 'Codex', gemini: 'Gemini CLI', cursor: 'Cursor', copilot: 'GitHub Copilot', opencode: 'OpenCode', kilo: 'Kilo Code', cline: 'Cline', antigravity: 'Antigravity' } as const;
export type ApplyAgent = keyof typeof AGENT_NAMES;
