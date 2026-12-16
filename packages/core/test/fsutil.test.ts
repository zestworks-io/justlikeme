import { describe, it, expect } from 'vitest';
import { chmodSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { isInside, isSymlink, walkFiles, writeFileAtomic } from '../src/fsutil.js';

describe('isInside', () => {
  const root = `${sep}a${sep}root`;
  it('is true only strictly below the folder (the folder itself is excluded)', () => {
    expect(isInside(root, join(root, 'f'))).toBe(true);
    expect(isInside(root, join(root, 'd', 'f'))).toBe(true);
    expect(isInside(root, root)).toBe(false);
    expect(isInside(root, root + sep)).toBe(false);
  });
  it('refuses siblings with a shared prefix, parents and traversal', () => {
    expect(isInside(root, `${root}-evil${sep}f`)).toBe(false);
    expect(isInside(root, `${sep}a`)).toBe(false);
    expect(isInside(root, join(root, '..', 'other'))).toBe(false);
    expect(isInside(root, `${sep}elsewhere`)).toBe(false);
  });
  it('matches the relative()-based check it replaced: a name starting with ".." is refused too', () => {
    expect(isInside(root, join(root, '..x'))).toBe(false);
  });
});

describe('isSymlink', () => {
  it('is true for links (dangling too), false for files and missing paths', () => {
    const d = mkdtempSync(join(tmpdir(), 'fsu-'));
    writeFileSync(join(d, 'f'), '');
    symlinkSync(join(d, 'f'), join(d, 'l'));
    symlinkSync(join(d, 'missing'), join(d, 'dangling'));
    expect(isSymlink(join(d, 'l'))).toBe(true);
    expect(isSymlink(join(d, 'dangling'))).toBe(true);
    expect(isSymlink(join(d, 'f'))).toBe(false);
    expect(isSymlink(join(d, 'nope'))).toBe(false);
  });
});

describe('writeFileAtomic', () => {
  it('replaces a file in one step, keeps its mode, and leaves no temporary file', () => {
    const d = mkdtempSync(join(tmpdir(), 'jlm-atomic-'));
    const f = join(d, 'f');
    writeFileSync(f, 'old');
    chmodSync(f, 0o640);
    writeFileAtomic(f, 'new');
    expect(readFileSync(f, 'utf8')).toBe('new');
    if (process.platform !== 'win32') expect(statSync(f).mode & 0o777).toBe(0o640); // Windows has no POSIX modes
    expect(readdirSync(d)).toEqual(['f']);
    writeFileAtomic(join(d, 'fresh'), 'x');
    expect(readFileSync(join(d, 'fresh'), 'utf8')).toBe('x');
  });

  it('writes through a symlink, even a dangling one, and keeps the link', () => {
    const d = mkdtempSync(join(tmpdir(), 'jlm-atomic-'));
    writeFileSync(join(d, 'real'), 'old');
    symlinkSync(join(d, 'real'), join(d, 'link'));
    writeFileAtomic(join(d, 'link'), 'new');
    expect(lstatSync(join(d, 'link')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(d, 'real'), 'utf8')).toBe('new');
    symlinkSync(join(d, 'later'), join(d, 'dangling'));
    writeFileAtomic(join(d, 'dangling'), 'made');
    expect(lstatSync(join(d, 'dangling')).isSymbolicLink()).toBe(true);
    expect(readFileSync(join(d, 'later'), 'utf8')).toBe('made');
  });
});

describe('walkFiles', () => {
  it('lists files by level and name, looks into linked folders, and skips build folders', () => {
    const d = mkdtempSync(join(tmpdir(), 'fsu-'));
    const away = mkdtempSync(join(tmpdir(), 'fsu-'));
    writeFileSync(join(away, 'x'), '');
    for (const dir of ['b/deep', 'node_modules']) mkdirSync(join(d, dir), { recursive: true });
    for (const f of ['z', 'a', 'b/y', 'b/deep/w', 'node_modules/n']) writeFileSync(join(d, f), '');
    symlinkSync(away, join(d, 'linked'));
    symlinkSync(join(d, 'gone'), join(d, 'dangling'));
    expect(walkFiles(d, 1)).toEqual(['a', 'dangling', 'z', 'b/y', 'linked/x']);
    expect(walkFiles(d, 2)).toContain('b/deep/w');
  });
});
