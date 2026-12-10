import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FILES_AND_FOLDERS_URL, folderAccess, folderReady, foldersSettled, needFolders, onFolderChange, openFolderSettings, protectedFolderOf, setFolderEnv } from '../src/folders.js';
import { isDir, listDir, readTextSafe, realOr } from '../src/fsutil.js';
import { clearProjectCache, projectOf } from '../src/projects.js';
import { clearTraitCache, traitsOf } from '../src/traits.js';
import { CoreError } from '../src/errors.js';

/** A probe macOS has not answered yet: resolve or reject it by folder. */
function pendingProbe() {
  const calls = new Map<string, { resolve: () => void; reject: (e: unknown) => void }>();
  const probe = (dir: string) => new Promise<void>((resolve, reject) => calls.set(dir, { resolve, reject }));
  const answer = async (dir: string, allow: boolean) => {
    const c = calls.get(dir)!;
    if (allow) c.resolve();
    else c.reject(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    await new Promise((r) => setImmediate(r));
  };
  return { probe, calls, answer };
}

let home: string;
beforeEach(() => {
  home = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-home-'))); // long names on Windows, as the real home
  clearProjectCache();
  clearTraitCache();
});
afterEach(() => {
  setFolderEnv();
  rmSync(home, { recursive: true, force: true });
});

describe('protectedFolderOf', () => {
  // Literal macOS paths: on Windows the host path functions (what the app uses) would spell them with backslashes.
  it.skipIf(process.platform === 'win32')('finds the macOS privacy folders and volumes, only on macOS', () => {
    setFolderEnv({ platform: 'darwin', home: '/Users/me' });
    expect(protectedFolderOf('/Users/me/Documents/app/src')).toBe('/Users/me/Documents');
    expect(protectedFolderOf('/Users/me/Desktop')).toBe('/Users/me/Desktop');
    expect(protectedFolderOf('/Users/me/Library/Mobile Documents/com~apple~CloudDocs/x')).toBe('/Users/me/Library/Mobile Documents');
    expect(protectedFolderOf('/Volumes/Work/repo')).toBe('/Volumes/Work');
    expect(protectedFolderOf('/Users/me/code/app')).toBeUndefined();
    expect(protectedFolderOf('/Users/me/DocumentsOld/app')).toBeUndefined();
    expect(protectedFolderOf('github:acme/shop')).toBeUndefined();
    setFolderEnv({ platform: 'linux', home: '/Users/me' });
    expect(protectedFolderOf('/Users/me/Documents/app')).toBeUndefined();
  });
});

describe('folder gate', () => {
  it('reads nothing in a folder macOS is asking about, then reads normally once allowed', async () => {
    const { probe, calls, answer } = pendingProbe();
    setFolderEnv({ platform: 'darwin', home, probe });
    const app = join(home, 'Documents', 'app');
    mkdirSync(app, { recursive: true });
    writeFileSync(join(app, 'a.txt'), 'hi');

    expect(readTextSafe(join(app, 'a.txt'))).toBeUndefined();
    expect(isDir(app)).toBe(false);
    expect(listDir(app)).toEqual([]);
    expect(realOr(app)).toBe(app);
    expect([...calls.keys()]).toEqual([join(home, 'Documents')]); // one probe for the folder
    expect(folderAccess()).toEqual([{ folder: join(home, 'Documents'), state: 'asking' }]);
    expect(readTextSafe(join(home, 'notes.txt'))).toBeUndefined(); // outside: read (and missing) as usual

    const changed: number[] = [];
    const off = onFolderChange(() => changed.push(1));
    await answer(join(home, 'Documents'), true);
    off();
    expect(changed).toHaveLength(1);
    expect(readTextSafe(join(app, 'a.txt'))).toBe('hi');
    expect(isDir(app)).toBe(true);
    expect(folderAccess()).toEqual([]);
  });

  it('a refused folder reads as missing without waiting, and is reported', async () => {
    const { probe, answer } = pendingProbe();
    setFolderEnv({ platform: 'darwin', home, probe });
    const p = join(home, 'Desktop', 'x');
    expect(folderReady(p)).toBe(false);
    await answer(join(home, 'Desktop'), false);
    expect(folderReady(p)).toBe(true); // reads fail fast now (EPERM)
    expect(folderAccess()).toEqual([{ folder: join(home, 'Desktop'), state: 'denied' }]);
  });

  it('foldersSettled waits for the answer; needFolders gives up with a 409 that says what to do', async () => {
    const { probe, answer } = pendingProbe();
    setFolderEnv({ platform: 'darwin', home, probe });
    const p = join(home, 'Downloads', 'proj');
    await expect(needFolders([p], 10)).rejects.toSatisfy((e: unknown) => e instanceof CoreError && e.status === 409 && /Click Allow/.test(e.message));
    let settled = false;
    const wait = foldersSettled([p]).then(() => (settled = true));
    await new Promise((r) => setImmediate(r));
    expect(settled).toBe(false);
    await answer(join(home, 'Downloads'), true);
    await wait;
    expect(settled).toBe(true);
    await expect(needFolders([p], 10)).resolves.toBeUndefined();
    await expect(foldersSettled([join(home, 'code')])).resolves.toBeUndefined(); // nothing to ask: at once
  });

  it('projectOf and traitsOf never cache what they saw while macOS was asking', async () => {
    const { probe, answer } = pendingProbe();
    setFolderEnv({ platform: 'darwin', home, probe });
    const repo = join(home, 'Documents', 'shop');
    mkdirSync(join(repo, '.git'), { recursive: true });
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, '.git', 'config'), '[remote "origin"]\n\turl = git@github.com:Acme/Shop.git\n');
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ dependencies: { next: '1', 'react-dom': '1' } }));

    expect(projectOf(join(repo, 'src'))).toEqual({ root: join(repo, 'src') });
    expect(traitsOf(repo)).toEqual([]);
    await answer(join(home, 'Documents'), true);
    expect(projectOf(join(repo, 'src'))).toEqual({ root: repo, github: 'acme/shop' });
    expect(traitsOf(repo)).toEqual(expect.arrayContaining(['nextjs', 'react', 'web', 'node']));
  });
});

describe('openFolderSettings', () => {
  it('opens Files & Folders in System Settings on macOS, and nothing elsewhere', () => {
    const opened: string[] = [];
    setFolderEnv({ platform: 'darwin', home, open: (u) => opened.push(u) });
    expect(openFolderSettings()).toEqual({ opened: true });
    expect(opened).toEqual([FILES_AND_FOLDERS_URL]);
    setFolderEnv({ platform: 'linux', home, open: (u) => opened.push(u) });
    expect(openFolderSettings()).toEqual({ opened: false });
    expect(opened).toHaveLength(1);
  });
});
