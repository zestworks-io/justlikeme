import { AGENTS, LANGUAGES, LEARN_EVERY, LEARNERS, MAX_SINCE_DAYS, THEMES } from '@justlikeme/core';
import { UsageError } from './args.js';
import { bold, cyan, dim, green } from './format.js';
import type { Config, Service } from './service.js';
import type { Prompt } from './tty.js';

/**
 * A setting `jlm config` shows and changes: the ones Settings in the app has, by their key in config.json. `optional`:
 * it can be emptied (`none`), which means the default.
 */
interface Setting {
  key: string;
  about: string;
  kind: 'bool' | 'choice' | 'int' | 'number' | 'text' | 'list' | 'since';
  choices?: readonly string[];
  /** The choices are numbers, and saved as numbers. */
  numeric?: boolean;
  min?: number;
  max?: number;
  optional?: boolean;
  /** What an emptied optional setting means. */
  unset?: string;
}

export const SETTINGS: readonly Setting[] = [
  { key: 'learn', about: 'Learn from new sessions on its own (false: sessions are read, but no model is called)', kind: 'bool' },
  { key: 'learnEveryHours', about: 'Hours between learning runs (24: once a day)', kind: 'choice', choices: LEARN_EVERY.map(String), numeric: true },
  { key: 'scan.since', about: 'Read history from the last N days ("90d"), or since a date', kind: 'since' },
  { key: 'catchUp', about: 'Catch up on learning when the computer wakes up', kind: 'bool' },
  { key: 'github.enabled', about: 'Learn from my GitHub review comments', kind: 'bool' },
  { key: 'agentWritten.skip', about: 'Skip what agents wrote as me', kind: 'bool' },
  { key: 'agentWritten.markers', about: 'Agent markers: a line starting with one is not yours (comma-separated)', kind: 'list' },
  {
    key: 'review',
    about: 'manual: suggestions wait for you. auto (decide for me): after each learning run they are accepted and applied',
    kind: 'choice',
    choices: ['manual', 'auto'],
  },
  { key: 'autoApply', about: 'Apply accepted rules by themselves, about 30 seconds after your last change (while the app or service runs)', kind: 'bool' },
  { key: 'minQuotes', about: 'Suggest a rule after you have said it this many times', kind: 'int', min: 1, max: 20 },
  { key: 'inboxExpiryDays', about: 'Clear undecided suggestions after N days (0: never)', kind: 'int', min: 0, max: 365 },
  { key: 'activityRetentionDays', about: 'Clear Activity after N days (0: never)', kind: 'int', min: 0, max: 3650 },
  { key: 'agent', about: 'The agent learning runs through', kind: 'choice', choices: LEARNERS },
  { key: 'model', about: "The model learning uses", kind: 'text', optional: true, unset: "the agent's default" },
  { key: 'extractModel', about: 'The model that reads history', kind: 'text', optional: true, unset: 'a cheaper default' },
  { key: 'monthlyBudgetUsd', about: 'Monthly learning budget, in US dollars', kind: 'number', min: 0, max: 100_000, optional: true, unset: 'no limit' },
  { key: 'minConfidence', about: 'Rules less sure than this (0 to 1) are not written for your agents', kind: 'number', min: 0, max: 1 },
  { key: 'writeTrackedFiles', about: 'Write rules into project files tracked by git', kind: 'bool' },
  { key: 'remind', about: 'Remind me once a day when something waits for me (desktop app)', kind: 'bool' },
  { key: 'updateCheck', about: 'Look for a new version at launch and once a day (desktop app)', kind: 'bool' },
  { key: 'ui.theme', about: 'Theme', kind: 'choice', choices: THEMES },
  { key: 'ui.language', about: 'Language', kind: 'choice', choices: LANGUAGES },
  ...AGENTS.flatMap((a): Setting[] => [
    { key: `agents.${a.key}.learn`, about: `${a.name}: learn from its sessions`, kind: 'bool' },
    { key: `agents.${a.key}.rules`, about: `${a.name}: give it my rules`, kind: 'bool' },
  ]),
];

/** The setting a key names; a near miss is suggested. */
export function setting(key: string): Setting {
  const s = SETTINGS.find((x) => x.key === key);
  if (s) return s;
  const near = SETTINGS.find((x) => x.key.toLowerCase() === key.toLowerCase() || x.key.endsWith(`.${key}`));
  throw new UsageError(`no setting ${key}${near ? ` (did you mean ${near.key}?)` : ''}: jlm config list shows them`);
}

/** A setting's value in the config, found by its dotted key. */
function valueOf(c: Config, key: string): unknown {
  return key.split('.').reduce<unknown>((v, k) => (v && typeof v === 'object' ? (v as Record<string, unknown>)[k] : undefined), c);
}

/** A value as it is shown and typed. */
export function shown(s: Setting, v: unknown): string {
  if (v === undefined || v === null) return s.unset ? `none (${s.unset})` : 'none';
  if (Array.isArray(v)) return v.join(', ');
  return String(v);
}

