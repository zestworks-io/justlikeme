/**
 * `jlm uninstall`: takes out everything apply wrote (blocks, rule and project files, skill links, ignore lines), as
 * recorded in the apply manifests plus the current plan's targets, but only where JustLikeMe's markers are still there;
 * turns off opening at login; and deletes JustLikeMe's own folder unless asked to keep it, or a skill of the user's that
 * Replace set aside is still in it.
 */
import { existsSync, readdirSync, rmdirSync, rmSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, parse, resolve } from 'node:path';
import { isInside, isSymlink, realOr, writeFileAtomic } from '../fsutil.js';
import { JLM_MARKER, jlmHome } from '../paths.js';
import { AGENTS } from '../agents/index.js';
import {
  addedLines, legacySkillsDirOf, MOVED, ourSkill, readExact, readManifests, readOrNull, removeFile, removePath, restoreSkill, skillsDirOf, skillUnlinks, unsafeNow,
  type ApplyChange,
} from './apply.js';
import { removeBlock, END, START } from './blocks.js';
import { withApplyLock } from './lock.js';
import { OURS } from './pathrules.js';

export interface UninstallResult {
  removed: { target: string; what: string }[];
  /** Things of ours that stay, and why (the user changed them, or they cannot be removed from here). */
  left: { target: string; reason: string }[];
  /** The login item removed, or what to do by hand. */
  autostart: { removed?: string; instructions?: string };
  data: { path: string; deleted: boolean };
}

type Kind = ApplyChange['kind'];
interface Target {
  kind: Kind;
  /** The first apply that wrote it created it: emptied of our part, it is deleted. */
  created: boolean;
  /** For ignore files: the lines applies added. */
  lines: Set<string>;
  /** Folders of the user's that our skill replaced (manifest `moved:…`), oldest first: put back. */
  moved: string[];
}

/**
 * The desktop app's login item: tauri-plugin-autostart 2 names it after the product (tauri.conf.json productName), and
 * auto-launch 0.6 writes `~/Library/LaunchAgents/<name>.plist` (MacosLauncher::LaunchAgent, Label <name>) or
 * `~/.config/autostart/<name>.desktop`.
 */
const APP_NAME = 'JustLikeMe';

type Env = Record<string, string | undefined>;

/** Turns off opening JustLikeMe at login, where that is a file; otherwise says how. */
export function disableAutostart(o: { platform?: NodeJS.Platform; env?: Env } = {}): UninstallResult['autostart'] {
  const platform = o.platform ?? process.platform;
  const env = o.env ?? process.env;
  const home = env.HOME || homedir();
  const file =
    platform === 'darwin' ? join(home, 'Library', 'LaunchAgents', `${APP_NAME}.plist`)
      // auto-launch writes ~/.config/autostart whatever XDG_CONFIG_HOME says.
      : platform === 'linux' ? join(home, '.config', 'autostart', `${APP_NAME}.desktop`)
        : null;
  if (!file)
    return platform === 'win32'
      ? { instructions: `Turn off Settings → "Open JustLikeMe when I log in" in the app, or remove "${APP_NAME}" from Task Manager → Startup apps.` }
      : {};
  const text = readOrNull(file);
  if (text === null) return {};
  // Only the app's own entry: it names the app.
  if (!text.includes(APP_NAME)) return { instructions: `${file} does not look like JustLikeMe's; left alone.` };
  rmSync(file, { force: true });
  return { removed: file };
}

/**
 * Whether `dir` is JustLikeMe's own data folder, so `jlm uninstall` may delete it (JLM_HOME can point anywhere). Decided
 * before anything (the lock, the database) makes files in it. Ours: it has the marker made with it, or, from before the
 * marker, the database together with the settings or the service file. Never the home folder, a folder holding it, a
 * drive's root, or an agent's home (or a folder holding one). Null when missing.
 */
export function isDataFolder(dir: string, env: Env = process.env): boolean | null {
  if (!existsSync(dir)) return null;
  const abs = realOr(resolve(dir));
  if (abs === parse(abs).root || !statSync(abs).isDirectory()) return false;
  const homes = [env.HOME || homedir(), homedir(), ...AGENTS.map((a) => a.home())].map((h) => realOr(resolve(h)));
  if (homes.some((h) => h === abs || isInside(abs, h))) return false;
  const names = new Set(readdirSync(abs));
  return names.has(JLM_MARKER) || (names.has('jlm.db') && (names.has('config.json') || names.has('daemon.json')));
}

/** Every file apply wrote, from the manifests (oldest first), then the current plan's. */
function collect(planned: readonly ApplyChange[]): Map<string, Target> {
  const out = new Map<string, Target>();
  const note = (target: string, kind: Kind, created: boolean) => {
    const k: Kind = kind === 'skill-copy' || kind === 'skill-unlink' ? 'skill-link' : kind;
    const t = out.get(target) ?? { kind: k, created, lines: new Set<string>(), moved: [] };
    out.set(target, t);
    return t;
  };
  for (const m of readManifests())
    for (const e of m.entries) {
      const t = note(e.target, e.kind, e.before === null);
      if (e.before?.startsWith(MOVED)) t.moved.push(e.before);
      if (e.kind === 'gitignore') for (const l of addedLines(e)) t.lines.add(l);
    }
  // Planned targets may hold our marker from an apply whose manifest is gone. Ignore lines are only planned while missing.
  for (const c of planned) if (!c.error && c.kind !== 'gitignore' && c.kind !== 'file') note(c.target, c.kind, false);
  return out;
}

