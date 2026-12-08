/**
 * What a "project" is: a git repository, identified by its root folder (the main checkout, so a worktree or a
 * subfolder resolves to the repo it belongs to) and its GitHub `owner/repo` when it has one. A folder outside git is
 * its own project. GitHub evidence (`github:owner/repo`) has no folder: it is the same project as any local
 * checkout of that repo.
 *
 * Read straight from `.git` (no `git` process), so it is cheap enough for the sync scope matcher; cached per input,
 * except while macOS is still asking for access to the folder (folders.ts): the answer then is only provisional.
 */
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { folderReady, folderSkips } from './folders.js';
import { realOr } from './fsutil.js';

/** owner/repo out of a GitHub remote URL (https or ssh). */
const REMOTE_RE = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i;

export interface ProjectId {
  /** The repo root (realpath), or the folder itself when it is not in git. Undefined for `github:` refs and names. */
  root?: string;
  /** `owner/repo`, lower-case. */
  github?: string;
}

const GITHUB_REF = /^github:([^/\s]+\/[^/\s]+)$/i;
const cache = new Map<string, ProjectId>();

/** Clears the cache (tests, or after a repo moved). */
export function clearProjectCache(): void {
  cache.clear();
}

/** The project a session folder, a `github:owner/repo` ref, or an `owner/repo` name belongs to. */
export function projectOf(ref: string): ProjectId {
  const hit = cache.get(ref);
  if (hit) return hit;
  const skips = folderSkips();
  const id = resolveRef(ref);
  if (folderSkips() === skips) cache.set(ref, id);
  return id;
}

function resolveRef(ref: string): ProjectId {
  const gh = GITHUB_REF.exec(ref);
  if (gh) return { github: gh[1]!.toLowerCase() };
  if (!isAbsolute(ref)) return /^[^/\s]+\/[^/\s]+$/.test(ref) ? { github: ref.toLowerCase() } : {};
  const start = realOr(resolve(ref));
  const home = realOr(homedir());
  for (let dir = start; ; dir = dirname(dir)) {
    // A dotfiles repo at ~ (or /) would swallow every folder below it.
    const repo = dir === home || dirname(dir) === dir ? undefined : repoAt(dir);
    if (repo) return repo;
    if (dirname(dir) === dir) return { root: start };
  }
}

/** The repo whose `.git` sits in `dir`, or undefined. */
function repoAt(dir: string): ProjectId | undefined {
  const dotGit = join(dir, '.git');
  if (!folderReady(dotGit)) return undefined;
  let st;
  try {
    st = lstatSync(dotGit);
  } catch {
    return undefined;
  }
  let common = dotGit;
  let root = dir;
  if (st.isFile()) {
    // A worktree or submodule: `.git` is a file pointing at its git dir.
    const m = /^gitdir:\s*(.+)$/m.exec(read(dotGit) ?? '');
    if (!m) return undefined;
    const gitDir = resolve(dir, m[1]!.trim());
    const commondir = read(join(gitDir, 'commondir'))?.trim();
    if (commondir) {
      // A linked worktree: the main checkout owns `<root>/.git`. A bare repo's worktree keeps its own folder.
      common = realOr(resolve(gitDir, commondir));
      if (basename(common) === '.git') root = dirname(common);
    } else common = gitDir; // a submodule is its own project
  } else if (!st.isDirectory()) return undefined;
  const github = remoteOf(read(join(common, 'config')) ?? '');
  return { root: realOr(root), ...(github ? { github } : {}) };
}

/** `owner/repo` of the GitHub remote in a git config: `origin` first, else the first GitHub remote. */
function remoteOf(config: string): string | undefined {
  let remote: string | undefined;
  const found: [string, string][] = [];
  for (const line of config.split('\n')) {
    const sec = /^\s*\[(.+)\]\s*$/.exec(line);
    if (sec) {
      remote = /^remote\s+"(.+)"$/.exec(sec[1]!)?.[1];
      continue;
    }
    const url = remote && /^\s*url\s*=\s*(.+?)\s*$/.exec(line)?.[1];
    const m = url ? REMOTE_RE.exec(url) : null;
    if (m) found.push([remote!, `${m[1]}/${m[2]}`.toLowerCase()]);
  }
  return (found.find(([n]) => n === 'origin') ?? found[0])?.[1];
}

function read(p: string): string | undefined {
  if (!folderReady(p)) return undefined;
  try {
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}

/** True when two refs are the same project: same repo root, or same GitHub repo. */
export function sameProject(a: string, b: string): boolean {
  if (a === b) return true;
  const x = projectOf(a);
  const y = projectOf(b);
  return (!!x.root && x.root === y.root) || (!!x.github && x.github === y.github);
}

/** One key per project, for counting distinct projects (GitHub repo when known, else the root, else the ref). */
export function projectKey(ref: string): string {
  const id = projectOf(ref);
  return id.github ? `github:${id.github}` : (id.root ?? ref);
}

/**
 * The ref a project scope stores: the repo root. A `github:` ref becomes the root of a known local checkout of that
 * repo (`known`: folders sessions ran in) so its rule can be written there; without one it stays as it was. A plain
 * name a user typed is kept.
 */
export function canonicalProject(ref: string, known: readonly string[] = []): string {
  const id = projectOf(ref);
  // Already the root (maybe through a symlink, like /var → /private/var): keep the path as written.
  if (id.root) return realOr(resolve(ref)) === id.root ? ref : id.root;
  if (id.github) {
    const local = known.find((k) => isAbsolute(k) && projectOf(k).github === id.github);
    const root = local && projectOf(local).root;
    if (root) return root;
  }
  return ref;
}
