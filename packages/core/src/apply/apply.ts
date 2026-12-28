import { randomUUID } from 'node:crypto';
import {
  cpSync, existsSync, mkdirSync, readdirSync, readFileSync, readlinkSync, rmdirSync, rmSync, statSync, symlinkSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { isDir, isInside, isSymlink, movePath, realOr, realpath, writeFileAtomic } from '../fsutil.js';
import { CoreError } from '../errors.js';
import { exec } from '../exec.js';
import { claudeHome, jlmHome } from '../paths.js';
import { AGENTS, agentByKey, type AgentDescriptor, type AgentKey, type PathFormat } from '../agents/index.js';
import type { PlaybookDef } from '../playbooks/registry.js';
import type { PlaybookStore } from '../playbooks/store.js';
import type { DomainId, Rule } from '../types.js';
import { canonicalProject } from '../projects.js';
import { parseScope } from '../playbooks/scope.js';
import { hasAny, traitsOf } from '../traits.js';
import { blockBody, END, removeBlock, replaceBlock, START } from './blocks.js';
import { groupPathRules, OURS, pathHeading, renderPathFile, type PathGroup } from './pathrules.js';
import { applyRoot, LOCK_FILE, withApplyLock } from './lock.js';

export interface ApplyChange {
  target: string;
  /** `project-file`: a whole file JustLikeMe owns inside a project (Cursor's rule file), checked like a project block. */
  /**
   * `rule-file`: a whole file JustLikeMe owns for path-limited rules (`.claude/rules/jlm-*.md`, a Cursor `.mdc` with
   * globs, a Copilot `.instructions.md`), in an agent's home or in a project; checked like a project file.
   */
  kind: 'block' | 'file' | 'project-file' | 'rule-file' | 'skill-link' | 'skill-copy' | 'skill-unlink' | 'gitignore';
  /** Previous content; for skills: what skillState gives (`other`: a folder of the user's, replaced because they asked). */
  before: string | null;
  /** New content; for skills: the source directory. */
  after: string;
  /**
   * For a `block`: the managed block's body (null: the block is taken out), so applyChanges can put it into the file
   * as it is at write time when the user changed the file since plan().
   */
  body?: string | null;
  /** For `gitignore` (the repo's info/exclude, or a .gitignore from before): the lines it must hold. */
  lines?: string[];
  /** Set when this target cannot be written; applyChanges reports it and skips it. */
  error?: string;
  /** Which agent reads this file; 'shared' is JustLikeMe's own skill source, written when any agent is. */
  agent: ApplyAgent;
}

export type AgentChoice = AgentKey;
type ApplyAgent = AgentChoice | 'shared';

/** The agents with a global instructions file of their own in their home. */
const withGlobal = () => AGENTS.filter((a): a is AgentDescriptor & { globalFile: string } => !!a.globalFile);
/** Cursor's always-applied rule file in a project (kept out of git, like CLAUDE.local.md). */
const CURSOR_RULES = join('.cursor', 'rules', 'justlikeme.mdc');

/** A change before it is tagged with its agent. */
type Draft = Omit<ApplyChange, 'agent'>;

/**
 * Which of Claude Code's files must be written: its global block and its skills, while Claude Code itself is on or any
 * agent that reads them (Cursor, …) is. Those agents never get a copy of their own, so skills exist in one place only.
 */
export function claudeHomeNeeded(enabled: ReadonlySet<AgentKey>): { global: boolean; skills: boolean } {
  const on = AGENTS.filter((a) => enabled.has(a.key));
  return {
    global: enabled.has('claude') || on.some((a) => a.readsClaude.global),
    skills: enabled.has('claude') || on.some((a) => a.readsClaude.skills),
  };
}

/** Which agent reads `target`: inside an agent's home it is that agent's; in a project, AGENTS.md is Codex's. */
export function agentOf(target: string): ApplyAgent {
  for (const a of withGlobal()) if (isInside(a.home(), target)) return a.key;
  for (const a of AGENTS) if (a.skillsDir && isInside(a.skillsDir(), target)) return a.key;
  if (isInside(jlmHome(), target)) return 'shared';
  if (target.endsWith(CURSOR_RULES)) return 'cursor';
  // Path-rule files in a project: Cursor's glob .mdc and Copilot's instructions are theirs.
  const t = target.replaceAll('\\', '/');
  if (/\/\.cursor\/rules\/justlikeme-[^/]+\.mdc$/.test(t)) return 'cursor';
  if (/\/\.github\/instructions\/jlm-[^/]+\.instructions\.md$/.test(t)) return 'copilot';
  // Ignore lines only keep our own files out of git: they go with whichever agents are written for.
  if (basename(target) === '.gitignore' || t.endsWith('/info/exclude')) return 'shared';
  return basename(target) === 'AGENTS.md' ? 'codex' : 'claude';
}

/** What decides which agents read Claude Code's files beyond their descriptors: OpenCode without a file of its own. */
export interface ReaderOptions {
  opencodeFallback?: 'keep' | 'own';
}

/** The user's choice for an agent with a CLAUDE.md fallback: OpenCode's is a setting, Kilo Code always keeps it. */
const fallbackOf = (key: AgentKey, o: ReaderOptions): 'keep' | 'own' | undefined => (key === 'opencode' ? o.opencodeFallback : undefined);

/**
 * Which of Claude Code's files an agent reads now: its descriptor's, plus ~/.claude/CLAUDE.md for OpenCode or Kilo
 * Code while it has no AGENTS.md of its own (fallbackMode `keep`).
 */
export function readsClaudeNow(a: AgentDescriptor, o: ReaderOptions = {}): { global: boolean; skills: boolean } {
  if (a.claudeFallback && fallbackMode(a.key, fallbackOf(a.key, o)) === 'keep') return { ...a.readsClaude, global: true };
  return a.readsClaude;
}

/**
 * The changes that reach the chosen agents; the shared skill source goes with any, and Claude Code's CLAUDE.md and
 * skills with the agents that read them (its rules folder is Claude Code's alone).
 */
export function forAgents(changes: ApplyChange[], agents: readonly AgentChoice[], o: ReaderOptions = {}): ApplyChange[] {
  if (!agents.length) return [];
  const readers = AGENTS.filter((a) => agents.includes(a.key)).map((a) => readsClaudeNow(a, o));
  const forReader = (c: ApplyChange) => {
    if (c.agent !== 'claude' || !isInside(claudeHome(), c.target) || isInside(join(claudeHome(), 'rules'), c.target)) return false;
    const skill = isInside(join(claudeHome(), 'skills'), c.target);
    return readers.some((r) => (skill ? r.skills : r.global));
  };
  // An agent with no file of its own (rulesFrom) gets the global file it reads, never that agent's skills.
  const lenders = AGENTS.filter((a) => agents.includes(a.key) && a.rulesFrom).map((a) => agentByKey(a.rulesFrom!));
  const borrowed = (c: ApplyChange) => lenders.some((l) => l.key === c.agent && l.globalFile && c.target === join(l.home(), l.globalFile));
  return changes.filter((c) => c.agent === 'shared' || agents.includes(c.agent) || forReader(c) || borrowed(c));
}

export const MANAGED = '.jlm-managed';
export const LOCAL_FILE = 'CLAUDE.local.md';
/** Project files only this computer's agents should see: kept out of git in the repo's info/exclude (never its .gitignore). */
const IGNORED = [LOCAL_FILE, CURSOR_RULES.replaceAll('\\', '/')];

/** The user's playbooks by id: titles for headings, "when" lines for skills. */
type Defs = Map<DomainId, PlaybookDef>;

/** A trait rule that could not be placed in matching repos (no repo list) goes global, tagged with its traits. */
function scopeNote(scope: string): string {
  const p = parseScope(scope);
  return p.kind === 'has' ? ` (${p.traits.join(' or ')} projects only)` : '';
}

function bullet(r: Rule): string {
  const [first, ...rest] = r.text.split('\n');
  const prefix = r.type === 'redline' ? 'Red line: ' : r.type === 'procedure' ? 'Procedure: ' : '';
  return [`- ${prefix}${first}${scopeNote(r.scope)}`, ...rest.map((l) => `  ${l}`)].join('\n');
}

const PROJECT_HEADING = '### Project: ';

/** The rule lines in a file, each with the project whose section it is under ('' outside one). */
function bulletsOf(text: string | null): { line: string; project: string }[] {
  const out: { line: string; project: string }[] = [];
  let open = false;
  let project = '';
  for (const l of (text ?? '').split('\n')) {
    if (l.startsWith(PROJECT_HEADING)) project = l.slice(PROJECT_HEADING.length);
    else if (/^#{1,3} /.test(l) || l === END) project = '';
    if (l.startsWith('- ')) out.push({ line: l, project });
    else if (open && l.startsWith('  ')) out[out.length - 1].line += `\n${l}`;
    open = l.startsWith('- ') || (open && l.startsWith('  '));
  }
  return out;
}

/** The project a file of ours is in, or '' for one in an agent's home. */
function projectOfTarget(target: string): string {
  if (AGENTS.some((a) => isInside(a.home(), target))) return '';
  const t = target.replaceAll('\\', '/');
  const at = Math.max(...['/.claude/', '/.cursor/', '/.github/'].map((d) => t.lastIndexOf(d)));
  return at > 0 ? target.slice(0, at) : dirname(target);
}

/** Where a change has a rule line on one side and not on the other: project roots, '' for everywhere. */
export function linePlaces(c: Pick<ApplyChange, 'target' | 'before' | 'after'>, line: string): { added: string[]; removed: string[] } {
  const own = projectOfTarget(c.target);
  const places = (text: string | null) => new Set(bulletsOf(text).flatMap((b) => (b.line === line ? [b.project || own] : [])));
  const before = places(c.before);
  const after = places(c.after);
  return { added: [...after].filter((p) => !before.has(p)), removed: [...before].filter((p) => !after.has(p)) };
}

/**
 * Which rules a change puts into its file and which it takes out, as written there ("- …" with the indented
 * lines under it), counted: a rule written into one more project section of a file it was already in counts as going in.
 */
export function ruleLines(c: Pick<ApplyChange, 'kind' | 'before' | 'after'>): { added: string[]; removed: string[] } {
  if (c.kind.startsWith('skill-') || c.kind === 'gitignore') return { added: [], removed: [] };
  const count = (text: string | null) => {
    const m = new Map<string, number>();
    for (const b of bulletsOf(text)) m.set(b.line, (m.get(b.line) ?? 0) + 1);
    return m;
  };
  const before = count(c.before);
  const after = count(c.after);
  return {
    added: [...after].filter(([l, n]) => n > (before.get(l) ?? 0)).map(([l]) => l),
    removed: [...before].filter(([l, n]) => n > (after.get(l) ?? 0)).map(([l]) => l),
  };
}

/** A rule as ruleLines gives it. */
export const ruleLine = bullet;

/** A rule line without the "(… projects only)" note, so a rule whose scope alone changed is still recognised. */
export const withoutScope = (l: string): string => l.replace(/^(.*) \([^()\n]+ projects only\)(?=\n|$)/, '$1');

/** The rule's text in what ruleLines gives: without the bullet, the type's prefix and the indent. */
export const lineText = (l: string): string => l.slice(2).replace(/^(Red line|Procedure): /, '').replaceAll('\n  ', '\n');

/**
 * Rules under their playbook headings. Path-limited rules follow their playbook's other rules, under a
 * "When working on …:" heading one level down (agents with no path matching read them this way).
 */
function renderRules(rules: Rule[], headingLevel: '###' | '####', defs: Defs): string {
  const byDomain = new Map<DomainId, Rule[]>();
  for (const r of rules) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  const out: string[] = [];
  for (const [d, rs] of byDomain) {
    out.push(`${headingLevel} ${defs.get(d)?.title ?? d}`, ...rs.filter((r) => !r.paths?.length).map(bullet), '');
    for (const g of groupPathRules(rs)) out.push(`${headingLevel}# ${pathHeading(g.paths)}`, ...g.rules.map(bullet), '');
  }
  return out.join('\n').trim();
}

const unlimited = (r: Rule) => !r.paths?.length;

const HEADER = '## How I work (managed by JustLikeMe — edit in the app; changes here are overwritten)';

/** A file's text to look at, never to write back (readExact): null when it cannot be read. */
export function readOrNull(f: string): string | null {
  try {
    return readFileSync(f, 'utf8');
  } catch {
    return null;
  }
}

/** The path a file system error is about does not exist (ENOTDIR: a folder on its way is a file). */
const isMissing = (e: unknown): boolean => ['ENOENT', 'ENOTDIR'].includes((e as NodeJS.ErrnoException).code ?? '');

/**
 * A file's text, for a change that writes it back: null only when there is no file. A file that is there but cannot be
 * read is an error, never "missing" (it would be replaced, and deleted by undo), and so is one that is not UTF-8:
 * decoded anyway, the bytes that are not would be written back as U+FFFD. The text keeps a byte order mark, so written
 * back it is the same bytes.
 */
export function readExact(f: string): { text: string | null } | { error: 'not-utf8' | 'cannot-read' } {
  let bytes: Buffer;
  try {
    bytes = readFileSync(f);
  } catch (e) {
    return isMissing(e) ? { text: null } : { error: 'cannot-read' };
  }
  try {
    return { text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch {
    return { error: 'not-utf8' };
  }
}

/** Marker comments inside rule text would make the block unparseable; write them so they no longer match. */
function neutralizeMarkers(body: string): string {
  return body.replaceAll(START, START.replace(':', ' ')).replaceAll(END, END.replace(':', ' '));
}

/** The agents' own home files; dotfile managers symlink these, so they are followed. */
function isHomeTarget(target: string): boolean {
  return withGlobal().some((a) => target === join(a.home(), a.globalFile));
}

/**
 * A project file (CLAUDE.local.md, .gitignore, CLAUDE.md, AGENTS.md) comes from a repo the user may have cloned, so it
 * is never written through a symlink or to a path that resolves outside the project folder.
 */
function unsafeProjectTarget(target: string): boolean {
  if (isSymlink(target)) return true;
  if (!existsSync(target)) return false;
  return !isInside(realOr(dirname(target)), realOr(target));
}

export const unsafeTarget = (target: string): boolean => !isHomeTarget(target) && unsafeProjectTarget(target);

/** A file with our block put in (or, with body null, taken out); null when there is nothing to change. */
function withBlock(text: string | null, body: string | null): { ok: true; text: string } | { ok: false; reason: string } | null {
  if (body !== null) return replaceBlock(text, body);
  if (text === null || !text.includes(START)) return null;
  const r = removeBlock(text);
  return r.ok ? { ok: true, text: r.text.trim() ? r.text : '' } : r;
}

/** A target that is left as it is, and why. */
const blocked = (target: string, kind: ApplyChange['kind'], error: string): Draft => ({ target, kind, before: null, after: '', error });

function blockChange(target: string, rawBody: string): Draft {
  if (unsafeTarget(target)) return blocked(target, 'block', 'symlink');
  const body = neutralizeMarkers(rawBody);
  const now = readExact(target);
  if ('error' in now) return blocked(target, 'block', now.error);
  const before = now.text;
  const r = replaceBlock(before, body);
  return r.ok ? { target, kind: 'block', before, after: r.text, body } : { target, kind: 'block', before, after: before ?? '', error: r.reason };
}

/** JustLikeMe's skill source folder, that our skill links point into. */
const skillsRoot = () => join(jlmHome(), 'skills');

/** A skill in an agent's folder is ours: a link into our skill source, or a copy we marked. */
export function ourSkill(dest: string): boolean {
  if (isSymlink(dest)) return isInside(realOr(skillsRoot()), realOr(dest)) || isInside(skillsRoot(), resolve(dirname(dest), readlinkSync(dest)));
  return isOurCopy(dest);
}

/** What a skill copy of ours holds, next to what the system leaves in a folder it showed. */
const COPY_FILES = new Set([MANAGED, 'SKILL.md', '.DS_Store', 'Thumbs.db', 'desktop.ini']);

/** A copy we marked, with nothing of the user's added: copies are deleted whole, and their files would go with it. */
function isOurCopy(dest: string): boolean {
  try {
    const names = readdirSync(dest);
    return names.includes(MANAGED) && names.every((n) => COPY_FILES.has(n));
  } catch {
    return false;
  }
}

/** How a skill folder entry is now, as recorded in `before`: null | `link:<path>` | `copy:<SKILL.md>` | `other`. */
function skillState(dest: string): string | null {
  if (isSymlink(dest)) return 'link:' + readlinkSync(dest);
  if (!existsSync(dest)) return null;
  return isOurCopy(dest) ? 'copy:' + (readOrNull(join(dest, 'SKILL.md')) ?? '') : 'other';
}

function skillChange(dest: string, src: string): Draft {
  const before = skillState(dest);
  // A skill of the same name the user made, or a link of theirs pointing elsewhere, is never replaced.
  if (before !== null && !ourSkill(dest)) return { target: dest, kind: 'skill-link', before: null, after: src, error: 'not-managed' };
  return { target: dest, kind: 'skill-link', before, after: src };
}

/**
 * The changes that put our skill where something JustLikeMe did not make is in the way (`not-managed` in the plan),
 * for the `targets` the user chose; with our skill source when it was never written. What was there is kept (MOVED).
 */
export function replacements(changes: readonly ApplyChange[], targets: readonly string[]): ApplyChange[] {
  const chosen = new Set(targets);
  const picks = changes.filter((c) => c.kind === 'skill-link' && c.error === 'not-managed' && chosen.has(c.target));
  if (!picks.length || picks.length !== chosen.size) throw new CoreError(409, 'nothing to replace there any more');
  const sources = changes.filter((c) => c.kind === 'file' && !c.error && c.before === null && picks.some((p) => c.target === join(p.after, 'SKILL.md')));
  return [...sources, ...picks.map(({ error: _, ...c }) => ({ ...c, before: skillState(c.target) }))];
}

/** Manifest `before` of a replaced folder: where it is kept, in the apply's own folder, for undo and uninstall. */
export const MOVED = 'moved:';

/** An agent's skills folder, and the old one apply used to link into (cleaned out by the next apply). */
export function skillsDirOf(a: AgentDescriptor): string {
  return a.skillsDir?.() ?? join(a.home(), 'skills');
}
export function legacySkillsDirOf(a: AgentDescriptor): string | null {
  return a.skillsDir ? join(a.home(), 'skills') : null;
}

/**
 * Where a repo keeps local ignore lines (`info/exclude`, the worktree's common one), and which of `files` it does not
 * ignore yet. Null outside git. One `git check-ignore` for all files; tracked files are judged by the patterns alone.
 * When git does not answer (not installed, the macOS stub without its developer tools, a repo it refuses), the repo is
 * found by its `.git` instead: a local file must not be written into a repo without being kept out of it.
 */
async function notIgnored(project: string, files: readonly string[]): Promise<{ exclude: string; missing: string[] } | null> {
  try {
    const rp = await exec('git', ['-c', 'core.fsmonitor=false', '-C', project, 'rev-parse', '--is-inside-work-tree', '--show-prefix', '--git-path', 'info/exclude']);
    const [inside, prefix, path] = rp.stdout.split('\n').map((l) => l.replace(/\r$/, ''));
    if (rp.code !== 0) return excludeWithoutGit(project, files);
    if (inside?.trim() !== 'true' || !path?.trim()) return null;
    const exclude = resolve(project, path.trim());
    if (!files.length) return { exclude, missing: [] };
    // Relative to the project: check-ignore reads paths from the folder it runs in (-C).
    const ci = await exec('git', ['-c', 'core.fsmonitor=false', '-C', project, 'check-ignore', '--no-index', '--stdin', '-z'], { input: files.join('\0') + '\0' });
    if (ci.code !== 0 && ci.code !== 1) return { exclude, missing: files.map((f) => excludeLine(prefix ?? '', f)) };
    const ignored = new Set(ci.stdout.split('\0').filter(Boolean));
    return { exclude, missing: files.filter((f) => !ignored.has(f)).map((f) => excludeLine(prefix ?? '', f)) };
  } catch {
    return excludeWithoutGit(project, files);
  }
}

/**
 * The repo around `project` found without git: the nearest `.git` folder, or a `.git` file (a worktree or submodule)
 * pointing at one, whose common folder holds info/exclude. Every file counts as not ignored yet: lines already in
 * the exclude file are not added twice. Null when no `.git` is found.
 */
export function excludeWithoutGit(project: string, files: readonly string[]): { exclude: string; missing: string[] } | null {
  for (let top = resolve(project); ; top = dirname(top)) {
    const dotGit = join(top, '.git');
    let gitDir: string | null = null;
    if (isDir(dotGit)) gitDir = dotGit;
    else if (existsSync(dotGit)) {
      const m = /^gitdir:\s*(.+?)\s*$/m.exec(readOrNull(dotGit) ?? '');
      if (!m) return null;
      gitDir = resolve(top, m[1]);
    }
    if (gitDir) {
      const common = readOrNull(join(gitDir, 'commondir'))?.trim();
      const exclude = join(common ? resolve(gitDir, common) : gitDir, 'info', 'exclude');
      const rel = relative(top, resolve(project)).split(sep).join('/');
      return { exclude, missing: files.map((f) => excludeLine(rel ? `${rel}/` : '', f)) };
    }
    if (dirname(top) === top) return null;
  }
}

/**
 * The info/exclude line for `file` (relative to the project). Patterns there are read from the repo's top level: for a
 * project below it (a folder in a dotfiles repo at the home folder), the line is anchored at the project's folder.
 */
export function excludeLine(prefix: string, file: string): string {
  if (!prefix) return file;
  return '/' + `${prefix}${file}`.replace(/[\\*?[\]]/g, '\\$&').replace(/ $/, '\\ ');
}

/** Adding the lines `text` does not have yet to an ignore file; null when it has them all. */
function withLines(text: string | null, lines: readonly string[]): string | null {
  const have = new Set((text ?? '').split('\n'));
  const missing = lines.filter((l) => !have.has(l));
  if (!missing.length) return null;
  const sep = text && !text.endsWith('\n') ? '\n' : '';
  return (text ?? '') + sep + missing.join('\n') + '\n';
}

/** The change keeping `missing` out of git in this repo's info/exclude. */
function ignoreChange(exclude: string, missing: string[]): Draft | null {
  if (!missing.length) return null;
  if (isSymlink(exclude)) return blocked(exclude, 'gitignore', 'symlink');
  const now = readExact(exclude);
  if ('error' in now) return blocked(exclude, 'gitignore', now.error);
  const before = now.text;
  const after = withLines(before, missing);
  return after === null ? null : { target: exclude, kind: 'gitignore', before, after, lines: missing };
}

/** Cursor's rule file for a project: always applied, our rules under the same header as CLAUDE.local.md. */
function cursorRules(body: string): string {
  return ['---', 'description: How this user works (managed by JustLikeMe)', 'alwaysApply: true', '---', '', `<!-- ${OURS}: edit in the app; changes here are overwritten -->`, '', body, ''].join('\n');
}

/**
 * Cursor's rule file sits two folders deep (.cursor/rules) in a repo the user may have cloned: neither folder may be a
 * symlink, and the file must resolve inside the project, or a write could land in another repo or a shared folder.
 */
function unsafeNested(target: string): boolean {
  const rules = dirname(target);
  const cursor = dirname(rules);
  const project = dirname(cursor);
  if ([cursor, rules].some(isSymlink) || unsafeProjectTarget(target)) return true;
  return existsSync(rules) && !isInside(realOr(project), realOr(rules));
}

/** Whether a rule file sits in an agent's own home (followed like the home files) rather than in a project. */
function inAgentHome(target: string): boolean {
  return AGENTS.some((a) => isInside(a.home(), target));
}

/**
 * Writing (or, with '', deleting) a whole file JustLikeMe owns for path-limited rules: never one the user wrote
 * themselves; in a project, never through a symlinked folder or to a path outside the repo.
 */
function ruleFileChange(target: string, after: string): Draft | null {
  if (!inAgentHome(target) && unsafeNested(target)) return blocked(target, 'rule-file', 'symlink');
  const now = readExact(target);
  if ('error' in now) return blocked(target, 'rule-file', now.error);
  const before = now.text;
  if (before !== null && !before.includes(OURS)) return { target, kind: 'rule-file', before, after: before, error: 'not-managed' };
  return before === null && !after ? null : { target, kind: 'rule-file', before, after };
}

/**
 * How an agent with a CLAUDE.md fallback (OpenCode, Kilo Code) is written for. With an AGENTS.md of its own that the
 * user wrote (or that holds more than our block), like any agent (`file`). Without one it reads ~/.claude/CLAUDE.md:
 * `keep` leaves it so and writes nothing for it (an AGENTS.md holding only our block, from an earlier `own`, is taken
 * away); `own` gives it its own file.
 */
export function fallbackMode(key: AgentKey, fallback: 'keep' | 'own' | undefined): 'file' | 'keep' | 'own' {
  if (fallback === 'own') return 'own';
  const file = join(agentByKey(key).home(), 'AGENTS.md');
  const text = readOrNull(file);
  if (text === null) return 'keep';
  // Ours only if an apply created it (an empty file the user made is theirs) and nothing but our block is in it.
  const r = removeBlock(text);
  return r.ok && !r.text.trim() && text.includes(START) && createdByApply(file) ? 'keep' : 'file';
}

/** How OpenCode is written for (fallbackMode). */
export const opencodeMode = (fallback: 'keep' | 'own' | undefined) => fallbackMode('opencode', fallback);

/** Whether the first apply that wrote `target` created it (it did not exist before). */
function createdByApply(target: string): boolean {
  for (const m of readManifests()) for (const e of m.entries) if (e.target === target) return e.before === null;
  return false;
}

/** What the user wrote in ~/.claude/CLAUDE.md, without our block; nothing when it cannot be read exactly (it is reported). */
function claudeOwnText(): string {
  const now = readExact(join(claudeHome(), 'CLAUDE.md'));
  if ('error' in now || !now.text) return '';
  const r = removeBlock(now.text);
  return r.ok ? r.text.trim() : '';
}

/** Where a path-rule file goes for this format, in an agent's home or in a project. */
function nativeTarget(format: Exclude<PathFormat, 'heading'>, at: { home: string } | { project: string }, g: PathGroup): string | null {
  if (format === 'claude-rules') return 'home' in at ? join(at.home, 'rules', `${g.file}.md`) : join(at.project, '.claude', 'rules', `${g.file}.md`);
  if (format === 'cursor-globs') return 'project' in at ? join(at.project, '.cursor', 'rules', `justlikeme-${g.file.slice(4)}.mdc`) : null;
  return 'home' in at ? join(at.home, 'instructions', `${g.file}.instructions.md`) : join(at.project, '.github', 'instructions', `${g.file}.instructions.md`);
}

/** Writing (or, with '', deleting) Cursor's rule file: never through a symlink, never one the user wrote themselves. */
function cursorRulesChange(project: string, after: string): Draft | null {
  const target = join(project, CURSOR_RULES);
  if (unsafeNested(target)) return blocked(target, 'project-file', 'symlink');
  const now = readExact(target);
  if ('error' in now) return blocked(target, 'project-file', now.error);
  const before = now.text;
  if (before !== null && !before.includes(OURS)) return { target, kind: 'project-file', before, after: before, error: 'not-managed' };
  return before === null && !after ? null : { target, kind: 'project-file', before, after };
}

function skillMarkdown(domain: DomainId, rules: Rule[], defs: Defs): string {
  const p = defs.get(domain);
  const when = p?.when || `working on ${domain}`;
  return [
    '---',
    `name: jlm-${domain}`,
    `description: ${JSON.stringify(`The user's own standards for ${when}. Use when ${when}.`)}`,
    '---',
    '',
    `# ${p?.title ?? domain} — how this user works`,
    '',
    'Distilled by JustLikeMe from what the user actually said. Red lines are hard constraints.',
    '',
    renderRules(rules, '###', defs).replace(/^### .*\n/, ''),
    '',
  ].join('\n');
}

/**
 * The changes an apply makes. `projects` are the repo roots JustLikeMe knows (projects.ts): a `has:` rule is written
 * into each of them whose traits match, a repo that no longer gets any rule has its block emptied, and a `project:`
 * rule naming any other folder is reported (`unknown-project`), never written. Without `projects`, `has:` rules go into
 * the global files, tagged with their traits.
 */
export async function plan(
  store: PlaybookStore,
  opts: {
    minConfidence: number;
    writeTrackedFiles: boolean;
    projects?: readonly string[];
    agents?: Partial<Record<AgentChoice, boolean>>;
    /** OpenCode without an AGENTS.md of its own (config agents.opencode.claudeFallback): see opencodeMode. */
    opencodeFallback?: 'keep' | 'own';
    /**
     * Repo roots left out (Sessions): nothing is written into them, so what an earlier apply wrote there is taken out
     * (below: previously managed files no longer planned). Their rules stay in the playbooks.
     */
    leftOut?: (root: string) => boolean;
    /** Rules held back (health.held): not written, so an earlier apply's copy comes out. */
    held?: ReadonlySet<string>;
  },
): Promise<ApplyChange[]> {
  const rules = store.list().filter((r) => r.confidence >= opts.minConfidence && !opts.held?.has(r.id));
  const defs: Defs = new Map(store.playbooks().map((p) => [p.id, p]));
  const global: Rule[] = [];
  const byProject = new Map<string, Rule[]>();
  /**
   * One spelling per repo (by its real path), the known projects' first: a worktree's rules land on the main checkout's
   * real path, which may be another spelling of a known project (/var → /private/var, a symlinked code folder). Two
   * spellings would plan two writes of one CLAUDE.local.md, the second dropping the first's rules.
   */
  const spelling = new Map<string, string>();
  for (const p of opts.projects ?? []) if (!spelling.has(realOr(p))) spelling.set(realOr(p), p);
  const add = (root: string, r: Rule) => {
    const real = realOr(root);
    const p = spelling.get(real) ?? root;
    spelling.set(real, p);
    const list = byProject.get(p) ?? [];
    if (!list.includes(r)) list.push(r);
    byProject.set(p, list);
  };
  const known = opts.projects ? new Set(opts.projects.flatMap((p) => [p, realOr(p)])) : null;
  const unknown = new Set<string>();
  const leftOut = opts.leftOut ?? (() => false);
  for (const r of rules) {
    const s = parseScope(r.scope);
    if (s.kind === 'project') {
      // Rules saved before projects meant repos may name a subfolder or worktree: write them at the repo root.
      for (const ref of s.refs) {
        const root = canonicalProject(ref);
        if (leftOut(root)) continue;
        // A folder that is gone is skipped below as before; one that exists but is not a known repo is reported.
        if (known && !known.has(root) && !known.has(realOr(root))) {
          if (isDir(root)) unknown.add(root);
        } else add(root, r);
      }
    } else if (s.kind === 'has' && opts.projects) {
      for (const root of opts.projects) if (!leftOut(root) && hasAny(traitsOf(root), s.traits)) add(root, r);
    } else global.push(r);
  }
  // Known repos with nothing to write keep an empty block, so a rule scoped away from them is removed there too.
  for (const root of opts.projects ?? [])
    if (!byProject.has(root) && readOrNull(join(root, LOCAL_FILE))?.includes(START)) byProject.set(root, []);

  // Only agents installed here, and that the user gives rules to (the Agents page); Claude Code's home for Cursor too.
  const gets = (a: AgentChoice) => opts.agents?.[a] !== false;
  const enabled = new Set(AGENTS.filter((a) => a.installed() && gets(a.key)).map((a) => a.key));
  /** How each agent on with a CLAUDE.md fallback is written for (fallbackMode). */
  const modes = new Map(AGENTS.filter((a) => a.claudeFallback && enabled.has(a.key)).map((a) => [a.key, fallbackMode(a.key, fallbackOf(a.key, opts))]));
  const keeps = (key: AgentKey) => modes.get(key) === 'keep';
  const needClaude = claudeHomeNeeded(enabled);
  // OpenCode or Kilo Code left reading ~/.claude/CLAUDE.md: that block must stay written for it.
  if ([...modes.values()].includes('keep')) needClaude.global = true;
  /** The agents whose home gets a global block and/or skills: the ones on, and Claude Code's for the agents that read it. */
  const homes = withGlobal()
    .map((a) => {
      const own = enabled.has(a.key) && !keeps(a.key);
      const borrowed = AGENTS.some((b) => b.rulesFrom === a.key && enabled.has(b.key));
      const block = own || borrowed || (a.key === 'claude' && needClaude.global);
      const skills = a.skills && (own || (a.key === 'claude' && needClaude.skills));
      return { agent: a.key, dir: a.home(), skillsDir: skillsDirOf(a), file: a.globalFile, projectsInGlobal: a.projectRules === 'in-global', block, skills };
    })
    .filter((h) => h.block || h.skills);
  // CLAUDE.local.md follows the switch alone (as before descriptors): a repo can be worked on with Claude Code from elsewhere.
  const claudeProjects = gets('claude');
  const cursorAgent = AGENTS.find((a) => a.projectRules === 'project-file' && enabled.has(a.key));
  const cursor = !!cursorAgent;
  const changes: Draft[] = [];
  // A rule may name any folder: only repos JustLikeMe has seen sessions in are written to.
  for (const root of unknown) changes.push(blocked(join(root, LOCAL_FILE), 'block', 'unknown-project'));
  // Manifests that cannot be read: what they wrote can be neither undone nor cleaned up, so say so.
  for (const f of unreadableManifests()) changes.push(blocked(f, 'file', 'unreadable-manifest'));
  const pathFile = (format: Exclude<PathFormat, 'heading'>, at: { home: string } | { project: string }, g: PathGroup) => {
    const target = nativeTarget(format, at, g);
    const title = defs.get(g.domain)?.title ?? g.domain;
    const c = target ? ruleFileChange(target, renderPathFile(format, g, title, renderRules(g.rules.map((r) => ({ ...r, paths: undefined })), '###', defs).replace(/^### .*\n/, ''))) : null;
    if (c) changes.push(c);
    return target;
  };
  /**
   * How Claude Code's home takes rules for everywhere with paths: its own `rules/` files, unless an agent reading its
   * CLAUDE.md (Cursor) has no way to read those; then they go under a heading in CLAUDE.md for both.
   */
  const homeFormat = (key: AgentChoice): PathFormat => {
    const own = agentByKey(key).pathRules.global;
    if (key !== 'claude' || own === 'heading') return own;
    const readers = AGENTS.filter((a) => enabled.has(a.key) && a.key !== 'claude' && (a.readsClaude.global || keeps(a.key)));
    return readers.every((a) => a.pathRules.global === own) ? own : 'heading';
  };

  /** Per project: files of ours written there for agents whose project rules live in their global file (Copilot). */
  const projectOurs = new Map<string, string[]>();
  for (const h of homes) {
    if (!h.block) continue;
    const gFormat = homeFormat(h.agent);
    const pFormat = agentByKey(h.agent).pathRules.project;
    const globalHere = gFormat === 'heading' ? global : global.filter(unlimited);
    const parts = [HEADER, '', renderRules(globalHere, '###', defs)];
    // OpenCode's own file stands in for the CLAUDE.md it no longer reads: it carries what the user wrote there.
    if (h.agent === 'opencode' && modes.get('opencode') === 'own') {
      const mine = claudeOwnText();
      if (mine) parts.push('', '### From your CLAUDE.md (copied by JustLikeMe, as OpenCode no longer reads it)', '', mine);
    }
    if (h.projectsInGlobal)
      for (const [p, rs] of byProject) {
        const here = pFormat === 'heading' ? rs : rs.filter(unlimited);
        if (here.length) parts.push('', `${PROJECT_HEADING}${p}`, '', renderRules(here, '####', defs));
        if (pFormat !== 'heading' && isDir(p))
          for (const g of groupPathRules(rs)) {
            const t = pathFile(pFormat, { project: p }, g);
            if (t) projectOurs.set(p, [...(projectOurs.get(p) ?? []), t]);
          }
      }
    if (global.length || (h.projectsInGlobal && byProject.size)) changes.push(blockChange(join(h.dir, h.file), parts.join('\n').trim()));
    if (gFormat !== 'heading') for (const g of groupPathRules(global)) pathFile(gFormat, { home: h.dir }, g);
  }

  const claudeProjectFormat = agentByKey('claude').pathRules.project;
  /** Per repo, the files to keep out of git and where in `changes` that change goes (filled in below, all repos at once). */
  const ignoreJobs: { p: string; files: string[]; at: number }[] = [];
  for (const [p, rs] of byProject) {
    if (!isDir(p)) continue;
    const body = `${HEADER}\n\n${renderRules(rs, '###', defs)}`;
    /** Project files of ours this apply writes, to keep out of git. */
    const rel = (t: string) => t.slice(p.length + 1).replaceAll('\\', '/');
    const ours: string[] = (projectOurs.get(p) ?? []).map(rel);
    if (!rs.length) {
      // Nothing for this repo any more: empty the blocks a previous apply wrote, and drop Cursor's rule file.
      for (const f of [LOCAL_FILE, 'CLAUDE.md', 'AGENTS.md']) if (readOrNull(join(p, f))?.includes(START)) changes.push(blockChange(join(p, f), HEADER));
      const c = cursorRulesChange(p, '');
      if (c) changes.push(c);
      continue;
    }
    const bodyOf = (format: PathFormat) => (format === 'heading' ? body : `${HEADER}\n\n${renderRules(rs.filter(unlimited), '###', defs)}`);
    if (claudeProjects) {
      changes.push(blockChange(join(p, LOCAL_FILE), bodyOf(claudeProjectFormat)));
      if (claudeProjectFormat !== 'heading')
        for (const g of groupPathRules(rs)) {
          const t = pathFile(claudeProjectFormat, { project: p }, g);
          if (t) ours.push(rel(t));
        }
    }
    const cursorFormat = cursorAgent?.pathRules.project ?? 'heading';
    const c = cursor ? cursorRulesChange(p, cursorRules(bodyOf(cursorFormat))) : null;
    if (c) changes.push(c);
    if (cursor && cursorFormat !== 'heading')
      for (const g of groupPathRules(rs)) {
        const t = pathFile(cursorFormat, { project: p }, g);
        if (t) ours.push(rel(t));
      }
    const files = [...IGNORED.filter((f) => (f === LOCAL_FILE ? claudeProjects : cursor)), ...ours];
    if (files.length) ignoreJobs.push({ p, files, at: changes.length });
    if (opts.writeTrackedFiles) {
      changes.push(blockChange(join(p, 'CLAUDE.md'), body));
      changes.push(blockChange(join(p, 'AGENTS.md'), body));
    }
  }

  const ignores = await Promise.all(ignoreJobs.map(async (j) => {
    const r = await notIgnored(j.p, j.files);
    return r ? ignoreChange(r.exclude, r.missing) : null;
  }));
  // Back to front, so the earlier positions still hold.
  for (let i = ignoreJobs.length - 1; i >= 0; i--) {
    const c = ignores[i];
    if (c) changes.splice(ignoreJobs[i].at, 0, c);
  }

  const byDomain = new Map<DomainId, Rule[]>();
  for (const r of global) byDomain.set(r.domain, [...(byDomain.get(r.domain) ?? []), r]);
  for (const [d, rs] of byDomain) {
    const srcDir = join(jlmHome(), 'skills', `jlm-${d}`);
    const srcFile = join(srcDir, 'SKILL.md');
    const now = readExact(srcFile);
    changes.push('error' in now ? blocked(srcFile, 'file', now.error) : { target: srcFile, kind: 'file', before: now.text, after: skillMarkdown(d, rs, defs) });
    for (const h of homes) if (h.skills) changes.push(skillChange(join(h.skillsDir, `jlm-${d}`), srcDir));
  }

  // Rules that were removed must leave the agents too: empty out blocks we wrote earlier and drop stale skills.
  // Only what is written counts: a repo that left the known ones (its rules now `unknown-project`) loses its old block.
  const planned = new Set(changes.filter((c) => !c.error).map((c) => c.target));
  for (const target of previouslyManaged('rule-file').keys()) {
    if (planned.has(target)) continue;
    const c = ruleFileChange(target, '');
    if (c) changes.push(c);
  }
  for (const target of previouslyManaged('project-file').keys()) {
    if (planned.has(target)) continue;
    const c = cursorRulesChange(dirname(dirname(dirname(target))), '');
    if (c) changes.push(c);
  }
  for (const [target, wrote] of previouslyManaged('block')) {
    if (planned.has(target)) continue;
    if (unsafeTarget(target)) {
      changes.push(blocked(target, 'block', 'symlink'));
      continue;
    }
    const now = readExact(target);
    if ('error' in now) {
      // Only when a block of ours should still be in it: else there is nothing to take out, nor to report each time.
      if (wrote.includes(START)) changes.push(blocked(target, 'block', now.error));
      continue;
    }
    const before = now.text;
    const r = withBlock(before, null);
    if (!r) continue;
    changes.push(r.ok ? { target, kind: 'block', before, after: r.text, body: null } : { target, kind: 'block', before, after: before ?? '', error: r.reason });
  }
  const srcRoot = skillsRoot();
  /** Removing one of our skills from an agent's skills folder (never a skill the user made, nor a link of theirs). */
  const unlink = (dest: string) => {
    if (ourSkill(dest) && !changes.some((c) => c.target === dest)) changes.push({ target: dest, kind: 'skill-unlink', before: skillState(dest), after: '' });
  };
  if (isDir(srcRoot)) {
    // An agent the user no longer gives rules to loses all of our skills.
    const off = AGENTS.filter((a) => a.skills && a.installed() && !homes.some((x) => x.agent === a.key && x.skills));
    for (const name of readdirSync(srcRoot)) if (name.startsWith('jlm-')) for (const a of off) unlink(join(skillsDirOf(a), name));
    for (const name of readdirSync(srcRoot)) {
      const d = name.replace(/^jlm-/, '') as DomainId;
      if (!name.startsWith('jlm-') || byDomain.has(d)) continue;
      for (const h of homes) if (h.skills) unlink(join(h.skillsDir, name));
      const srcFile = join(srcRoot, name, 'SKILL.md');
      const now = readExact(srcFile);
      if ('error' in now) changes.push(blocked(srcFile, 'file', now.error));
      else if (now.text !== null) changes.push({ target: srcFile, kind: 'file', before: now.text, after: '' });
    }
  }
  // Skills folders apply no longer links into (Codex's ~/.codex/skills, now ~/.agents/skills): our links there go.
  for (const a of AGENTS) {
    const old = legacySkillsDirOf(a);
    if (old) for (const c of skillUnlinks(old)) unlink(c.target);
  }
  // A skill link already pointing at its source is recorded as `link:<path>` against `<path>`: that is no change.
  const same = (c: Draft) => c.before === c.after || (c.kind === 'skill-link' && c.before === `link:${c.after}`);
  // One that cannot be written may have been met twice: as a target now, and as one from before.
  const errors = new Set<string>();
  const again = (c: Draft) => errors.size === errors.add(`${c.error} ${c.target}`).size;
  return changes.filter((c) => (c.error ? !again(c) : !same(c))).map((c) => ({ ...c, agent: agentOf(c.target) }));
}

/** Manifests that cannot be read, by path (each logged once). */
const reportedBad = new Set<string>();
function unreadableManifests(): string[] {
  return readManifestsAll().unreadable;
}

export interface ManifestEntry {
  target: string;
  kind: ApplyChange['kind'];
  /** As in ApplyChange; a folder of the user's that was replaced is `moved:<where it is kept>`. */
  before: string | null;
  /** What we wrote; '' means we deleted the target. */
  after: string;
}

export interface Manifest {
  applyId: string;
  at: string;
  entries: ManifestEntry[];
  failed: { target: string; reason: string }[];
  /** When it was undone, every file back as it was: it no longer counts as written, and cannot be undone again. */
  undoneAt?: string;
}

function readManifestsAll(): { manifests: Manifest[]; unreadable: string[] } {
  const root = applyRoot();
  if (!isDir(root)) return { manifests: [], unreadable: [] };
  const out: Manifest[] = [];
  const unreadable: string[] = [];
  for (const id of readdirSync(root)) {
    if (id === LOCK_FILE || id.startsWith('.')) continue;
    const f = join(root, id, 'manifest.json');
    try {
      const m = JSON.parse(readFileSync(f, 'utf8')) as Manifest;
      if (typeof m?.applyId !== 'string' || typeof m.at !== 'string' || !Array.isArray(m.entries)) throw new Error('not a manifest');
      out.push({ ...m, failed: Array.isArray(m.failed) ? m.failed : [] });
    } catch (e) {
      // No manifest at all: an apply that wrote nothing before it stopped (or one starting now).
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') continue;
      unreadable.push(f);
      if (!reportedBad.has(f)) {
        reportedBad.add(f);
        console.warn(`justlikeme: cannot read apply manifest ${f}: ${(e as Error).message}`);
      }
    }
  }
  return { manifests: out.sort((a, b) => a.at.localeCompare(b.at) || a.applyId.localeCompare(b.applyId)), unreadable };
}

/** Every readable apply manifest still in effect (not undone), oldest first: what JustLikeMe has written. */
export function readManifests(): Manifest[] {
  return readManifestsAll().manifests.filter((m) => !m.undoneAt);
}

/** Every target of this kind an apply wrote, with what the newest one left in it. */
function previouslyManaged(kind: ApplyChange['kind']): Map<string, string> {
  const s = new Map<string, string>();
  for (const m of readManifests()) for (const e of m.entries) if (e.kind === kind) s.set(e.target, e.after);
  return s;
}

/** Deletes a file. Through a symlink (a dotfile manager's) the real file goes and the link stays, as when writing. */
export function removeFile(p: string): void {
  let real: string;
  try {
    real = realpath(p);
  } catch (e) {
    if (isMissing(e)) return; // nothing there, or a link to nothing
    throw e;
  }
  rmSync(real, { force: true });
}

export function removePath(p: string): void {
  if (isSymlink(p)) unlinkSync(p);
  else rmSync(p, { recursive: true, force: true });
}

export function restoreSkill(target: string, before: string | null): void {
  if (before?.startsWith(MOVED)) return movePath(before.slice(MOVED.length), target);
  if (before?.startsWith('link:')) symlinkSync(before.slice(5), target, process.platform === 'win32' ? 'junction' : 'dir');
  else if (before?.startsWith('copy:')) {
    mkdirSync(target, { recursive: true });
    writeFileAtomic(join(target, 'SKILL.md'), before.slice(5));
    writeFileAtomic(join(target, MANAGED), 'Managed by JustLikeMe\n');
  }
}

/** Whether a target may not be written now: it (or a folder on its way, in a project) became a symlink. */
export function unsafeNow(kind: ApplyChange['kind'], target: string): boolean {
  return ((kind === 'block' || kind === 'gitignore') && unsafeTarget(target)) || (kind === 'project-file' && unsafeNested(target)) || (kind === 'rule-file' && !inAgentHome(target) && unsafeNested(target));
}

/**
 * A change against the file as it is now. Unchanged since plan(): as planned. Otherwise a block is put into (or taken
 * out of) the current text and ignore lines are added to it; any other file is left alone (`changed-since-plan`).
 * `skip`: nothing left to do.
 */
function rebase(c: ApplyChange): { before: string | null; after: string } | { error: string } | 'skip' {
  if (c.kind === 'skill-link' || c.kind === 'skill-copy' || c.kind === 'skill-unlink') {
    return skillState(c.target) === c.before ? { before: c.before, after: c.after } : { error: 'changed-since-plan' };
  }
  const read = readExact(c.target);
  if ('error' in read) return read;
  const now = read.text;
  if (now === c.before) return { before: c.before, after: c.after };
  if (c.kind === 'block' && c.body !== undefined) {
    const r = withBlock(now, c.body);
    if (!r) return 'skip';
    return r.ok ? (r.text === now ? 'skip' : { before: now, after: r.text }) : { error: r.reason };
  }
  if (c.kind === 'gitignore' && c.lines) {
    const after = withLines(now, c.lines);
    return after === null ? 'skip' : { before: now, after };
  }
  return { error: 'changed-since-plan' };
}

type SymlinkFn = (target: string, path: string, type?: 'dir' | 'junction') => void;

/**
 * Carries out planned changes and records them in a manifest (for undo). When none can be written, nothing is done:
 * `applyId` is '' and `failed` lists the errors. Each target is read again first: the user
 * may have edited it since plan(). Files are replaced atomically; one apply runs at a time (lock.ts).
 */
export function applyChanges(changes: ApplyChange[], deps: { symlink?: SymlinkFn } = {}): { applyId: string; failed: { target: string; reason: string }[] } {
  // Nothing that can be written (only errors, or nothing at all): no apply is made, so no empty one to undo.
  if (!changes.some((c) => !c.error)) return { applyId: '', failed: changes.map((c) => ({ target: c.target, reason: c.error! })) };
  return withApplyLock(() => applyUnlocked(changes, deps.symlink ?? symlinkSync));
}

function applyUnlocked(changes: ApplyChange[], symlink: SymlinkFn): { applyId: string; failed: { target: string; reason: string }[] } {
  const applyId = `${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}`;
  const manifest: Manifest = { applyId, at: new Date().toISOString(), entries: [], failed: [] };
  const { entries, failed } = manifest;
  const dir = join(applyRoot(), applyId);
  const file = join(dir, 'manifest.json');
  mkdirSync(dir, { recursive: true });
  const save = () => writeFileAtomic(file, JSON.stringify(manifest, null, 2));
  save();

  for (const c of changes) {
    if (c.error) {
      failed.push({ target: c.target, reason: c.error });
      continue;
    }
    let entry: ManifestEntry | undefined;
    try {
      // Checked again here: the file may have been swapped for a symlink since plan().
      const now = unsafeNow(c.kind, c.target) ? { error: 'symlink' } : rebase(c);
      if (now === 'skip') continue;
      if ('error' in now) {
        failed.push({ target: c.target, reason: now.error });
        continue;
      }
      entry = { target: c.target, kind: c.kind, before: now.before, after: c.kind === 'skill-unlink' ? '' : now.after };
      // The user's own folder, replaced because they asked: kept, never deleted.
      if (entry.before === 'other') entry.before = MOVED + join(dir, 'replaced', String(entries.length), basename(c.target));
      // Recorded before the target is touched: whatever stops an apply (a crash, a full disk), all it did can be undone.
      // An entry for a change that never happened is harmless: undo finds the target as it was.
      entries.push(entry);
      save();
      if (c.kind === 'skill-link' || c.kind === 'skill-copy') putSkill(entry, symlink);
      else if (c.kind === 'skill-unlink') removePath(c.target);
      else if (entry.after === '' && c.kind !== 'gitignore') removeFile(c.target);
      else {
        mkdirSync(dirname(c.target), { recursive: true });
        writeFileAtomic(c.target, entry.after);
      }
    } catch (e) {
      // A skill that could not be put back stays recorded, so undo and uninstall can.
      if (entry && (!isSkill(entry.kind) || asBefore(entry))) entries.pop();
      failed.push({ target: c.target, reason: (e as Error).message });
    }
  }
  // Nothing was written after all: no apply to undo.
  if (!entries.length && failed.length) {
    try {
      rmSync(file, { force: true });
      rmdirSync(dir);
    } catch {
      /* a folder without a manifest is no apply */
    }
    return { applyId: '', failed };
  }
  try {
    save();
  } catch {
    // The disk filled up at the end: what was done is recorded already, only the last failures are not.
  }
  return { applyId, failed };
}

const isSkill = (kind: ApplyChange['kind']): boolean => kind === 'skill-link' || kind === 'skill-copy' || kind === 'skill-unlink';

/** Whether a skill entry's target is as it was before that apply (never changed, or put back already). */
function asBefore(e: ManifestEntry): boolean {
  if (!e.before?.startsWith(MOVED)) return skillState(e.target) === e.before;
  return !existsSync(e.before.slice(MOVED.length)) && !ourSkill(e.target);
}

/** Puts our skill in place: a link to its source or, where links are not allowed (Windows), a marked copy. */
function putSkill(entry: ManifestEntry, symlink: SymlinkFn): void {
  const { target, before, after } = entry;
  mkdirSync(dirname(target), { recursive: true });
  if (before?.startsWith(MOVED)) movePath(target, before.slice(MOVED.length));
  else if (before !== null) removePath(target);
  let copying = false;
  try {
    try {
      symlink(after, target, process.platform === 'win32' ? 'junction' : 'dir');
    } catch (e) {
      if (!['EPERM', 'EACCES', 'ENOTSUP'].includes((e as NodeJS.ErrnoException).code ?? '')) throw e;
      copying = true;
      cpSync(after, target, { recursive: true });
      writeFileSync(join(target, MANAGED), 'Managed by JustLikeMe\n');
      entry.kind = 'skill-copy';
    }
  } catch (e) {
    if (copying) removePath(target); // our own unfinished copy
    restoreSkill(target, before);
    throw e;
  }
}

/** Ignore lines an apply added to a file: the lines of `after` that `before` did not have. */
export function addedLines(e: Pick<ManifestEntry, 'before' | 'after'>): Set<string> {
  const had = new Set((e.before ?? '').split('\n'));
  return new Set(e.after.split('\n').filter((l) => l && !had.has(l)));
}

/**
 * Reverts an apply without destroying later work: targets a newer apply changed are skipped, and
 * files the user edited since are only reverted inside our managed block (or our ignore lines).
 */
export function undo(applyId: string): { skipped: string[] } {
  return withApplyLock(() => undoUnlocked(applyId));
}

function undoUnlocked(applyId: string): { skipped: string[] } {
  const me = readManifestsAll().manifests.find((m) => m.applyId === applyId);
  if (!me) throw new CoreError(404, `unknown apply ${applyId}`);
  if (me.undoneAt) throw new CoreError(409, `apply ${applyId} was already undone`);
  // Files a later apply (still in effect) wrote again are that apply's now.
  const newer = new Set(readManifests().filter((m) => m.at > me.at || (m.at === me.at && m.applyId > me.applyId)).flatMap((m) => m.entries.map((e) => e.target)));
  const skipped: string[] = [];

  for (const e of [...me.entries].reverse()) {
    let done = false;
    try {
      done = !newer.has(e.target) && revert(e);
    } catch (err) {
      // One file that cannot be written never keeps the others from going back.
      console.warn(`justlikeme: could not undo ${e.target}: ${(err as Error).message}`);
    }
    if (!done) skipped.push(e.target);
  }
  // Every file went back: the apply is undone for good (a partial undo can be tried again once the others are free).
  if (!skipped.length) writeFileAtomic(join(applyRoot(), me.applyId, 'manifest.json'), JSON.stringify({ ...me, undoneAt: new Date().toISOString() }, null, 2));
  return { skipped };
}

/** Whether a folder does not exist; one that cannot be looked at still counts as there. */
function isGone(dir: string): boolean {
  try {
    statSync(dir);
    return false;
  } catch (e) {
    return isMissing(e);
  }
}

/** The folder a target needs to mean anything: the project, or the agent's home (its skills' parent). */
function folderOf(e: ManifestEntry): string {
  const at = dirname(e.target);
  if (e.kind !== 'project-file' && e.kind !== 'rule-file') return isSkill(e.kind) ? dirname(at) : at;
  // Rule files sit in a folder of the agent's home, or two deep in a project (.claude/rules, .cursor/rules, .github/instructions).
  return inAgentHome(e.target) ? dirname(at) : dirname(dirname(at));
}

/** Puts one target of an apply back as it was; false when it is left alone (the user made it theirs, or it cannot be read). */
function revert(e: ManifestEntry): boolean {
  if (isSkill(e.kind)) return revertSkill(e);
  // A project or agent removed since is not made again. (The skill source is ours: always put back.)
  if (e.kind !== 'file' && isGone(folderOf(e))) return true;
  if (unsafeNow(e.kind, e.target)) return false;
  const now = readExact(e.target);
  if ('error' in now) return false;
  const current = now.text;
  if (current === e.before) return true;
  // The user deleted it since: it stays deleted.
  if (current === null && e.after !== '' && e.kind !== 'file') return true;
  const untouched = (current ?? '') === e.after;
  const whole = e.kind === 'file' || e.kind === 'project-file' || e.kind === 'rule-file';
  // A Cursor or path-rule file the user has since made their own (our marker gone) is theirs now.
  if (whole && e.kind !== 'file' && !untouched && !current?.includes(OURS)) return false;
  if (untouched || whole) {
    if (e.before === null) removeFile(e.target);
    else {
      mkdirSync(dirname(e.target), { recursive: true });
      writeFileAtomic(e.target, e.before);
    }
    return true;
  }
  if (e.kind === 'gitignore') {
    // Take out only the lines this apply added.
    const added = addedLines(e);
    if (added.size) writeFileAtomic(e.target, current!.split('\n').filter((l) => !added.has(l)).join('\n'));
    return true;
  }
  // A block the user edited around since: put back only the block as it was.
  const oldBody = blockBody(e.before);
  const r = oldBody === null ? removeBlock(current!) : replaceBlock(current, oldBody);
  if (!r.ok) return false;
  // In a file we made, the blank lines after our block only set the user's text off from it.
  const text = oldBody === null && !e.before ? r.text.replace(/^\n+/, '') : r.text;
  if (!text.trim() && e.before === null) removeFile(e.target);
  else writeFileAtomic(e.target, text);
  return true;
}

function revertSkill(e: ManifestEntry): boolean {
  if (asBefore(e)) return true;
  const moved = e.before?.startsWith(MOVED);
  // An agent removed since does not get its links back; a folder of the user's that we kept always goes back.
  if (!moved && isGone(folderOf(e))) return true;
  if (existsSync(e.target) || isSymlink(e.target)) {
    // Taken out by the apply, and something else is there now: the user's.
    if (e.kind === 'skill-unlink') return true;
    if (!ourSkill(e.target)) return false;
    removePath(e.target);
  }
  // Nothing to put back when the folder we kept was deleted from our data.
  if (moved && !existsSync(e.before!.slice(MOVED.length))) return true;
  mkdirSync(dirname(e.target), { recursive: true });
  restoreSkill(e.target, e.before);
  return true;
}

/**
 * Files apply wrote that are still there, by the newest apply that wrote each (for the Agents page to list what an
 * agent already has). Deleted targets and removed skills are left out.
 */
export function managedTargets(): { target: string; kind: ApplyChange['kind']; at: string }[] {
  const latest = new Map<string, { target: string; kind: ApplyChange['kind']; at: string; after: string }>();
  for (const m of readManifests()) for (const e of m.entries) latest.set(e.target, { target: e.target, kind: e.kind, at: m.at, after: e.after });
  return [...latest.values()]
    .filter((e) => e.after !== '' && e.kind !== 'skill-unlink' && (existsSync(e.target) || isSymlink(e.target)))
    .map(({ target, kind, at }) => ({ target, kind, at }));
}

/** Removing our skills (links into JustLikeMe's skill source, or copies we marked) from one skills folder; never others. */
export function skillUnlinks(dir: string): ApplyChange[] {
  if (!isDir(dir)) return [];
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return []; // not ours to list: the others still are
  }
  const out: ApplyChange[] = [];
  for (const name of names) {
    if (!name.startsWith('jlm-')) continue;
    const dest = join(dir, name);
    if (ourSkill(dest)) out.push({ target: dest, kind: 'skill-unlink', before: skillState(dest), after: '', agent: agentOf(dest) });
  }
  return out;
}

/** One apply's record, undone or not (the Apply page shows what it wrote). */
export function applyRecord(applyId: string): Manifest | undefined {
  return readManifestsAll().manifests.find((m) => m.applyId === applyId);
}

/** The rule lines an apply put into agents' files and took out, each with the agents (our own skill source left out). */
export function appliedLines(m: Pick<Manifest, 'entries'>): { added: Map<string, AgentChoice[]>; removed: Map<string, AgentChoice[]> } {
  const added = new Map<string, AgentChoice[]>();
  const removed = new Map<string, AgentChoice[]>();
  const note = (into: Map<string, AgentChoice[]>, l: string, agent: AgentChoice) => {
    const agents = into.get(l) ?? [];
    if (!agents.includes(agent)) into.set(l, [...agents, agent]);
  };
  for (const e of m.entries) {
    const agent = agentOf(e.target);
    if (agent === 'shared') continue;
    const lines = ruleLines(e);
    for (const l of lines.added) note(added, l, agent);
    for (const l of lines.removed) note(removed, l, agent);
  }
  return { added, removed };
}

/** Every apply, newest first: when, how many files it wrote, and how many rules it put in and took out. */
export function listApplies(): { applyId: string; at: string; entries: number; failed: number; added: number; removed: number; undoneAt?: string }[] {
  return readManifestsAll()
    .manifests.map((m) => {
      const { added, removed } = appliedLines(m);
      return { applyId: m.applyId, at: m.at, entries: m.entries.length, failed: m.failed.length, added: added.size, removed: removed.size, ...(m.undoneAt ? { undoneAt: m.undoneAt } : {}) };
    })
    .reverse();
}
