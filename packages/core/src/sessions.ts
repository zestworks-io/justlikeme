import { basename } from 'node:path';
import { isDir } from './fsutil.js';
import { projectKey, projectOf } from './projects.js';
import { likeEscape, type Db } from './db.js';
import { leftOutMatcher, listExclusions } from './indexer.js';

export type SessionStatus = 'all' | 'learning' | 'left-out';

export interface SessionQuery {
  /** Words that must all appear in what the user said in the session (or in its project's path). */
  q?: string;
  /** One project, or several (the Sessions screen's project dropdown). */
  project?: string | string[];
  agent?: string;
  status?: SessionStatus;
  offset?: number;
  limit?: number;
  /**
   * Start of the learning window: a session before it with no words saved has nothing to show (it was read only to
   * know it is there) and is left out, with its project and agent. Absent: everything read is listed.
   */
  since?: string;
}

interface SessionRow {
  id: string;
  agent: string;
  project: string;
  startedAt: string;
  endedAt: string;
  prompts: number;
  /** The start of the first thing the user said; null once the session is left out (its words are forgotten). */
  firstPrompt: string | null;
  /** Claude Code's name for the session, when it has one (stored when the session is read: indexer.ts). */
  title: string | null;
  /** Why JustLikeMe no longer learns from it: the session itself, or its whole project, was left out. */
  leftOut: 'session' | 'project' | null;
  /** With a search: the first thing the user said that has the first search word. */
  hit: string | null;
}

export interface SessionPage {
  sessions: SessionRow[];
  /** How many sessions match the filters (the page holds at most `limit` of them). */
  total: number;
  /** Every project with sessions or left out, with its session count, most recent first; not narrowed by the filters. */
  /**
   * One entry per repository: `project` is where it is now (its root), `paths` every folder its sessions ran in (its
   * subfolders and worktrees, and folders it was in before it moved). Filter with `paths`.
   */
  projects: { project: string; paths: string[]; sessions: number; leftOut: boolean; leftOutWith?: string; lastAt: string }[];
  /** Which agents have sessions, so a filter is only offered when there is a choice. */
  agents: string[];
  exclusions: { kind: 'project' | 'session'; value: string }[];
}

const PAGE_SIZE = 50;
const MAX_PAGE = 200;

const likeTerm = (w: string) => `%${likeEscape(w)}%`;
/** The search split into words; quotes keep a phrase together. */
function searchTerms(q: string | undefined): string[] {
  return [...(q ?? '').matchAll(/"([^"]+)"|(\S+)/g)].map((m) => (m[1] ?? m[2]).trim()).filter(Boolean).slice(0, 8);
}

/** The start of what was typed, without the context block an app puts in front of it (`<context>…</context>`). */
const typedStart = (text: string | null) => text && text.replace(/^\s*<([a-z][\w-]*)>[\s\S]*?<\/\1>\s*/i, '').slice(0, 400);

/** The sessions JustLikeMe has read, newest first, narrowed by search and filters, a page at a time. */
/**
 * Folders sessions ran in, grouped by repository: a subfolder or worktree joins its repo (projects.ts). A folder that
 * is gone (the repo moved) joins the one existing project with the same name; gone folders sharing a name with no
 * existing project become one entry, shown at the newest. Existing folders of different repos never merge.
 */
export function groupProjects(folders: readonly { project: string; sessions: number; lastAt: string }[]): { project: string; paths: string[]; sessions: number; lastAt: string }[] {
  type Group = { project: string; paths: string[]; sessions: number; lastAt: string; shownAt: string };
  const groups = new Map<string, Group>();
  const add = (key: string, display: string, f: (typeof folders)[number], keepDisplay: boolean) => {
    const g = groups.get(key) ?? { project: display, paths: [], sessions: 0, lastAt: '', shownAt: '' };
    g.paths.push(f.project);
    g.sessions += f.sessions;
    if (f.lastAt > g.lastAt) g.lastAt = f.lastAt;
    // A gone group is shown at its newest folder; a live one at its repo root.
    if (!keepDisplay && f.lastAt >= g.shownAt) {
      g.project = display;
      g.shownAt = f.lastAt;
    }
    groups.set(key, g);
  };
  const nameOf = (p: string) => basename(p.replace(/[\\/]+$/, '')).toLowerCase();
  const gone: (typeof folders)[number][] = [];
  for (const f of folders) {
    if (!isDir(f.project)) {
      gone.push(f);
      continue;
    }
    const root = projectOf(f.project).root ?? f.project;
    add(`live:${projectKey(f.project)}`, root, f, true);
  }
  for (const f of gone) {
    const same = [...groups.entries()].filter(([k, g]) => k.startsWith('live:') && nameOf(g.project) === nameOf(f.project));
    if (same.length === 1) add(same[0][0], same[0][1].project, f, true);
    else add(`gone:${nameOf(f.project)}`, f.project, f, false);
  }
  return [...groups.values()].map(({ shownAt: _, ...g }) => g);
}

/** Sessions worth showing: inside the learning window (its start is the one parameter), or with something the user said saved. */
const SHOWN = `(COALESCE(NULLIF(s.ended_at, ''), s.started_at, '') >= ? OR EXISTS (SELECT 1 FROM evidence e WHERE e.session_id = s.id))`;

/** How many of each agent's sessions the Sessions page shows, and when the newest started (the Agents page). */
export function sessionsByAgent(db: Db, since: string): { agent: string; n: number; last: string | null }[] {
  return db.prepare(`SELECT s.agent, COUNT(*) AS n, MAX(s.started_at) AS last FROM sessions s WHERE ${SHOWN} GROUP BY s.agent`).all(since) as { agent: string; n: number; last: string | null }[];
}

