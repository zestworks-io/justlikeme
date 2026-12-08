/**
 * Gemini CLI session source.
 * Format read 2026-11-28 from github.com/google-gemini/gemini-cli at v0.71.1 (stable; the same on main @ 60f8082b):
 *   packages/core/src/services/chatRecordingService.ts — sessions are <root>/tmp/<project>/chats/
 *     session-<YYYY-MM-DDTHH-MM>-<id8>.jsonl (whole-file `.json` up to v0.38; resuming one copies it to a `.jsonl` and
 *     keeps the old file, so the `.json` is skipped when its `.jsonl` exists); subagent sessions live in
 *     chats/<parentId>/ and are skipped. `/chat save` checkpoints and logs.json sit outside chats/ and are not read.
 *   packages/core/src/services/chatRecordingTypes.ts — JSONL: a metadata line {sessionId, startTime, kind?,
 *     directories?}, then message lines {id, timestamp, type, content, displayContent?}; `{"$set": {...}}` merges into
 *     the metadata (`$set.messages` replaces them all), `{"$patch": {id?, content?, updates?, removeIds?, orderIds?}}`
 *     edits or removes messages and moves `orderIds` to the end in that order, `{"$rewindTo": id}` drops that message
 *     and every later one (all of them when the id is unknown). A message id seen again replaces it in place.
 *   packages/core/src/config/projectRegistry.ts — each <project> folder holds `.project_root` with the absolute root;
 *     <root>/projects.json maps roots to folder names (folders were sha256 of the root before v0.29).
 *   packages/core/src/utils/paths.ts — <root> is `.gemini` under GEMINI_CLI_HOME, else the home folder.
 * JustLikeMe's own learning runs through Gemini CLI (runner/run.ts) are saved like any chat: their folder and their
 * session id prefix are skipped, so they are never read as the user's words.
 * Typed prompts are `user` messages: `displayContent` is what the user typed (`content` has @file text expanded).
 * Tool results are `user` messages too, with only functionResponse parts (no text). Gemini CLI also records text of
 * its own as `user` messages (shell-mode output, editor and workspace context, plan-mode notes, steering hints:
 * geminiChat.ts recordSyntheticMessage), and a `gemini` message may carry `thought` parts; none of it is kept.
 */
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readJsonl } from '../jsonl.js';
import { geminiHome } from '../paths.js';
import { GEMINI_RUN_PREFIX, geminiRunDir } from '../runner/run.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';

type Part = { text?: unknown; thought?: unknown };
type Content = string | Part | Part[] | undefined;
interface ChatRecord {
  id?: unknown;
  timestamp?: unknown;
  type?: unknown;
  content?: Content;
  displayContent?: Content;
}
interface Meta {
  sessionId?: string;
  startTime?: string;
  lastUpdated?: string;
  kind?: string;
  projectHash?: string;
  directories?: string[];
  messages?: ChatRecord[];
}

const SESSION = /^session-.+\.jsonl?$/;
/** Gemini CLI's own slash commands (packages/cli/src/ui/commands): a message starting with one is not a prompt. */
const COMMANDS = [
  'about', 'agents', 'auth', 'bug', 'chat', 'clear', 'compress', 'copy', 'corgi', 'dir', 'directory', 'docs', 'editor',
  'exit', 'extensions', 'help', 'hooks', 'ide', 'init', 'mcp', 'memory', 'model', 'permissions', 'policies', 'privacy',
  'quit', 'restore', 'resume', 'settings', 'setup-github', 'skills', 'stats', 'terminal-setup', 'theme', 'tools', 'vim',
];
/**
 * Not the user's words: injected context, text Gemini CLI records as the user (shell mode, editor and workspace context,
 * plan mode, steering), or one of its own commands. Local commands are never recorded anyway, and "/tmp is full" is a
 * prompt, so only Gemini CLI's command names count.
 */
const NOT_TYPED = new RegExp(
  '^(' +
    [
      '<session_context>', '<hook_context>', 'I ran the following shell command:', "Here is the user's editor context",
      '- \\*\\*Workspace Directories:\\*\\*', 'User has manually exited Plan Mode\\.', 'Plan approved\\. Switching to',
      'User steering update:', 'User hints:', `/(${COMMANDS.join('|')})(\\s|$)`, '\\?$',
    ].join('|') +
    ')',
);

/** The text parts of a message, joined; '' when it has none (a tool result). */
function textOf(c: Content): string {
  if (typeof c === 'string') return c;
  const parts = Array.isArray(c) ? c : c ? [c] : [];
  return parts.map((p) => (typeof p?.text === 'string' && !p.thought ? p.text : '')).join('\n');
}

