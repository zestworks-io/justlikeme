import { projectOf } from '../projects.js';
import { hasAny, knownTraitsOf, TRAIT_IDS } from '../traits.js';
import { SCOPE_RE } from '../types.js';

export type ParsedScope = { kind: 'global' } | { kind: 'has'; traits: string[] } | { kind: 'project'; refs: string[] };

/** A stored scope, read. Anything unknown counts as global. */
export function parseScope(scope: string): ParsedScope {
  const m = /^has:(.+)$/.exec(scope);
  if (m) return { kind: 'has', traits: m[1]!.split(',').filter(Boolean) };
  if (scope.startsWith('project:')) return { kind: 'project', refs: scope.slice('project:'.length).split('|').filter(Boolean) };
  return { kind: 'global' };
}

export function formatScope(p: ParsedScope): string {
  if (p.kind === 'has') return `has:${[...new Set(p.traits)].join(',')}`;
  if (p.kind === 'project') return `project:${[...new Set(p.refs)].join('|')}`;
  return 'global';
}

/** The shape is right and every trait is one JustLikeMe knows. */
export function validScope(scope: string): boolean {
  if (!SCOPE_RE.test(scope)) return false;
  const p = parseScope(scope);
  return p.kind !== 'has' || p.traits.every((t) => TRAIT_IDS.includes(t));
}

/**
 * Whether a rule with this scope reaches an agent working in `project` (a session's folder, or `github:owner/repo`):
 * global everywhere; `has:` in repos with one of the traits; `project:` in the same repo (any subfolder or worktree,
 * or its GitHub name), as apply writes them.
 */
export function appliesTo(scope: string, project: string): boolean {
  const p = parseScope(scope);
  if (p.kind === 'global') return true;
  const at = projectOf(project);
  if (p.kind === 'has') return !!at.root && hasAny(knownTraitsOf(at.root), p.traits);
  return p.refs.some((ref) => {
    const want = projectOf(ref);
    return (!!want.root && want.root === at.root) || (!!want.github && want.github === at.github);
  });
}

/** Most patterns one rule may carry. */
export const MAX_PATHS = 5;

/**
 * Path patterns a rule may be limited to: 1–MAX_PATHS project-relative globs with `/` separators. No leading `/`, no
 * `..` segment, no `\\`, no `,` or whitespace (the playbook id comment lists them comma-separated).
 */
export function validPaths(paths: unknown): paths is string[] {
  if (!Array.isArray(paths) || !paths.length || paths.length > MAX_PATHS) return false;
  return paths.every((p) => typeof p === 'string' && p.length > 0 && p.length <= 200 && !/[\s,\\]/.test(p) && !p.startsWith('/') && !p.split('/').includes('..'));
}

/** Trimmed, deduped and sorted, so equal sets compare equal; none means no limit. */
export function normalizePaths(paths: readonly string[] | undefined | null): string[] | undefined {
  const out = [...new Set((paths ?? []).map((p) => p.trim()).filter(Boolean))].sort();
  return out.length ? out : undefined;
}

/** The part of a pattern before its first wildcard: the folder it is surely inside. */
const literalPrefix = (p: string) => {
  const i = p.search(/[*?[{]/);
  return i === -1 ? p : p.slice(0, i);
};

/**
 * Whether two rules' path limits can meet the same file. A cheap, generous test: no limit meets everything, and two
 * patterns meet unless their fixed folders differ (`packages/ui/` and `packages/core/` patterns do not meet; a pattern
 * starting with a wildcard meets anything).
 */
export function pathsOverlap(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (!a?.length || !b?.length) return true;
  return a.some((x) => b.some((y) => {
    const px = literalPrefix(x);
    const py = literalPrefix(y);
    return px.startsWith(py) || py.startsWith(px);
  }));
}

/** The platform a testing domain is about (`testing-mobile` → `mobile`), if it is one. */
const testingPlatform = (domain: string): string | undefined => (domain.startsWith('testing-') ? domain.slice('testing-'.length) : undefined);

/**
 * A scope that only repeats its testing domain's platform (`testing-web` + `has:web`, `testing-mobile` + `has:mobile`):
 * it means the same as global, as does `has:ios,android` there. `testing-mobile` + `has:ios` is not: it keeps a rule to iOS.
 */
export function redundantScope(domain: string, scope: string): boolean {
  const p = parseScope(scope);
  const t = testingPlatform(domain);
  if (!t || p.kind !== 'has') return false;
  if (t !== 'mobile') return p.traits.every((x) => x === t);
  // Traits are any-of: mobile, or iOS and Android together, cover every mobile project.
  const xs = new Set(p.traits);
  return [...xs].every((x) => x === 'mobile' || x === 'ios' || x === 'android') && (xs.has('mobile') || (xs.has('ios') && xs.has('android')));
}
