/**
 * A small glob matcher for rule path patterns (Rule.paths): `**` spans folders, `*` and `?` stay within one, `{a,b}`
 * picks one of several, `[…]` one character of a set. Paths are project-relative with `/` separators. (Node's own
 * path.matchesGlob still prints an "experimental" warning.)
 */
const cache = new Map<string, RegExp>();

function toRegExp(glob: string): RegExp {
  let re = '';
  let braces = 0;
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '[') {
      const end = glob.indexOf(']', i + 1);
      if (end < 0) re += '\\[';
      else {
        const set = glob.slice(i + 1, end).replace(/\\/g, '\\\\');
        re += set.startsWith('!') ? `[^/${set.slice(1)}]` : `[${set}]`;
        i = end;
      }
    } else if (c === '{') {
      braces++;
      re += '(?:';
    } else if (c === '}' && braces) {
      braces--;
      re += ')';
    } else if (c === ',' && braces) re += '|';
    else re += c.replace(/[.+^$()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

/** A matcher for one pattern. */
export function globMatcher(glob: string): (path: string) => boolean {
  let re = cache.get(glob);
  if (!re) {
    try {
      re = toRegExp(glob);
    } catch {
      re = /(?!)/; // a broken pattern (an unclosed brace, a reversed range) matches nothing
    }
    cache.set(glob, re);
  }
  return (path) => re!.test(path);
}

/** Whether a path matches any of the patterns. */
export function matchesAny(path: string, globs: readonly string[]): boolean {
  return globs.some((g) => globMatcher(g)(path));
}
