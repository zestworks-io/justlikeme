import { stat } from 'node:fs/promises';
import { getSetting, likeEscape, setSetting, settingsLike, tx, type Db } from './db.js';
import { forgetEvidence } from './evidence.js';
import { realOr } from './fsutil.js';
import { projectOf } from './projects.js';
import { isAbsolute, sep } from 'node:path';
import { redact } from './redact.js';
import { fetchReviewComments, GhAuthError } from './sources/github.js';
import type { ResumeState, Session, Source } from './types.js';
import { hasMarker, postedByAgent, postKey } from './agentwritten.js';

export interface ScanResult {
  newSessions: number;
  skipped: number;
  reviewComments: number;
  /** Prompts and review comments left out as an agent's (config agentWritten). */
  agentWritten: number;
  githubError?: string;
  /** The first session that was read but could not be stored, with why. */
  storeError?: string;
}

/** Config agentWritten, when on: the markers that make a message an agent's. */
export interface AgentWritten {
  markers: readonly string[];
}

/** What local agents posted to GitHub (agent_posts), compared by postKey. */
const agentPosts = (db: Db): string[] => (db.prepare('SELECT text FROM agent_posts').all() as { text: string }[]).map((r) => r.text);

/** Whether a review comment is an agent's: a GitHub App posted it, it carries a marker, or an agent here posted it. */
function commentIsAgents(c: { body: string; app?: string | null }, aw: AgentWritten, posts: readonly string[]): boolean {
  // Posts are stored redacted, so the comment is too before they are compared: a token in it would otherwise never match.
  return !!c.app || hasMarker(c.body, aw.markers) || postedByAgent(redact(c.body).text, posts);
}

/**
 * Forgets what was stored before that is an agent's by `aw` (the setting turned on, markers added, or an agent's post
 * read after its comment): prompts by marker, review comments by marker or post (with `prompts: false`, only those).
 * Their quotes go from rules and suggestions too (forgetEvidence). Returns how many.
 */
export function forgetAgentWritten(db: Db, aw: AgentWritten, o: { prompts?: boolean } = {}): number {
  const posts = agentPosts(db);
  const kinds = o.prompts === false ? "('review-comment')" : "('prompt', 'review-comment')";
  const rows = db.prepare(`SELECT id, kind, text FROM evidence WHERE kind IN ${kinds}`).all() as { id: string; kind: string; text: string }[];
  const ids = rows.filter((r) => (r.kind === 'prompt' ? hasMarker(r.text, aw.markers) : commentIsAgents({ body: r.text }, aw, posts))).map((r) => r.id);
  if (ids.length) forgetEvidence(db, ids);
  return ids.length;
}

/** How much of the agent's last message is kept as context: its end, which is what the user answers. */
const CONTEXT_CHARS = 600;

/** Whether a session, or its project, is left out right now. */
function isLeftOut(db: Db, s: Session): boolean {
  return leftOutBy(db, s.project) !== null || !!db.prepare("SELECT 1 FROM exclusions WHERE kind = 'session' AND value = ?").get(s.id);
}

/** The repo a folder belongs to (its real path), or the folder itself outside a repo; `github:` refs stay as they are. */
function repoKey(project: string): string {
  return isAbsolute(project) ? realOr(projectOf(project).root ?? project) : project;
}

/** `child` is `dir` or inside it (both real paths). */
function within(child: string, dir: string): boolean {
  return child === dir || child.startsWith(dir.endsWith(sep) ? dir : dir + sep);
}

/** Answers "which left-out folder covers this project?" (null: none); see leftOutMatcher. */
export type LeftOut = (project: string) => string | null;

/**
 * Which folder left out (Sessions) covers a project: the folder itself, a folder it is inside (whatever is below a
 * left-out folder, git repos in it included), a folder of the same repo (a repo is left out whole, worktrees and folders
 * first used later included), and for a `github:owner/repo` ref, a left-out checkout of that repo (its review
 * comments). The exclusions are read and resolved once: build one per request, not per folder, and not before a wait.
 */
export function leftOutMatcher(db: Db): LeftOut {
  const values = (db.prepare("SELECT value FROM exclusions WHERE kind = 'project'").all() as { value: string }[]).map((r) => r.value);
  const exact = new Set(values);
  const folders = values.filter((v) => isAbsolute(v)).map((v) => ({ v, real: realOr(v), key: repoKey(v), github: projectOf(v).github }));
  const github = new Map(folders.filter((f) => f.github).map((f) => [`github:${f.github}`, f.v]));
  const seen = new Map<string, string | null>();
  return (project) => {
    const hit = seen.get(project);
    if (hit !== undefined) return hit;
    let by: string | null = exact.has(project) ? project : null;
    if (!by && project.toLowerCase().startsWith('github:')) by = github.get(project.toLowerCase()) ?? null;
    if (!by && isAbsolute(project) && folders.length) {
      const real = realOr(project);
      const key = repoKey(project);
      by = folders.find((f) => within(real, f.real) || f.key === key)?.v ?? null;
    }
    seen.set(project, by);
    return by;
  };
}