export function listSessions(db: Db, query: SessionQuery = {}): SessionPage {
  const terms = searchTerms(query.q);
  const shownSql = query.since ? SHOWN : '';
  const shownArgs = query.since ? [query.since] : [];
  const where: string[] = shownSql ? [shownSql] : [];
  const args: (string | number)[] = [...shownArgs];
  for (const w of terms) {
    where.push(`(s.project LIKE ? ESCAPE '\\' OR EXISTS (SELECT 1 FROM evidence e WHERE e.session_id = s.id AND e.text LIKE ? ESCAPE '\\'))`);
    args.push(likeTerm(w), likeTerm(w));
  }
  const inProjects = (Array.isArray(query.project) ? query.project : [query.project ?? '']).filter(Boolean);
  if (inProjects.length) {
    where.push(`s.project IN (${inProjects.map(() => '?').join(',')})`);
    args.push(...inProjects);
  }
  // One agent, or several separated by commas (the Sessions screen's agent dropdown).
  const wanted = (query.agent ?? '').split(',').map((a) => a.trim()).filter(Boolean);
  if (wanted.length) {
    where.push(`s.agent IN (${wanted.map(() => '?').join(',')})`);
    args.push(...wanted);
  }
  // Folders left out, by the same rule as learning (indexer leftOutBy: the folder, a folder it is in, or its repo).
  const coveredBy = new Map<string, string>();
  const leftOutBy = leftOutMatcher(db);
  for (const { project } of db.prepare('SELECT DISTINCT project FROM sessions').all() as { project: string }[]) {
    const by = leftOutBy(project);
    if (by) coveredBy.set(project, by);
  }
  const outFolders = [...coveredBy.keys()];
  const inOut = outFolders.length ? `s.project IN (${outFolders.map(() => '?').join(',')})` : '0';
  const out = `(EXISTS (SELECT 1 FROM exclusions x WHERE x.kind = 'session' AND x.value = s.id) OR ${inOut})`;
  if (query.status === 'left-out' || query.status === 'learning') {
    where.push(query.status === 'left-out' ? out : `NOT ${out}`);
    args.push(...outFolders);
  }
  const filter = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const total = Number((db.prepare(`SELECT COUNT(*) AS n FROM sessions s ${filter}`).get(...args) as { n: number }).n);
  const limit = Math.min(Math.max(1, Math.floor(query.limit ?? PAGE_SIZE)), MAX_PAGE);
  const offset = Math.max(0, Math.floor(query.offset ?? 0));
  const hitSql = terms.length ? `(SELECT substr(e.text, 1, 4000) FROM evidence e WHERE e.session_id = s.id AND e.text LIKE ? ESCAPE '\\' ORDER BY e.ts LIMIT 1)` : 'NULL';
  const rows = db
    .prepare(
      `SELECT s.id, s.agent, s.title, s.project, COALESCE(s.started_at, '') AS startedAt, COALESCE(s.ended_at, '') AS endedAt,
              (SELECT COUNT(*) FROM evidence e WHERE e.session_id = s.id) AS prompts,
              (SELECT substr(e.text, 1, 4000) FROM evidence e WHERE e.session_id = s.id ORDER BY e.ts LIMIT 1) AS firstPrompt,
              ${hitSql} AS hit
       FROM sessions s ${filter}
       ORDER BY COALESCE(NULLIF(s.ended_at, ''), s.started_at) DESC, s.id LIMIT ? OFFSET ?`,
    )
    .all(...(terms.length ? [likeTerm(terms[0])] : []), ...args, limit, offset) as Omit<SessionRow, 'leftOut'>[];
  const exclusions = listExclusions(db);
  const offSessions = new Set(exclusions.filter((x) => x.kind === 'session').map((x) => x.value));
  const offProjects = new Set(exclusions.filter((x) => x.kind === 'project').map((x) => x.value));
  const sessions = rows.map((r) => ({
    ...r,
    prompts: Number(r.prompts),
    firstPrompt: typedStart(r.firstPrompt),
    leftOut: offSessions.has(r.id) ? ('session' as const) : coveredBy.has(r.project) ? ('project' as const) : null,
  }));
  const counted = db
    .prepare(`SELECT s.project, COUNT(*) AS n, MAX(COALESCE(NULLIF(s.ended_at, ''), s.started_at, '')) AS lastAt FROM sessions s ${shownSql ? `WHERE ${shownSql}` : ''} GROUP BY s.project`)
    .all(...shownArgs) as { project: string; n: number; lastAt: string }[];
  const folders = counted.map((p) => ({ project: p.project, sessions: Number(p.n), lastAt: p.lastAt ?? '' }));
  for (const p of offProjects) if (!folders.some((x) => x.project === p)) folders.push({ project: p, sessions: 0, lastAt: '' });
  const isOut = (x: string) => offProjects.has(x) || coveredBy.has(x);
  const projects = groupProjects(folders).map((g) => {
    const leftOut = g.paths.every(isOut);
    // Left out because a folder it is inside was (not one of its own): adding it back adds that folder back.
    const by = leftOut ? g.paths.map((x) => coveredBy.get(x) ?? x).find((x) => !g.paths.includes(x)) : undefined;
    return { ...g, leftOut, ...(by ? { leftOutWith: by } : {}) };
  });
  projects.sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.project.localeCompare(b.project));
  const agents = (db.prepare(`SELECT DISTINCT s.agent FROM sessions s ${shownSql ? `WHERE ${shownSql}` : ''} ORDER BY s.agent`).all(...shownArgs) as { agent: string }[]).map((a) => a.agent);
  return { sessions, total, projects, agents, exclusions };
}
