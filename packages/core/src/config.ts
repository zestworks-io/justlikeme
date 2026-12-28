import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { AGENT_KEY_LIST } from './agents/index.js';
import { ensureJlmHome, jlmHome } from './paths.js';
import { mergePrompts, type PromptEdits } from './distill/prompts.js';
import { LEARNERS } from './runner/run.js';
import { DEFAULT_MARKERS } from './agentwritten.js';

/** The agents JustLikeMe learns from and writes rules for (agents/descriptors.ts). */
export const AGENT_KEYS = AGENT_KEY_LIST;
const agentPrefs = z
  .object({
    learn: z.boolean().default(true),
    rules: z.boolean().default(true),
    /**
     * OpenCode only: without its own AGENTS.md it reads ~/.claude/CLAUDE.md. `keep` (default): leave it so, writing
     * nothing for OpenCode; `own`: give it its own file carrying a copy of what the user wrote in CLAUDE.md.
     */
    claudeFallback: z.enum(['keep', 'own']).optional(),
  })
  .default({ learn: true, rules: true });

/** Longest relative scan window ("3650d" = ten years); larger counts overflow Date. */
export const MAX_SINCE_DAYS = 3650;

export const THEMES = ['system', 'light', 'dark'] as const;
export const LANGUAGES = ['system', 'en', 'zh', 'zh-TW', 'ja', 'ko', 'es'] as const;

/** The schedules learning can keep, in hours: each divides the day evenly; 24 is once a day. */
export const LEARN_EVERY: readonly number[] = [1, 2, 4, 6, 12, 24];

/** Learning's schedule for config learnEveryHours: a quarter past the hour, every N hours; once a day at 9:15. */
export function learnCron(hours: number): string {
  return hours >= 24 ? '15 9 * * *' : hours <= 1 ? '15 * * * *' : `15 */${hours} * * *`;
}

/**
 * An older config had a limit of learning runs per day instead of a schedule: it becomes the most frequent schedule
 * that stays within that limit (20 a day: every 2 hours; the old default of 6: every 4).
 */
function migrate(raw: unknown): unknown {
  if (!raw || typeof raw !== 'object') return raw;
  let r = raw as Record<string, unknown>;
  // A theme or language this version does not know (written by a newer one) reads as "system" rather than failing the
  // whole file, which would set every setting back to its default. (Saving through the app still refuses them.)
  const ui = r.ui as Record<string, unknown> | undefined;
  if (ui && typeof ui === 'object') {
    const fixed = { ...ui };
    if (fixed.theme !== undefined && !(THEMES as readonly unknown[]).includes(fixed.theme)) fixed.theme = 'system';
    if (fixed.language !== undefined && !(LANGUAGES as readonly unknown[]).includes(fixed.language)) fixed.language = 'system';
    r = { ...r, ui: fixed };
  }
  if (r.learnEveryHours !== undefined || typeof r.dailyRunCap !== 'number') return r;
  const cap = r.dailyRunCap;
  return { ...r, learnEveryHours: LEARN_EVERY.find((h) => Math.ceil(24 / h) <= cap) ?? 24 };
}
const DEFAULT_SINCE_DAYS = 90;