export const leftOutBy = (db: Db, project: string): string | null => leftOutMatcher(db)(project);

/** The repos left out (real paths of their roots): those named, and those of sessions' folders now left out. */
export function leftOutRoots(db: Db): Set<string> {
  const out = leftOutMatcher(db);
  const rows = db.prepare("SELECT value FROM exclusions WHERE kind = 'project'").all() as { value: string }[];
  const roots = new Set(rows.filter((r) => isAbsolute(r.value)).map((r) => repoKey(r.value)));
  for (const p of db.prepare('SELECT DISTINCT project FROM sessions').all() as { project: string }[])
    if (isAbsolute(p.project) && out(p.project)) roots.add(repoKey(p.project));
  return roots;
}

/**
 * Leaves a project (its whole repo, every folder inside it, its GitHub review comments) or a session out: what was
 * said there is forgotten, from pending suggestions and from the quotes behind accepted rules too (forgetEvidence);
 * the rules themselves stay.
 */
export function addExclusion(db: Db, kind: 'project' | 'session', value: string): void {
  db.prepare('INSERT OR IGNORE INTO exclusions (kind, value) VALUES (?, ?)').run(kind, value);
  let ids: string[];
  if (kind === 'project') {
    const out = leftOutMatcher(db);
    const projects = (db.prepare('SELECT DISTINCT project FROM evidence').all() as { project: string }[]).map((r) => r.project).filter((p) => out(p));
    ids = projects.flatMap((p) => (db.prepare('SELECT id FROM evidence WHERE project = ?').all(p) as { id: string }[]).map((r) => r.id));
  } else ids = (db.prepare('SELECT id FROM evidence WHERE session_id = ?').all(value) as { id: string }[]).map((r) => r.id);
  forgetEvidence(db, ids);
}

/**
 * Adds a project back, with whatever kept it out: its own entry, its repo's other folders, and a left-out folder it
 * is inside (which comes back whole: Sessions says so before). Sessions now learned from again are read again.
 */
export function removeExclusion(db: Db, kind: 'project' | 'session', value: string): void {
  if (kind === 'project') {
    // What is left out now, before anything is removed: those that come back are read again below.
    const before = leftOutMatcher(db);
    const projects = (db.prepare('SELECT DISTINCT project FROM sessions').all() as { project: string }[]).map((r) => r.project);
    const wasOut = projects.filter((p) => before(p));
    db.prepare("DELETE FROM exclusions WHERE kind = 'project' AND value = ?").run(value);
    for (let by = leftOutBy(db, value); by; by = leftOutBy(db, value)) db.prepare("DELETE FROM exclusions WHERE kind = 'project' AND value = ?").run(by);
    const after = leftOutMatcher(db);
    // The next scan re-reads their sessions because their recorded state is cleared here.
    for (const p of wasOut) if (!after(p)) db.prepare('DELETE FROM files WHERE path IN (SELECT file FROM sessions WHERE project = ?)').run(p);
    db.prepare('DELETE FROM files WHERE path IN (SELECT file FROM sessions WHERE project = ?)').run(value);
    // A repository's review comments: its pull requests are read again, not skipped as unchanged.
    const gh = value.toLowerCase().startsWith('github:') ? value.slice(7) : isAbsolute(value) ? projectOf(value).github : undefined;
    if (gh) db.prepare("DELETE FROM settings WHERE key LIKE ? ESCAPE '\\'").run(`${GH_PR}${likeEscape(gh)}#%`);
  } else {
    db.prepare("DELETE FROM exclusions WHERE kind = 'session' AND value = ?").run(value);
    db.prepare('DELETE FROM files WHERE path IN (SELECT file FROM sessions WHERE id = ?)').run(value);
  }
}

export function listExclusions(db: Db): { kind: 'project' | 'session'; value: string }[] {
  return db.prepare('SELECT kind, value FROM exclusions ORDER BY kind, value').all() as never;
}

/**
 * The end of a text, marked with a leading … when cut (batch.ts tells a stored end from an older stored start by it).
 * A cut inside a word moves to the next space, so the end never starts with half a word.
 */
export function tail(s: string, n: number): string {
  if (s.length <= n) return s;
  let end = s.slice(-n);
  if (!/\s/.test(s[s.length - n - 1]) && /\s/.test(end)) end = end.replace(/^\S+/, '');
  return `…${end.trimStart()}`;
}

/**
 * Stores a session's typed prompts. For a source whose files take messages back (Source.takesBack), prompts stored
 * from this same file that it no longer has are forgotten, with the quotes they gave rules and suggestions.
 */
