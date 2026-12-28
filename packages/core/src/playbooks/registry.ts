/**
 * Which playbooks this user has. Each one is a rule file, a skill (`jlm-<id>`) and a CLAUDE.md section.
 *
 * - Core playbooks are built in because tasks read them (PR review reads review, the release task reads release and
 *   voice, testing reads mobile or web, workstyle takes what fits nowhere else). They can be renamed and their
 *   descriptions changed, never deleted.
 * - Starter playbooks (design, ai) are built in too, but are the user's like any other: they can be deleted.
 * - The user's own playbooks are added by hand or accepted from a suggestion (distill/suggest.ts).
 *
 * Kept in settings as JSON (a handful of rows): built-ins are code, and only changes to them are stored.
 */
import { randomUUID } from 'node:crypto';
import { getSetting, setSetting, type Db } from '../db.js';
import { CoreError } from '../errors.js';
import { BUILTIN_DOMAINS, type DomainId } from '../types.js';

export interface PlaybookDef {
  id: DomainId;
  title: string;
  /** What belongs in it, and what goes elsewhere: tells learning where a suggestion goes. */
  covers: string;
  /** When an agent should load its skill, as a gerund phrase ("testing iOS apps…"). */
  when: string;
  /** Always kept (Work style): cannot be deleted. */
  core: boolean;
  builtin: boolean;
  /** A built-in whose title the user changed, or the user's own: the UI shows `title` instead of its translation. */
  ownTitle: boolean;
}

type Stored = { id: string; title?: string; covers?: string; when?: string; deleted?: boolean; createdAt?: string };

const KEY = 'playbooks:v1';
export const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
/** Work style cannot be deleted: it takes what fits nowhere else, and a deleted playbook's rules by default. */
const CORE = new Set<string>(['workstyle']);

// In workflow order (types.ts BUILTIN_DOMAINS).
const BUILTIN: Record<(typeof BUILTIN_DOMAINS)[number], { title: string; covers: string; when: string }> = {
  design: {
    title: 'Design & UX',
    covers: 'the design standards they hold across products: simplicity, consistency between screens, layout, font sizes, following sibling projects. Not what one product does or offers (a product decision: skip it)',
    when: 'making design and UX decisions',
  },
  ai: {
    title: 'AI features',
    covers: "how they build features on AI models: model choice and cost, prompts, evals before calling it done, API key use. Not what one product's AI feature does (a product decision: skip it)",
    when: 'building features on AI models: model choice, prompts, evals, cost',
  },
  'testing-mobile': {
    title: 'Testing — Mobile',
    covers: 'checking a change works on iOS and Android: simulator, emulator vs connected phone, TestFlight and release builds, sandbox purchases, test data, screenshots as evidence. A rule for one platform only is scoped to it (has:ios, has:android)',
    when: 'testing mobile apps on iOS or Android (simulator, emulator, connected phone, TestFlight)',
  },
  'testing-web': {
    title: 'Testing — Web',
    covers: 'checking a change works in the browser: walkthroughs, which pages, layout/content/UX checks',
    when: 'testing web apps in the browser',
  },
  'testing-backend': {
    title: 'Testing — Backend',
    covers: 'checking a server or API change works: calling endpoints, test vs prod databases, logs, load. Not unit-test style in general (review)',
    when: 'testing servers and APIs (endpoints, databases, logs)',
  },
  voice: {
    title: 'Writing & docs',
    covers: 'how text sounds and what docs exist: tone, length, language mix, words to avoid; which docs to keep and where, keeping vs deleting, editing in place vs regenerating. Not what goes in release notes (release)',
    when: 'writing anything the user will read or that is published in their name, and creating or editing documentation',
  },
  release: {
    title: 'Release',
    covers: 'shipping and deploying: version bumps, release note content, build and deploy scripts, store listings, migrations at deploy, rollbacks. Not git commit/push habits (workstyle)',
    when: 'preparing a release: versions, release notes, builds, store listings, deploys',
  },
  review: {
    title: 'Review & audit',
    covers: 'what good code is when writing, reviewing or auditing it: prod readiness, error handling, empty states, dead code, API and schema design, running cost',
    when: 'reviewing or auditing code',
  },
  workstyle: {
    title: 'Work style',
    covers: 'how the agent runs a session: autonomy, when to ask, planning vs just building, git habits. Only when no other playbook fits',
    when: 'deciding how to proceed: planning, autonomy, asking vs doing, git habits',
  },
};

/** Project traits (traits.ts) that point to a built-in playbook: onboarding ticks a starter playbook they match. */
export const PROJECT_FIT: Partial<Record<DomainId, readonly string[]>> = {
  'testing-mobile': ['ios', 'android', 'mobile', 'swiftui', 'flutter', 'expo', 'react-native'],
  'testing-web': ['web', 'nextjs', 'react', 'vue', 'svelte'],
  'testing-backend': ['backend', 'postgres', 'supabase', 'firebase'],
  design: ['mobile', 'ios', 'android', 'web', 'swiftui', 'flutter', 'expo', 'react-native', 'nextjs', 'react', 'vue', 'svelte'],
  ai: ['llm', 'ml'],
};

/** Where rules go when nothing else fits, and where a deleted playbook's rules go by default. */
export const FALLBACK: DomainId = 'workstyle';

