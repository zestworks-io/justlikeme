/**
 * For the "Only when working on" field (ScopePicker): how many files a rule's path patterns match in the projects its
 * scope reaches, and patterns suggested from the files the agent edited (evidence `files`).
 */
import { basename, extname } from 'node:path';
import { exec } from './exec.js';
import { matchesAny } from './glob.js';
import { appliesTo } from './playbooks/scope.js';

/** At most this many projects are counted. */
const MAX_PROJECTS = 10;
const TTL = 60_000;
const listed = new Map<string, { at: number; files: Promise<string[]> }>();

/** The files git tracks in a repo (cached a minute); none outside git. */
function tracked(root: string): Promise<string[]> {
  const hit = listed.get(root);
  if (hit && Date.now() - hit.at < TTL) return hit.files;
  const files = exec('git', ['-c', 'core.fsmonitor=false', '-C', root, 'ls-files', '-z'])
    .then((r) => (r.code === 0 ? r.stdout.split('\0').filter(Boolean) : []))
    .catch(() => []);
  listed.set(root, { at: Date.now(), files });
  return files;
}

export interface PathMatches {
  files: number;
  projects: { root: string; name: string; files: number }[];
}

/** Files matched in each of `roots` the scope reaches (first MAX_PROJECTS), most first. */
export async function matchPaths(o: { scope: string; paths: readonly string[]; roots: readonly string[] }): Promise<PathMatches> {
  const reached = o.roots.filter((r) => appliesTo(o.scope, r)).slice(0, MAX_PROJECTS);
  const projects = await Promise.all(reached.map(async (root) => ({ root, name: basename(root), files: (await tracked(root)).filter((f) => matchesAny(f, o.paths)).length })));
  const hits = projects.filter((p) => p.files > 0).sort((a, b) => b.files - a.files);
  return { files: hits.reduce((n, p) => n + p.files, 0), projects: hits };
}

const mostCommon = (xs: string[]): string | undefined => {
  const n = new Map<string, number>();
  for (const x of xs) n.set(x, (n.get(x) ?? 0) + 1);
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]?.[0];
};

/** A folder pattern (the most common top two folders) and a file-type pattern (the most common extension). */
export function suggestPaths(files: readonly string[]): string[] {
  const out: string[] = [];
  const dirs = files.map((f) => f.split('/').slice(0, -1)).filter((d) => d.length).map((d) => d.slice(0, 2).join('/'));
  const dir = mostCommon(dirs);
  if (dir) out.push(`${dir}/**`);
  const ext = mostCommon(files.map((f) => extname(f)).filter(Boolean));
  if (ext) out.push(`**/*${ext}`);
  return out;
}