function storeSession(db: Db, s: Session, since: string | undefined, takesBack: boolean, aw: AgentWritten | undefined): { posts: number; agentWritten: number } {
  // Kept whether or not the setting is on, so turning it on later knows these too.
  const post = db.prepare('INSERT OR IGNORE INTO agent_posts (text, ts) VALUES (?, ?)');
  let posts = 0;
  // Redacted like everything stored: a token on a command line is not kept.
  for (const p of s.posts ?? []) posts += Number(post.run(postKey(redact(p).text), s.endedAt || new Date().toISOString()).changes);
  let agentWritten = 0;
  db.prepare(
    `INSERT INTO sessions (id, agent, file, project, started_at, ended_at, title) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET file = excluded.file, project = excluded.project, ended_at = excluded.ended_at,
       title = COALESCE(excluded.title, sessions.title),
       -- A start never moves later on a re-read (a reader that dates a session by its file's time would).
       started_at = CASE WHEN sessions.started_at IS NULL OR sessions.started_at = '' OR excluded.started_at < sessions.started_at THEN excluded.started_at ELSE sessions.started_at END`,
  ).run(s.id, s.agent, s.file, s.project, s.startedAt, s.endedAt, s.title ?? null);
  const ins = db.prepare(
    `INSERT OR IGNORE INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, files)
     VALUES (?, 'prompt', ?, ?, ?, ?, ?, ?, ?, ?)`,
  );
  // A session file grows: edits after a prompt arrive later, so a re-read refreshes the files of prompts stored before.
  const setFiles = db.prepare('UPDATE evidence SET files = ? WHERE id = ? AND (files IS NULL OR files != ?)');
  let lastAssistant = '';
  const now = new Date().toISOString();
  for (const m of s.messages) {
    if (m.role === 'assistant') {
      lastAssistant = m.text;
      continue;
    }
    if (!m.isOriginal) continue;
    if (since && m.ts && m.ts < since) continue;
    if (aw && hasMarker(m.text, aw.markers)) {
      agentWritten++;
      continue;
    }
    const context = lastAssistant ? redact(tail(lastAssistant, CONTEXT_CHARS)).text : null;
    const files = JSON.stringify(m.files ?? []);
    ins.run(m.id, redact(m.text).text, s.project, m.ts, `${s.file}#${m.id}`, s.id, context, now, files);
    setFiles.run(files, m.id, files);
  }
  if (!takesBack) return { posts, agentWritten };
  const keep = new Set(s.messages.filter((m) => m.isOriginal).map((m) => m.id));
  const stored = db.prepare("SELECT id FROM evidence WHERE session_id = ? AND kind = 'prompt' AND substr(ref, 1, ?) = ?").all(s.id, s.file.length + 1, `${s.file}#`) as { id: string }[];
  const gone = stored.map((r) => r.id).filter((id) => !keep.has(id));
  if (gone.length) forgetEvidence(db, gone);
  return { posts, agentWritten };
}