const ConfigSchema = z.object({
  /** The agent learning runs through (runner/run.ts LEARNERS). */
  agent: z.enum(LEARNERS).default('claude'),
  /** The model for every step; empty: the agent's default (see readModel in core.ts for reading history). */
  model: z.string().optional(),
  /**
   * The model that reads history into suggestions, the step most calls go to. Empty: `model` when one is set, else a
   * cheaper default for the learner (runner/run.ts READ_MODEL); combining and reviewing keep `model`.
   */
  extractModel: z.string().optional(),
  /**
   * Most learning may use in a calendar month, in US dollars as the agent estimates it (API prices; on a subscription
   * it is a share of the plan's usage, not a bill). Empty: no limit. Agents that report no cost (Codex) are not held to it.
   */
  monthlyBudgetUsd: z.number().min(0).max(100_000).optional(),
  /**
   * How many quotes a suggestion needs before the Inbox asks about it; fewer, and it waits for more mentions (isWaiting).
   * Red lines and "use everywhere?" suggestions are always asked.
   */
  minQuotes: z.number().int().min(1).max(20).default(4),
  /** Suggestions left undecided this many days, with nothing said about them since, leave the Inbox. 0: never. */
  inboxExpiryDays: z.number().int().min(0).max(365).default(30),
  /** Activity (runs, their logs and outputs) older than this many days is deleted; this month's always stays. 0: kept. */
  activityRetentionDays: z.number().int().min(0).max(3650).default(90),
  /** ISO date, or relative like "90d". */
  scan: z
    .object({
      since: z
        .string()
        .refine(
          (s) => (/^\d+d$/.test(s) ? Number(s.slice(0, -1)) <= MAX_SINCE_DAYS : !Number.isNaN(Date.parse(s))),
          `use a number of days up to ${MAX_SINCE_DAYS} like "90d", or a date`,
        )
        .default('90d'),
    })
    .default({ since: '90d' }),
  github: z.object({ enabled: z.boolean().default(true), limit: z.number().int().min(0).max(5000).default(500) }).default({ enabled: true, limit: 500 }),
  /**
   * Text an agent wrote under the user's name (agentwritten.ts): review comments a GitHub App or a local agent session
   * posted with their login, and messages with a line starting with one of `markers`. With `skip`, never learned from.
   */
  agentWritten: z
    .object({
      skip: z.boolean().default(true),
      markers: z.array(z.string().trim().min(1).max(100)).max(50).default([...DEFAULT_MARKERS]),
    })
    .default({ skip: true, markers: [...DEFAULT_MARKERS] }),
  /** `auto` ("decide for me"): after each learning run JustLikeMe decides the Inbox itself and applies (core autoResolve). */
  review: z.enum(['manual', 'auto']).default('manual'),
  /** Accepted rules go to the agents by themselves, shortly after the last change (Core.applySoon). */
  autoApply: z.boolean().default(false),
  /**
   * Hours between learning runs (a run with nothing new calls no model). Replaced a daily run limit (dailyRunCap):
   * an old config is moved over by migrate() below.
   */
  learnEveryHours: z.number().int().refine((h) => LEARN_EVERY.includes(h), { message: `one of ${LEARN_EVERY.join(', ')}` }).default(4),
  /** Learn from new sessions on its own. Off: nothing calls the model until it is on again. */
  learn: z.boolean().default(true),
  /** A desktop reminder, at most once a day, when decisions or unapplied rules wait (Core.remind). */
  remind: z.boolean().default(true),
  /** The desktop app looks for a new version at launch and once a day (read by the app itself: main.rs keep_updated). */
  updateCheck: z.boolean().default(true),
  catchUp: z.boolean().default(true),
  writeTrackedFiles: z.boolean().default(false),
  minConfidence: z.number().min(0).max(1).default(0.5),
  /** Per agent: learn from its sessions, and give it the rules on apply (only agents installed are touched). */
  agents: z
    .object(Object.fromEntries(AGENT_KEYS.map((k) => [k, agentPrefs])) as Record<(typeof AGENT_KEYS)[number], typeof agentPrefs>)
    .default(Object.fromEntries(AGENT_KEYS.map((k) => [k, { learn: true, rules: true }])) as Record<(typeof AGENT_KEYS)[number], { learn: boolean; rules: boolean; claudeFallback?: 'keep' | 'own' }>),
  /**
   * The user's edits to the prompts sent to the model, by section (distill/prompts.ts). Loose on purpose: a section this
   * version does not know is kept, and the default is sent for it, rather than failing the file. An entry that is not an
   * edit at all is dropped alone: the user's other edits are never lost with it (the file is saved back as read).
   */
  prompts: z
    .preprocess(
      (v) =>
        v && typeof v === 'object' && !Array.isArray(v)
          ? Object.fromEntries(Object.entries(v).filter(([, e]) => typeof e?.text === 'string' && typeof e?.base === 'string'))
          : {},
      z.record(z.string(), z.object({ text: z.string(), base: z.string() })),
    )
    .default({}),
  /** How the app itself looks. Saved here (not only in the browser) so the desktop app and `jlm ui` agree. */
  ui: z
    .object({
      theme: z.enum(THEMES).default('system'),
      language: z.enum(LANGUAGES).default('system'),
    })
    .default({ theme: 'system', language: 'system' }),
});
export type Config = z.infer<typeof ConfigSchema>;

export function defaultConfig(): Config {
  return ConfigSchema.parse({});
}