const stored = (db: Db): Stored[] => JSON.parse(getSetting(db, KEY) ?? '[]') as Stored[];
const save = (db: Db, rows: Stored[]) => setSetting(db, KEY, JSON.stringify(rows));

/** The user's playbooks: the built-ins they kept (with their changes), then their own in the order they were added. */
export function playbookDefs(db: Db): PlaybookDef[] {
  const rows = stored(db);
  const byId = new Map(rows.map((r) => [r.id, r]));
  const out: PlaybookDef[] = [];
  for (const id of BUILTIN_DOMAINS) {
    const r = byId.get(id);
    if (r?.deleted) continue;
    const b = BUILTIN[id];
    out.push({ id, title: r?.title ?? b.title, covers: r?.covers ?? b.covers, when: r?.when ?? b.when, core: CORE.has(id), builtin: true, ownTitle: !!r?.title });
  }
  for (const r of rows) {
    if (r.deleted || isBuiltin(r.id)) continue;
    out.push({ id: r.id, title: r.title ?? r.id, covers: r.covers ?? '', when: r.when ?? '', core: false, builtin: false, ownTitle: true });
  }
  return out;
}

function isBuiltin(id: string): boolean {
  return (BUILTIN_DOMAINS as readonly string[]).includes(id);
}

export const playbookIds = (db: Db): DomainId[] => playbookDefs(db).map((p) => p.id);
export const isPlaybook = (db: Db, id: string): boolean => playbookDefs(db).some((p) => p.id === id);
export function playbookDef(db: Db, id: string): PlaybookDef {
  const p = playbookDefs(db).find((x) => x.id === id);
  if (!p) throw new CoreError(404, `unknown playbook ${id}`);
  return p;
}

/**
 * A file and skill name from a title: "Desktop apps" → desktop-apps; a title with no Latin letters gets a short id.
 * Ids of deleted playbooks stay taken, so a new playbook never inherits an old one's file, skill or
 * dedupe history.
 */
function newId(db: Db, title: string): string {
  const base = title.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32).replace(/-+$/, '');
  // `starting` and `import` are routes of their own (server.ts).
  const taken = new Set<string>([...BUILTIN_DOMAINS, 'starting', 'import', ...stored(db).map((r) => r.id)]);
  const root = base || `playbook-${randomUUID().slice(0, 6)}`;
  let id = root;
  for (let n = 2; taken.has(id); n++) id = `${root}-${n}`;
  return id;
}

export interface PlaybookInput {
  title: string;
  covers?: string;
  when?: string;
}

const clean = (s: string | undefined, max: number) => (s ?? '').replace(/\s+/g, ' ').trim().slice(0, max);

function checkTitle(db: Db, title: string, except?: string): string {
  const t = clean(title, 60);
  if (!t) throw new CoreError(400, 'a playbook needs a name');
  if (playbookDefs(db).some((p) => p.id !== except && p.title.toLowerCase() === t.toLowerCase())) throw new CoreError(409, `there is already a playbook called ${t}`);
  return t;
}

export function addPlaybook(db: Db, input: PlaybookInput, now = new Date()): PlaybookDef {
  const title = checkTitle(db, input.title);
  const id = newId(db, title);
  // "When" defaults to the name, so the skill can still be found before the user writes one.
  const when = clean(input.when, 200) || `working on ${title.toLowerCase()}`;
  save(db, [...stored(db), { id, title, covers: clean(input.covers, 400), when, createdAt: now.toISOString() }]);
  return playbookDef(db, id);
}

/** Renames a playbook or changes what it covers / when it is used. A built-in back to its default stores nothing. */
export function updatePlaybook(db: Db, id: string, patch: Partial<PlaybookInput>): PlaybookDef {
  const cur = playbookDef(db, id);
  const rows = stored(db);
  const row: Stored = rows.find((r) => r.id === id) ?? { id };
  if (patch.title !== undefined) row.title = checkTitle(db, patch.title, id);
  if (patch.covers !== undefined) row.covers = clean(patch.covers, 400) || undefined;
  if (patch.when !== undefined) row.when = clean(patch.when, 200) || undefined;
  if (cur.builtin) {
    const b = BUILTIN[id as keyof typeof BUILTIN];
    if (row.title === b.title) delete row.title;
    if (row.covers === b.covers) delete row.covers;
    if (row.when === b.when) delete row.when;
  } else if (!row.when) row.when = cur.when;
  const rest = rows.filter((r) => r.id !== id);
  const keep = !cur.builtin || row.title || row.covers || row.when;
  save(db, keep ? [...rest, row].sort((a, b) => order(rows, a.id) - order(rows, b.id)) : rest);
  return playbookDef(db, id);
}

const order = (rows: Stored[], id: string) => {
  const i = rows.findIndex((r) => r.id === id);
  return i < 0 ? rows.length : i;
};

/** The playbook, if it can be deleted: core playbooks cannot. */
export function deletable(db: Db, id: string): PlaybookDef {
  const cur = playbookDef(db, id);
  if (cur.core) throw new CoreError(400, `${cur.title} is always kept and cannot be deleted`);
  return cur;
}

/** Takes a playbook out of the list. The caller moves its rules first (core.ts). Its id stays reserved (newId). */
export function dropPlaybook(db: Db, id: string): void {
  deletable(db, id);
  save(db, [...stored(db).filter((r) => r.id !== id), { id, deleted: true }]);
}
