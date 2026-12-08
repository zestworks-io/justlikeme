/**
 * The files an agent edited around each message the user typed: what the user was reacting to, and what the agent did
 * after being told. Learning shows them to the model, which may suggest a path limit for the rule (Rule.paths).
 * Only paths are kept, never file contents.
 */
import { isAbsolute, posix, relative } from 'node:path';
import type { Message } from '../types.js';

/** At most this many files per message. */
const MAX_FILES = 20;

/** An edit the reader saw, after the first `at` messages of the session. */
export interface SeenEdit {
  at: number;
  path: string;
}

/** A path inside the project, relative and with `/` separators; undefined when it is outside it. */
export function projectRelative(path: string, project: string): string | undefined {
  const p = path.replaceAll('\\', '/');
  if (!isAbsolute(path) && !/^[A-Za-z]:\//.test(p)) {
    const n = posix.normalize(p);
    return n === '..' || n.startsWith('../') ? undefined : n.replace(/^\.\//, '');
  }
  if (!project) return undefined;
  const rel = relative(project, path).replaceAll('\\', '/');
  return !rel || rel.startsWith('../') || isAbsolute(rel) ? undefined : rel;
}

/**
 * Gives each user message the files edited between the previous user message and the next one. Paths outside
 * `project` are dropped; the rest are project-relative, deduped and sorted.
 */
export function attachEdits(messages: Message[], edits: readonly SeenEdit[], project: string): void {
  if (!edits.length) return;
  const users = messages.flatMap((m, i) => (m.role === 'user' ? [i] : []));
  users.forEach((i, k) => {
    const from = k ? users[k - 1] + 1 : 0;
    const to = k + 1 < users.length ? users[k + 1] : messages.length;
    const files = new Set<string>();
    for (const e of edits) {
      if (e.at < from || e.at > to) continue;
      const rel = projectRelative(e.path, project);
      if (rel) files.add(rel);
    }
    if (files.size) messages[i].files = [...files].sort().slice(0, MAX_FILES);
  });
}

/** Files named in an apply_patch body (`*** Update File: …`, `*** Add File: …`, `*** Delete File: …`). */
export function patchFiles(patch: string): string[] {
  return [...patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+)$/gm)].map((m) => m[1].trim());
}