function configFile(): string {
  return join(jlmHome(), 'config.json');
}

/**
 * Takes the setting an issue is about out of `raw`, as deep as its path goes through plain objects, so only that one
 * goes back to its default. Returns its name ("agents.codex.rules"), or undefined when nothing could be taken out.
 */
function dropSetting(raw: unknown, path: readonly PropertyKey[]): string | undefined {
  const isObject = (v: unknown): v is Record<PropertyKey, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
  let at = raw;
  let depth = 0;
  while (depth < path.length - 1 && isObject(at) && isObject(at[path[depth]!])) at = at[path[depth++]!];
  if (!path.length || !isObject(at)) return undefined;
  delete at[path[depth]!];
  return path.slice(0, depth + 1).join('.');
}

/** The settings in config.json; `problem` names the ones that were invalid and went back to their default. */
export function readConfig(): { config: Config; problem: string[] } {
  const f = configFile();
  if (!existsSync(f)) return { config: defaultConfig(), problem: [] };
  const problem: string[] = [];
  let config: Config | undefined;
  let why = '';
  try {
    const raw = structuredClone(migrate(JSON.parse(readFileSync(f, 'utf8'))));
    const r = ConfigSchema.safeParse(raw);
    if (r.success) return { config: r.data, problem };
    why = r.error.message;
    for (const i of r.error.issues) problem.push(...[dropSetting(raw, i.path)].filter((x) => x !== undefined));
    config = ConfigSchema.safeParse(raw).data;
  } catch (e) {
    why = (e as Error).message; // not JSON
  }
  // Keep the file as it was: the next save writes over it.
  const bad = `${f}.bad-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  try {
    copyFileSync(f, bad);
  } catch {
    /* best effort */
  }
  // Nothing in it could be used: the file itself is what is wrong.
  const names = config ? [...new Set(problem)] : ['config.json'];
  console.warn(`config: ${f} has settings that cannot be used (${why}); ${config ? names.join(', ') : 'every setting'} went back to the default, the old file is kept at ${bad}`);
  return { config: config ?? defaultConfig(), problem: names };
}

export const loadConfig = (): Config => readConfig().config;

/** Written to a temp file and renamed over the old one, so a crash mid-write never leaves a truncated config. */
export function saveConfig(c: Config): void {
  const f = configFile();
  ensureJlmHome();
  const tmp = `${f}.tmp-${process.pid}`;
  writeFileSync(tmp, JSON.stringify(c, null, 2));
  renameSync(tmp, f);
}

/** Merges a partial update and validates; throws ZodError on invalid input. */
export function mergeConfig(cur: Config, patch: unknown): Config {
  const p = (patch ?? {}) as Record<string, unknown>;
  const merged = { ...cur, ...p } as Record<string, unknown>;
  for (const k of ['scan', 'github', 'agentWritten', 'ui'] as const)
    if (p[k] && typeof p[k] === 'object') merged[k] = { ...(cur[k] as object), ...(p[k] as object) };
  // agents.<agent> is one level deeper: turning one switch keeps the other.
  const pa = p.agents as Record<string, object> | undefined;
  if (pa && typeof pa === 'object')
    merged.agents = { ...cur.agents, ...Object.fromEntries(Object.entries(pa).map(([k, v]) => [k, { ...(cur.agents as Record<string, object>)[k], ...v }])) };
  if (p.prompts !== undefined) merged.prompts = mergePrompts(cur.prompts as PromptEdits, p.prompts);
  // null clears an optional setting (JSON has no undefined): an emptied model goes back to the agent's default.
  for (const k of ['model', 'extractModel', 'monthlyBudgetUsd'] as const) if (p[k] === null) delete merged[k];
  return ConfigSchema.parse(merged);
}

export function resolveSince(since: string, now = new Date()): string {
  const m = since.match(/^(\d+)d$/);
  const days = m ? Math.min(Number(m[1]), MAX_SINCE_DAYS) : null;
  const d = days !== null ? new Date(now.getTime() - days * 86_400_000) : new Date(since);
  // An unparseable value (one that skipped validation) falls back to the default window instead of throwing.
  return (Number.isNaN(d.getTime()) ? new Date(now.getTime() - DEFAULT_SINCE_DAYS * 86_400_000) : d).toISOString();
}
