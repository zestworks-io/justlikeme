/**
 * macOS folder privacy. The first read inside Desktop, Documents, Downloads, iCloud Drive or another volume makes
 * macOS ask the user ("JustLikeMe would like to access files in your Documents folder"), and the file call waits
 * until they answer. A sync call waiting there would freeze the whole daemon behind the dialog, so every sync read of
 * a project folder checks `folderReady` first: the first touch of a protected folder starts one async probe (a libuv
 * thread waits on the dialog, not the event loop) and, until the user answers, the folder reads as missing. Once
 * answered, reads there never wait again (allowed: they work; denied: they fail at once).
 *
 * Work that must see the real files (learning, apply, the scope migration) awaits
 * `foldersSettled` instead of reading a half-visible project. Results computed while a folder was skipped are not
 * cached (see `folderSkips`).
 */
import { execFile } from 'node:child_process';
import { readdir } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, sep } from 'node:path';
import { CoreError } from './errors.js';

export type FolderState = 'asking' | 'allowed' | 'denied';

const PROTECTED = ['Desktop', 'Documents', 'Downloads', 'Library/Mobile Documents'];

const states = new Map<string, FolderState>();
const listeners = new Set<() => void>();
let skips = 0;
let probeFn: (dir: string) => Promise<unknown> = (dir) => readdir(dir);
let platform: string = process.platform;
let home = homedir();
let openFn: (url: string) => void = (url) => void execFile('open', [url], () => {});

/** The protected folder `p` is in (or is), or undefined: only on macOS. */
export function protectedFolderOf(p: string): string | undefined {
  if (platform !== 'darwin' || !isAbsolute(p)) return undefined;
  for (const d of PROTECTED) {
    const root = join(home, d);
    if (p === root || p.startsWith(root + sep)) return root;
  }
  return /^\/Volumes\/[^/]+/.exec(p)?.[0];
}

/**
 * True when a sync read of `p` cannot wait on a macOS prompt. False while macOS is asking about its folder (the probe
 * starts on the first call): the caller treats `p` as unreadable.
 */
export function folderReady(p: string): boolean {
  const root = protectedFolderOf(p);
  if (!root) return true;
  const s = states.get(root) ?? probe(root);
  if (s !== 'asking') return true;
  skips++;
  return false;
}

/** Bumped each time a read was skipped; a cache compares it before and after so it never keeps a partial result. */
export const folderSkips = (): number => skips;

function probe(root: string): FolderState {
  states.set(root, 'asking');
  probeFn(root).then(
    () => settle(root, 'allowed'),
    (e: NodeJS.ErrnoException) => settle(root, e?.code === 'EPERM' || e?.code === 'EACCES' ? 'denied' : 'allowed'),
  );
  return 'asking';
}

function settle(root: string, s: FolderState): void {
  const was = states.get(root);
  states.set(root, s);
  if (was !== s) for (const l of [...listeners]) l();
}

/** Called whenever a folder's state changes (macOS answered, or access was turned on in System Settings). */
export function onFolderChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/**
 * Settles once macOS has an answer for every protected folder `paths` are in (probing the ones not seen yet) and for
 * every folder already being asked about. With `timeoutMs`, gives up waiting after that long.
 */
export function foldersSettled(paths: readonly string[] = [], timeoutMs?: number): Promise<void> {
  for (const p of paths) {
    const root = protectedFolderOf(p);
    if (root && !states.has(root)) probe(root);
  }
  if (![...states.values()].includes('asking')) return Promise.resolve();
  return new Promise((resolve) => {
    let timer: NodeJS.Timeout | undefined;
    const done = () => {
      if ([...states.values()].includes('asking')) return;
      off();
      if (timer) clearTimeout(timer);
      resolve();
    };
    const off = onFolderChange(done);
    if (timeoutMs !== undefined)
      timer = setTimeout(() => {
        off();
        resolve();
      }, timeoutMs);
  });
}

/**
 * For a request that reads projects: waits up to `ms` for macOS to answer about their folders, then throws a 409 that
 * tells the user to answer the dialog when it is still asking (the request fails instead of hanging).
 */
export async function needFolders(paths: readonly string[], ms = 5_000): Promise<void> {
  await foldersSettled(paths, ms);
  const asking = paths.find((p) => !folderReady(p));
  if (asking) throw askingError(asking);
}

/** The 409 for a path whose folder macOS is still asking about. */
function askingError(path: string): CoreError {
  const folder = protectedFolderOf(path) ?? path;
  return new CoreError(409, `macOS is asking whether JustLikeMe may open ${folder}. Click Allow in that dialog, then try again.`);
}

/**
 * Folders macOS is asking about or was refused, for the app to explain. A refused folder is probed again (that never
 * prompts), so turning access on in System Settings shows up without a restart.
 */
export function folderAccess(): { folder: string; state: Exclude<FolderState, 'allowed'> }[] {
  const out: { folder: string; state: Exclude<FolderState, 'allowed'> }[] = [];
  for (const [folder, s] of states) {
    if (s === 'allowed') continue;
    if (s === 'denied') probeFn(folder).then(() => settle(folder, 'allowed'), () => {});
    out.push({ folder, state: s });
  }
  return out;
}

/** System Settings at Privacy & Security → Files & Folders. A fixed URL: the request chooses nothing. */
export const FILES_AND_FOLDERS_URL = 'x-apple.systempreferences:com.apple.preference.security?Privacy_FilesAndFolders';

/**
 * Opens System Settings where the user turns folder access on (macOS only). The release app is not signed by Apple, so
 * macOS ties that access to the exact build and may ask again, or need the switch turned off and on, after an update.
 */
export function openFolderSettings(): { opened: boolean } {
  if (platform !== 'darwin') return { opened: false };
  openFn(FILES_AND_FOLDERS_URL);
  return { opened: true };
}

/** Tests: a fake platform/home/probe/opener, and a clean slate. */
export function setFolderEnv(o: { platform?: string; home?: string; probe?: (dir: string) => Promise<unknown>; open?: (url: string) => void } = {}): void {
  platform = o.platform ?? process.platform;
  home = o.home ?? homedir();
  probeFn = o.probe ?? ((dir) => readdir(dir));
  openFn = o.open ?? ((url) => void execFile('open', [url], () => {}));
  states.clear();
  skips = 0;
}