/** `target`, or while something is there, a name beside it that is free. */
function freeName(target: string): string {
  let name = target;
  for (let i = 1; existsSync(name) || isSymlink(name); i++) name = `${target}-before-justlikeme${i > 1 ? `-${i}` : ''}`;
  return name;
}

/** Skill folders of the user's that Replace set aside and that are still nowhere but in the data folder. */
function setAside(data: string): string[] {
  const inside = (dir: string): string[] => {
    try {
      return readdirSync(dir).map((n) => join(dir, n));
    } catch (e) {
      if (['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return [];
      throw e; // there may be some: the data folder must stay
    }
  };
  return inside(join(data, 'apply')).flatMap((apply) => inside(join(apply, 'replaced'))).flatMap(inside).filter((f) => basename(f).startsWith('jlm-'));
}

/** Takes our part out of one target; what was done, or why it stays. */
function strip(target: string, t: Target): { removed?: string; left?: string } | null {
  if (t.kind === 'skill-link') {
    const ours = ourSkill(target);
    if (ours) removePath(target);
    // What it replaced is kept in the data folder, which goes: the newest back in its place, others (or when something
    // is there now) beside it, under a name nothing has.
    for (const moved of [...t.moved].reverse()) if (existsSync(moved.slice(MOVED.length))) restoreSkill(freeName(target), moved);
    if (ours) return { removed: 'skill' };
    return null; // gone, or a skill of the user's own by that name
  }
  if (t.kind === 'file') return null; // the skill source, in the data folder
  if (unsafeNow(t.kind, target)) return { left: 'symlink' };
  const now = readExact(target);
  if ('error' in now) return { left: now.error };
  const { text } = now;
  if (text === null) return null;
  if (t.kind === 'project-file' || t.kind === 'rule-file') {
    if (!text.includes(OURS)) return { left: 'edited: our marker is gone' };
    removeFile(target);
    return { removed: 'rule file' };
  }
  if (t.kind === 'gitignore') {
    const lines = text.split('\n');
    const kept = lines.filter((l) => !t.lines.has(l));
    if (kept.length === lines.length) return null;
    const rest = kept.join('\n');
    if (!rest.trim() && t.created) removeFile(target);
    else writeFileAtomic(target, rest);
    return { removed: 'ignore lines' };
  }
  // A block.
  if (!text.includes(START) && !text.includes(END)) return null;
  const r = removeBlock(text);
  if (!r.ok) return { left: r.reason };
  if (!r.text.trim() && t.created) removeFile(target);
  else writeFileAtomic(target, r.text);
  return { removed: 'rules section' };
}

/**
 * Removes what JustLikeMe wrote for the agents, turns off autostart and (unless `keepData`) deletes its data folder.
 * `planned`: the current plan (Core.applyPlan), so targets of an apply whose manifest is lost are found too. The
 * background service must not be running (it would apply again).
 */
export function uninstall(o: { planned?: readonly ApplyChange[]; keepData?: boolean; platform?: NodeJS.Platform; env?: Env } = {}): UninstallResult {
  const removed: UninstallResult['removed'] = [];
  const left: UninstallResult['left'] = [];
  const path = jlmHome();
  const ours = isDataFolder(path, o.env ?? process.env);
  // The lock makes an apply folder: in a folder that is not ours, it is taken out again.
  const hadApply = existsSync(join(path, 'apply'));
  withApplyLock(() => {
    const targets = collect(o.planned ?? []);
    // Our skills in every skills folder, recorded or not.
    for (const a of AGENTS) for (const dir of [skillsDirOf(a), legacySkillsDirOf(a)]) if (dir) for (const c of skillUnlinks(dir)) if (!targets.has(c.target)) targets.set(c.target, { kind: 'skill-link', created: false, lines: new Set(), moved: [] });
    for (const [target, t] of targets) {
      try {
        const r = strip(target, t);
        if (r?.removed) removed.push({ target, what: r.removed });
        else if (r?.left) left.push({ target, reason: r.left });
      } catch (e) {
        left.push({ target, reason: (e as Error).message });
      }
    }
  });
  const autostart = disableAutostart(o);
  let deleted = false;
  let kept: UninstallResult['left'];
  try {
    kept = setAside(path).map((target) => ({ target, reason: 'your own skill, which could not be put back: move it out, then uninstall again' }));
  } catch (e) {
    kept = [{ target: path, reason: `not deleted: ${(e as Error).message}` }];
  }
  if (o.keepData) left.push({ target: path, reason: 'kept (--keep-data)' });
  else if (ours === false) {
    left.push({ target: path, reason: 'not a JustLikeMe data folder: not deleted' });
    if (!hadApply)
      try {
        rmdirSync(join(path, 'apply'));
      } catch {
        /* not empty, or gone */
      }
  }
  // Never deleted while it holds the only copy of a folder of the user's.
  else if (kept.length) left.push(...kept);
  else if (existsSync(path)) {
    rmSync(path, { recursive: true, force: true });
    deleted = true;
  }
  return { removed, left, autostart, data: { path, deleted } };
}
