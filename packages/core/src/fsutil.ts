/**
 * Small file-system helpers shared by repo traits, folders and apply. Each one
 * reads a path only when that cannot wait on a macOS folder prompt (folders.ts); until then the path reads as missing.
 * isSymlink is the exception: apply's symlink check must never guess, and apply waits for the folders first.
 */
import { folderReady } from './folders.js';
import { randomBytes } from 'node:crypto';
import { chmodSync, cpSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, unlinkSync, writeFileSync, type Dirent } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

/** Build and vendor folders no project walk looks into. */
const SKIP_DIRS = new Set(['node_modules', '.git', 'Pods', 'build', 'dist', '.gradle', 'DerivedData', '.build']);

/** Most directory entries one walk looks at, so a huge folder (or a home directory) cannot block the daemon. */
const MAX_WALK_ENTRIES = 5000;

/** Android gradle build files (app id, version name). */
export const GRADLE = /(^|\/)build\.gradle(\.kts)?$/;

/** Entry names of a folder without build/vendor dirs ([] when unreadable). */
export function listDir(dir: string): string[] {
  if (!folderReady(dir)) return [];
  try {
    return readdirSync(dir).filter((n) => !SKIP_DIRS.has(n));
  } catch {
    return [];
  }
}
/** listDir with what each entry is, by name. */
function entries(dir: string): Dirent[] {
  if (!folderReady(dir)) return [];
  try {
    return readdirSync(dir, { withFileTypes: true }).filter((e) => !SKIP_DIRS.has(e.name)).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  } catch {
    return [];
  }
}
/** True for an existing folder (symlinks followed). */
export const isDir = (p: string): boolean => {
  if (!folderReady(p)) return false;
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
};

/**
 * Relative file paths up to `depth` levels below `root`, skipping build/vendor dirs. Breadth first and bounded to
 * MAX_WALK_ENTRIES entries, so the top of the project is always seen.
 */
export function walkFiles(root: string, depth: number): string[] {
  const out: string[] = [];
  let seen = 0;
  let level: string[] = [''];
  for (let d = 0; d <= depth && level.length; d++) {
    const next: string[] = [];
    for (const dir of level) {
      for (const e of entries(join(root, dir))) {
        if (++seen > MAX_WALK_ENTRIES) return out;
        const rel = dir ? `${dir}/${e.name}` : e.name;
        // The listing says what each entry is; only a link has to be looked up.
        if (e.isDirectory() || (e.isSymbolicLink() && isDir(join(root, rel)))) {
          if (d < depth) next.push(rel);
        } else out.push(rel);
      }
    }
    level = next;
  }
  return out;
}

/**
 * A file's text, or undefined when it cannot be read. With `noFollow`, only a regular file is read (a symlink is
 * refused without being followed).
 */
export function readTextSafe(p: string, o: { noFollow?: boolean } = {}): string | undefined {
  if (!folderReady(p)) return undefined;
  try {
    if (o.noFollow && !lstatSync(p).isFile()) return undefined;
    return readFileSync(p, 'utf8');
  } catch {
    return undefined;
  }
}

/** realpath, or the path itself when it does not exist. */
/**
 * realpath, as the system spells the path: on Windows the native one, which also expands 8.3 short names
 * (C:\Users\RUNNER~1 → C:\Users\runneradmin), so one folder never counts as two. Elsewhere the JS one, as before.
 */
export const realpath = (p: string): string => (process.platform === 'win32' ? realpathSync.native(p) : realpathSync(p));

export function realOr(p: string): string {
  if (!folderReady(p)) return p;
  try {
    return realpath(p);
  } catch {
    return p;
  }
}

/**
 * True when `p` is strictly below `dir` (both already resolved with realpath): `dir` itself is excluded, and so is any
 * path whose relative form starts with `..` (or is absolute: another drive on Windows).
 */
export function isInside(dir: string, p: string): boolean {
  const r = relative(dir, p);
  return !!r && !r.startsWith('..') && !isAbsolute(r);
}

/** True for a symbolic link (dangling ones included); false when `p` does not exist. */
export function isSymlink(p: string): boolean {
  try {
    return lstatSync(p).isSymbolicLink();
  } catch {
    return false;
  }
}

/** Where a write to `p` lands: a symlink (a dotfile manager's) is followed so the link itself stays. */
function writeTarget(p: string): string {
  let at = p;
  for (let i = 0; i < 40; i++) {
    try {
      if (!lstatSync(at).isSymbolicLink()) return at;
    } catch {
      return at;
    }
    try {
      return realpath(at);
    } catch {
      at = resolve(dirname(at), readlinkSync(at)); // dangling: write where it points
    }
  }
  return at;
}

/**
 * Writes `data` to `p` all at once: a temporary file in the same folder, renamed over it, so a reader or a crash never
 * sees half a file. Through a symlink the real file is replaced (the link stays); an existing file keeps its mode.
 */
export function writeFileAtomic(p: string, data: string): void {
  const target = writeTarget(p);
  let mode: number | undefined;
  try {
    mode = statSync(target).mode & 0o7777;
  } catch {
    /* new file: default mode */
  }
  const tmp = join(dirname(target), `.${basename(target)}.${randomBytes(6).toString('hex')}.jlm-tmp`);
  try {
    writeFileSync(tmp, data, { flag: 'wx' });
    if (mode !== undefined) chmodSync(tmp, mode);
    renameSync(tmp, target);
  } catch (e) {
    try {
      unlinkSync(tmp);
    } catch {
      /* never made, or already renamed */
    }
    throw e;
  }
}

/** Moves a file or folder, also to another disk (a skills folder can be a link to one). */
export function movePath(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true });
  try {
    renameSync(from, to);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EXDEV') throw e;
    cpSync(from, to, { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
    rmSync(from, { recursive: true, force: true });
  }
}