/** Replays a session file's lines into its metadata and messages, in order. */
async function replay(file: string): Promise<{ meta: Meta; messages: ChatRecord[] }> {
  if (file.endsWith('.json')) {
    // A file caught mid-write throws: the scan skips it and reads it again next time (indexer.ts).
    const whole = JSON.parse(await readFile(file, 'utf8')) as Meta;
    return { meta: whole, messages: Array.isArray(whole.messages) ? whole.messages : [] };
  }
  const meta: Meta = {};
  let messages = new Map<string, ChatRecord>();
  for await (const { value } of readJsonl(file)) {
    type Update = { id?: string; content?: Content };
    const v = value as { $set?: Meta; $patch?: Update & { updates?: Update[]; removeIds?: string[]; orderIds?: string[] }; $rewindTo?: string } & ChatRecord & Meta;
    if (v.$set && typeof v.$set === 'object') {
      if (Array.isArray(v.$set.messages)) messages = new Map(v.$set.messages.filter((m) => typeof m?.id === 'string').map((m) => [m.id as string, m]));
      Object.assign(meta, { ...v.$set, messages: undefined });
    } else if (v.$patch && typeof v.$patch === 'object') {
      const p = v.$patch;
      for (const u of [p, ...(Array.isArray(p.updates) ? p.updates : [])])
        if (typeof u?.id === 'string' && messages.has(u.id) && u.content !== undefined) messages.set(u.id, { ...messages.get(u.id), content: u.content });
      for (const id of p.removeIds ?? []) messages.delete(id);
      if (Array.isArray(p.orderIds)) {
        const moved = p.orderIds.filter((id) => messages.has(id));
        messages = new Map([...[...messages].filter(([id]) => !moved.includes(id)), ...moved.map((id) => [id, messages.get(id)!] as const)]);
      }
    } else if (typeof v.$rewindTo === 'string') {
      const ids = [...messages.keys()];
      const at = ids.indexOf(v.$rewindTo);
      for (const id of ids.slice(Math.max(at, 0))) messages.delete(id);
    } else if (typeof v.id === 'string') {
      messages.set(v.id, v); // a message seen again replaces the earlier one where it was
    } else if (typeof v.sessionId === 'string') Object.assign(meta, v);
  }
  return { meta, messages: [...messages.values()] };
}

/** The project root of a `tmp/<project>` folder: its `.project_root`, else projects.json, else a sha256 folder name of a known root. */
async function projectRootOf(projectDir: string, home: string, hash?: string): Promise<string> {
  try {
    const root = (await readFile(join(projectDir, '.project_root'), 'utf8')).trim();
    if (root) return root;
  } catch {
    /* older layout */
  }
  try {
    const { projects } = JSON.parse(await readFile(join(home, 'projects.json'), 'utf8')) as { projects?: Record<string, string> };
    const name = basename(projectDir);
    const root = Object.entries(projects ?? {}).find(([, slug]) => slug === name || slug === hash)?.[0];
    if (root) return root;
    // Before v0.29 the folder was named sha256(root): find the registered root that hashes to it.
    const hashed = Object.keys(projects ?? {}).find((r) => createHash('sha256').update(r).digest('hex') === name);
    if (hashed) return hashed;
  } catch {
    /* no registry */
  }
  return '';
}

export const geminiSource: Source = {
  agent: 'gemini',
  home: () => geminiHome(),
  sessionsDir: 'tmp',
  takesBack: true,

  async files(home: string): Promise<string[]> {
    const out: string[] = [];
    let projects: string[] = [];
    try {
      projects = (await readdir(join(home, 'tmp'), { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    } catch {
      return out;
    }
    const runDir = geminiRunDir();
    // Gemini CLI records the folder it ran in resolved; JustLikeMe's home may sit behind a symlink.
    const runs = new Set([runDir, existsSync(runDir) ? realpathSync(runDir) : runDir]);
    for (const p of projects) {
      try {
        // JustLikeMe's own runs are not the user's chats.
        if (runs.has(readFileSync(join(home, 'tmp', p, '.project_root'), 'utf8').trim())) continue;
      } catch {
        /* older layout: no .project_root */
      }
      try {
        // Only files directly in chats/: subagent sessions sit in chats/<parentSessionId>/.
        const names = (await readdir(join(home, 'tmp', p, 'chats'), { withFileTypes: true })).filter((e) => e.isFile() && SESSION.test(e.name)).map((e) => e.name);
        // A resumed whole-file session was copied to `<name>.jsonl`; the old `.json` is the same session.
        for (const n of names) if (!(n.endsWith('.json') && names.includes(`${n}l`))) out.push(join(home, 'tmp', p, 'chats', n));
      } catch {
        /* a project with no chats */
      }
    }
    return out.sort();
  },

  async parse(file: string): Promise<Session> {
    const { meta, messages: records } = await replay(file);
    const id = meta.sessionId ?? basename(file).replace(/\.jsonl?$/, '');
    const projectDir = dirname(dirname(file));
    const project = (await projectRootOf(projectDir, dirname(dirname(projectDir)), meta.projectHash)) || meta.directories?.[0] || '';
    const typedByUser = meta.kind !== 'subagent';
    // A JustLikeMe learning run left behind (its file is deleted after the run): none of it is the user's.
    if (id.startsWith(GEMINI_RUN_PREFIX)) return withTimes({ id, agent: 'gemini', file, project, startedAt: meta.startTime ?? '', endedAt: meta.lastUpdated ?? '', messages: [] });
    const messages: Message[] = [];
    for (const r of records) {
      if (typeof r.id !== 'string' || (r.type !== 'user' && r.type !== 'gemini')) continue;
      const user = r.type === 'user';
      const text = textOf(user ? (r.displayContent ?? r.content) : r.content).trim();
      if (!text || (user && NOT_TYPED.test(text))) continue;
      messages.push({ id: `${id}:${r.id}`, sessionId: id, role: user ? 'user' : 'assistant', text, ts: typeof r.timestamp === 'string' ? r.timestamp : '', isOriginal: user && typedByUser });
    }
    const times = messages.map((m) => m.ts).filter(Boolean);
    return withTimes({ id, agent: 'gemini', file, project, startedAt: meta.startTime ?? times[0] ?? '', endedAt: meta.lastUpdated ?? times.at(-1) ?? '', messages });
  },
};
