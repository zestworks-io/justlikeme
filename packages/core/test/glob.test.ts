import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { globMatcher } from '../src/glob.js';
import { matchPaths, suggestPaths } from '../src/pathmatch.js';
import { clearProjectCache } from '../src/projects.js';
import { clearTraitCache } from '../src/traits.js';
import { G, put } from './helpers/git.js';

describe('glob patterns', () => {
  const m = (p: string, f: string) => globMatcher(p)(f);
  it('** spans folders, * stays in one, ? is one character, {a,b} and [ab] choose', () => {
    expect(m('packages/ui/**', 'packages/ui/src/App.tsx')).toBe(true);
    expect(m('packages/ui/**', 'packages/core/x.ts')).toBe(false);
    expect(m('**/*.test.ts', 'a.test.ts')).toBe(true);
    expect(m('**/*.test.ts', 'src/deep/a.test.ts')).toBe(true);
    expect(m('src/*.ts', 'src/a/b.ts')).toBe(false);
    expect(m('src/?.ts', 'src/a.ts')).toBe(true);
    expect(m('src/**/*.{ts,tsx}', 'src/x/y.tsx')).toBe(true);
    expect(m('src/[ab].ts', 'src/c.ts')).toBe(false);
    expect(m('docs/a+b.md', 'docs/a+b.md')).toBe(true);
  });
});

describe('matching patterns in projects, and suggesting them', () => {
  let tmp: string;
  beforeEach(() => {
    clearProjectCache();
    clearTraitCache();
    tmp = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-glob-')));
  });
  afterEach(() => rmSync(tmp, { recursive: true, force: true }));

  it('counts tracked files a pattern matches in the projects a scope reaches', async () => {
    const app = join(tmp, 'app');
    for (const f of ['packages/ui/a.tsx', 'packages/ui/b.tsx', 'packages/core/c.ts', 'x.test.ts']) put(app, f, 'x');
    G(app, 'init', '-q');
    G(app, 'add', '.');
    const r = await matchPaths({ scope: 'global', paths: ['packages/ui/**', '**/*.test.ts'], roots: [app] });
    expect(r).toEqual({ files: 3, projects: [{ root: app, name: 'app', files: 3 }] });
    expect((await matchPaths({ scope: `project:${join(tmp, 'other')}`, paths: ['**'], roots: [app] })).files).toBe(0);
  });

  it('suggests a folder pattern and a file-type pattern from the files the agent edited', () => {
    expect(suggestPaths(['packages/ui/src/App.tsx', 'packages/ui/src/theme.tsx', 'packages/ui/index.ts'])).toEqual(['packages/ui/**', '**/*.tsx']);
    expect(suggestPaths(['README.md'])).toEqual(['**/*.md']);
    expect(suggestPaths([])).toEqual([]);
  });
});