/** The typed words as the setting's value; null clears an optional one. Wrong words say what is allowed. */
export function parseValue(s: Setting, raw: string): unknown {
  const w = raw.trim();
  if (s.optional && (w === '' || w.toLowerCase() === 'none')) return null;
  const allowed = () => new Error(`${s.key}: ${allowedWords(s)}`);
  switch (s.kind) {
    case 'bool': {
      const b = { true: true, on: true, yes: true, false: false, off: false, no: false }[w.toLowerCase()];
      if (b === undefined) throw allowed();
      return b;
    }
    case 'choice':
      if (!s.choices!.includes(w)) throw allowed();
      return s.numeric ? Number(w) : w;
    case 'int':
    case 'number': {
      const n = Number(w);
      if (!w || !Number.isFinite(n) || (s.kind === 'int' && !Number.isInteger(n)) || n < s.min! || n > s.max!) throw allowed();
      return n;
    }
    case 'list':
      return w.split(',').map((x) => x.trim()).filter(Boolean);
    case 'since':
      // As config.ts checks it: a number of days, or a date.
      if (/^\d+d$/.test(w) ? Number(w.slice(0, -1)) > MAX_SINCE_DAYS : Number.isNaN(Date.parse(w))) throw allowed();
      return w;
    default:
      if (!w) throw allowed();
      return w;
  }
}

function allowedWords(s: Setting): string {
  const none = s.optional ? `, or none for ${s.unset}` : '';
  if (s.kind === 'bool') return 'true or false';
  if (s.kind === 'choice') return `one of ${s.choices!.join(', ')}`;
  if (s.kind === 'int') return `a whole number from ${s.min} to ${s.max}${none}`;
  if (s.kind === 'number') return `a number from ${s.min} to ${s.max}${none}`;
  if (s.kind === 'since') return `a number of days up to ${MAX_SINCE_DAYS}, like 90d, or a date, like 2026-01-31`;
  if (s.kind === 'list') return 'words separated by commas';
  return `some text${none}`;
}

/** The change to send: `{ a: { b: value } }` for `a.b`. */
const patchFor = (key: string, value: unknown): unknown => key.split('.').reduceRight<unknown>((v, k) => ({ [k]: v }), value);

/** Every setting, its value, and what it does. */
export function describeSettings(c: Config): string {
  const width = Math.max(...SETTINGS.map((s) => s.key.length));
  const values = SETTINGS.map((s) => shown(s, valueOf(c, s.key)));
  const vw = Math.min(24, Math.max(...values.map((v) => v.length)));
  // A value too long for the column goes on as it is, and its description after it.
  return SETTINGS.map((s, i) => `${s.key.padEnd(width)}  ${cyan(values[i].padEnd(vw))}  ${dim(s.about)}`).join('\n');
}

export const get = (c: Config, key: string): unknown => valueOf(c, setting(key).key);

/** Changes one setting; returns its new value, and what changing it set off, when that is worth saying. */
export async function set(svc: Service, key: string, raw: string): Promise<{ value: unknown; note?: string }> {
  const s = setting(key);
  const before = valueOf(await svc.config(), s.key);
  const c = await svc.putConfig(patchFor(s.key, parseValue(s, raw)));
  const value = valueOf(c, s.key);
  // A setting always has a value unless it can be emptied: a running service that does not know this one ignored it.
  if (value === undefined && !s.optional) throw new Error(`the running JustLikeMe does not have the setting ${s.key}, so nothing was changed: run jlm upgrade, or quit JustLikeMe and start it again`);
  // As in the app, switching it on decides what waits in the Inbox now, and applies it.
  const note = s.key === 'review' && value === 'auto' && before !== 'auto' ? 'Decide for me is on: what waits in your Inbox is decided and applied now, and after each learning run.' : undefined;
  return { value, ...(note ? { note } : {}) };
}

/** The value column of the settings menu. */
const VALUE_WIDTH = 16;

/** `jlm config` in a terminal: choose a setting, then its value, until q. */
export async function editSettings(svc: Service, io: Prompt): Promise<void> {
  let at = 0;
  for (;;) {
    const c = await svc.config();
    const width = Math.max(...SETTINGS.map((s) => s.key.length));
    // Values in a column of their own, so every description starts at the same place; a long one is shortened here only.
    const values = SETTINGS.map((s) => shown(s, valueOf(c, s.key))).map((v) => (v.length > VALUE_WIDTH ? `${v.slice(0, VALUE_WIDTH - 1)}…` : v));
    const key = await io.select(
      'Settings',
      SETTINGS.map((s, i) => ({ label: `${s.key.padEnd(width)}  ${values[i].padEnd(VALUE_WIDTH)}`, hint: s.about, value: s.key })),
      at,
    );
    if (key === null) return;
    at = SETTINGS.findIndex((s) => s.key === key);
    const s = SETTINGS[at];
    const now = valueOf(c, s.key);
    let raw: string | null;
    if (s.kind === 'bool' || s.kind === 'choice') {
      const choices = s.kind === 'bool' ? ['true', 'false'] : [...s.choices!];
      raw = await io.select(`${bold(s.key)} ${dim(s.about)}`, choices.map((v) => ({ label: v, value: v })), Math.max(0, choices.indexOf(String(now))));
    } else {
      io.out(dim(allowedWords(s)));
      // Emptied, an optional setting goes back to its default.
      raw = await io.line(`${s.key}: `, now === undefined || now === null ? '' : shown(s, now));
    }
    if (raw === null) continue;
    try {
      const { value, note } = await set(svc, s.key, raw);
      io.out(green(`✓ ${s.key} = ${shown(s, value)}`));
      if (note) io.out(dim(note));
    } catch (e) {
      io.out(`jlm: ${(e as Error).message}`);
    }
  }
}