export async function scan(
  db: Db,
  opts: { sources: Source[]; since?: string; github?: { since: string; limit: number }; agentWritten?: AgentWritten },
): Promise<ScanResult> {
  const result: ScanResult = { newSessions: 0, skipped: 0, reviewComments: 0, agentWritten: 0 };
  const aw = opts.agentWritten;
  // A post from before the window can only match comments that are not read any more.
  if (opts.since) db.prepare('DELETE FROM agent_posts WHERE ts < ?').run(opts.since);
  let newPosts = 0;
  // Files are skipped once scanned; if the window now reaches further back, re-read them all.
  const effectiveSince = opts.since ?? '';
  const prevSince = getSetting(db, 'scanSince');
  // Pull requests read with the shorter window skipped older comments: they are read again too.
  if (prevSince !== undefined && effectiveSince < prevSince) rereadAll(db);
  if (prevSince === undefined || effectiveSince < prevSince)
    setSetting(db, 'scanSince', effectiveSince);
  // Titles are stored since they are read with the rest of a session (Claude Code's): sessions read before that are
  // read once more, by the scan, so the Sessions screen never has to open a transcript.
  if (getSetting(db, 'titlesRead') !== '1') {
    db.prepare("DELETE FROM files WHERE path IN (SELECT file FROM sessions WHERE agent = 'claude-code' AND title IS NULL)").run();
    setSetting(db, 'titlesRead', '1');
  }
  const getFile = db.prepare('SELECT mtime, size, resume FROM files WHERE path = ?');
  const putFile = db.prepare(
    `INSERT INTO files (path, mtime, size, scanned_at, resume) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(path) DO UPDATE SET mtime = excluded.mtime, size = excluded.size, scanned_at = excluded.scanned_at, resume = excluded.resume`,
  );
  for (const source of opts.sources) {
    for (const file of await source.files(source.home())) {
      let st;
      try {
        st = source.stat ? await source.stat(file) : await stat(file);
      } catch {
        continue;
      }
      const prev = getFile.get(file) as { mtime: number; size: number; resume: string | null } | undefined;
      if (prev && prev.mtime === st.mtimeMs && prev.size === st.size) continue;
      let session: Session;
      let resume: ResumeState | null = null;
      try {
        if (source.resume) {
          // A file that takes messages back is read whole: what it no longer has is forgotten (storeSession).
          ({ session, state: resume } = await source.resume(file, source.takesBack ? undefined : resumeFrom(prev, st)));
        } else session = await source.parse(file);
      } catch {
        result.skipped++; // unreadable or vanished: not recorded, so it is retried next scan
        continue;
      }
      const now = new Date().toISOString();
      // Asked after the file was read, not once per scan: a project left out while a long scan runs is out from then on.
      if (isLeftOut(db, session)) {
        result.skipped++;
        putFile.run(file, st.mtimeMs, st.size, now, null);
        continue;
      }
      try {
        const stored = tx(db, () => {
          const r = storeSession(db, session, opts.since, !!source.takesBack, aw);
          putFile.run(file, st.mtimeMs, st.size, now, resume ? JSON.stringify(resume) : null);
          return r;
        });
        newPosts += stored.posts;
        result.agentWritten += stored.agentWritten;
        result.newSessions++;
      } catch (e) {
        // Tried again next scan; the other agents' sessions are read all the same.
        result.skipped++;
        result.storeError ??= `${file}: ${(e as Error).message}`;
      }
    }
  }
  // An agent's post read now may be one of the review comments stored by an earlier scan.
  if (aw && newPosts) result.agentWritten += forgetAgentWritten(db, aw, { prompts: false });

  if (opts.github) {
    try {
      // Pull requests not updated since the last fetch are not asked about again.
      const seen = new Map(settingsLike(db, GH_PR).map((s) => [s.key.slice(GH_PR.length), s.value]));
      const posts = aw ? agentPosts(db) : [];
      const { comments, prs, skipped } = await fetchReviewComments({
        ...opts.github,
        seen,
        ...(aw ? { agentWritten: (c: { body: string; app?: string | null }) => commentIsAgents(c, aw, posts) } : {}),
      });
      result.agentWritten += skipped.length;
      // Read again after the setting was turned on: one stored before (a GitHub App's, which only GitHub knows) goes.
      const stored = skipped.filter((id) => db.prepare('SELECT 1 FROM evidence WHERE id = ?').get(id));
      if (stored.length) forgetEvidence(db, stored);
      const ins = db.prepare(
        `INSERT OR IGNORE INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, files)
         VALUES (?, 'review-comment', ?, ?, ?, ?, NULL, ?, ?, ?)`,
      );
      const now = new Date().toISOString();
      const out = leftOutMatcher(db); // after the fetch, as above
      tx(db, () => {
        for (const c of comments) {
          if (out(c.project) !== null) continue;
          const context = c.context ? redact(tail(c.context, CONTEXT_CHARS)).text : null;
          const r = ins.run(c.id, redact(c.text).text, c.project, c.ts, c.ref, context, now, c.files?.length ? JSON.stringify(c.files) : null);
          if (Number(r.changes) > 0) result.reviewComments++;
        }
        for (const p of prs) setSetting(db, GH_PR + p.key, p.updatedAt);
      });
    } catch (e) {
      result.githubError =
        e instanceof GhAuthError ? e.message
        : (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'GitHub CLI not installed, so review comments were not read'
        : `GitHub fetch failed: ${(e as Error).message}`;
    }
  }
  return result;
}

/** Every session file and pull request is read again at the next scan (what is stored stays; nothing is added twice). */
export function rereadAll(db: Db): void {
  db.prepare('DELETE FROM files').run();
  db.prepare("DELETE FROM settings WHERE key LIKE 'gh-pr:%'").run();
}

/** Settings key prefix: a pull request's updatedAt when its review comments were last read (`gh-pr:<repo>#<number>`). */
const GH_PR = 'gh-pr:';

/**
 * Where to resume an append-only file: from the saved state when the file only grew since it was read. A file that
 * shrank or whose time went back was rewritten, so it is read whole.
 */
function resumeFrom(prev: { mtime: number; size: number; resume: string | null } | undefined, st: { mtimeMs: number; size: number }): ResumeState | undefined {
  if (!prev?.resume || st.size < prev.size || st.mtimeMs < prev.mtime) return undefined;
  try {
    const r = JSON.parse(prev.resume) as ResumeState;
    return typeof r?.offset === 'number' && r.offset <= st.size ? r : undefined;
  } catch {
    return undefined;
  }
}
