/**
 * Cline session source (its VS Code extension, CLI and JetBrains plugin). Format read 2026-12-10 in cline/cline main
 * @ 271201e0 (v4, the "SDK") and v3.89.2 @ e1bdeeff (the last before it):
 *   v4: <CLINE_SESSION_DATA_DIR | ~/.cline/data/sessions>/<id>/<id>.messages.json, a JSON object {version, agent:
 *     "lead" | "subagent" | "teammate", messages: [{id, role, content: string | blocks, ts (ms), metadata}]}, beside the
 *     manifest <id>.json {cwd, workspace_root, started_at, ended_at} (sdk/packages/core/src/services/session-data.ts,
 *     session-artifacts.ts). Subagents write <other stem>.messages.json in the same folder: not read.
 *     What was typed is inside <user_input mode="act">…</user_input> (CLI slash commands: <user_command slash="x">args
 *     </user_command>), preceded perhaps by <mode_notice>; @-mentions put <file_content path=…>, <folder_content>,
 *     <url_content>, <workspace_diagnostics>, <terminal_output>, <git_working_state>, <git_commit> blocks after it and
 *     "'src/a.ts' (see below for file content)" in it (shared/src/prompt/format.ts, apps/vscode/src/core/mentions).
 *     Not typed: a user message with a tool_result, metadata.displayRole system/status, metadata.kind compaction*,
 *     "[TASK RESUMPTION]…", <hook_context …>, the act-mode approval line.
 *   Before v4: <root>/tasks/<id>/ui_messages.json, an array of {ts, type: "say" | "ask", say, text}: say "task" is the
 *     first prompt and "user_feedback" every later one, both as typed; say "text" and "completion_result" are Cline's.
 *     The workspace is in <root>/state/taskHistory.json ([{id, cwdOnTaskInitialization}]). <root> is the VS Code
 *     extension's globalStorage (saoudrizwan.claude-dev) or, for the CLI and JetBrains, the data folder. v4 still reads
 *     these but never writes them; a task continued in v4 becomes a session with the same id (read once, from v4).
 */
import { existsSync } from 'node:fs';
import { readdir, readFile, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { clineDataHome, vscodeUserDirs } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';

/** Cline's VS Code extension id, the name of its globalStorage folder. */
const EXTENSION = 'saoudrizwan.claude-dev';
const SUFFIX = '.messages.json';

/** Where the typed words are: v4 wrappers, then the tags the older loop used for the prompt and later replies. */
const TYPED = /<user_input\b[^>]*>([\s\S]*?)<\/user_input>|<user_command slash="([^"]*)"[^>]*>([\s\S]*?)<\/user_command>/g;
const LEGACY_TYPED = /<(task|feedback|answer|user_message)>([\s\S]*?)<\/\1>/g;
/** Blocks Cline puts in a prompt that the user did not type: mentions' contents, notices, context. */
const CONTEXT = new RegExp(
  `<(${[
    'mode_notice', 'file_content', 'folder_content', 'url_content', 'workspace_diagnostics', 'terminal_output', 'git_working_state',
    'git_commit', 'environment_details', 'explicit_instructions', 'hook_context',
  ].join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`,
  'g',
);
const SEE_BELOW = /\s*\(see below for [a-z ]+\)/g;
const NOT_TYPED = ['[TASK RESUMPTION]', '<hook_context', 'The user approved switching to act mode.'];

/** What the user typed in a user message's text ('' when nothing). */
export function typedText(text: string): string {
  const t = text.trim();
  if (NOT_TYPED.some((p) => t.startsWith(p))) return '';
  let found = [...t.matchAll(TYPED)].map((m) => (m[1] !== undefined ? m[1] : `/${m[2]} ${m[3]}`));
  // A task from before v4, continued in v4, keeps the older tags.
  if (!found.length) found = [...t.matchAll(LEGACY_TYPED)].map((m) => m[2]!);
  const typed = (found.length ? found.join('\n\n') : t).replace(CONTEXT, '').replace(SEE_BELOW, '').trim();
  return typed.startsWith('<') ? '' : typed;
}

interface Block {
  type?: string;
  text?: string;
}
interface SdkMessage {
  id?: string;
  role?: string;
  content?: string | Block[];
  ts?: number;
  metadata?: { displayRole?: string; kind?: string };
}

const iso = (ms: unknown) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : '');
const readJson = async <T>(f: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await readFile(f, 'utf8')) as T;
  } catch {
    return undefined;
  }
};
async function dirs(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch {
    return [];
  }
}

/** The folders holding tasks from before v4: the data folder's (CLI, JetBrains) and VS Code's globalStorage. */
const legacyRoots = (home: string) => [home, ...vscodeUserDirs().map((u) => join(u, 'globalStorage', EXTENSION))];

async function readSdk(file: string): Promise<Session> {
  const dir = dirname(file);
  const id = basename(file, SUFFIX);
  const data = await readJson<{ agent?: string; messages?: SdkMessage[] }>(file);
  if (!data || !Array.isArray(data.messages)) throw new Error('not a Cline session');
  const manifest = (await readJson<{ cwd?: string; workspace_root?: string; started_at?: string; ended_at?: string }>(join(dir, `${id}.json`))) ?? {};
  // Only the lead agent's prompts come from the user; a subagent's or teammate's come from another agent.
  const typed = !data.agent || data.agent === 'lead';
  const messages: Message[] = [];
  data.messages.forEach((m, i) => {
    if (m?.role !== 'user' && m?.role !== 'assistant') return;
    const blocks = typeof m.content === 'string' ? [{ type: 'text', text: m.content }] : Array.isArray(m.content) ? m.content : [];
    const user = m.role === 'user';
    if (user && (blocks.some((b) => b?.type === 'tool_result') || m.metadata?.displayRole === 'system' || m.metadata?.displayRole === 'status')) return;
    if (m.metadata?.kind?.startsWith('compaction')) return;
    const text = blocks.filter((b) => b?.type === 'text' && typeof b.text === 'string').map((b) => b.text!).join('\n');
    const kept = user ? typedText(text) : text.trim();
    if (!kept) return;
    messages.push({ id: `${id}:${m.id ?? i}`, sessionId: id, role: m.role, text: kept, ts: iso(m.ts), isOriginal: user && typed });
  });
  const mtime = (await stat(file)).mtime.toISOString();
  return withTimes({
    id, agent: 'cline', file, project: manifest.workspace_root || manifest.cwd || '',
    startedAt: manifest.started_at || messages[0]?.ts || mtime, endedAt: manifest.ended_at || messages.at(-1)?.ts || mtime, messages,
  });
}

/** Each task's workspace from a root's history index, kept while the index is unchanged. */
const histories = new Map<string, { mtimeMs: number; cwd: Map<string, string> }>();
async function workspaceOf(root: string, id: string): Promise<string> {
  const f = join(root, 'state', 'taskHistory.json');
  const mtimeMs = await stat(f).then((s) => s.mtimeMs, () => -1);
  let h = histories.get(f);
  if (!h || h.mtimeMs !== mtimeMs) {
    const items = (await readJson<{ id?: string; cwdOnTaskInitialization?: string }[]>(f)) ?? [];
    h = { mtimeMs, cwd: new Map(Array.isArray(items) ? items.flatMap((t) => (t?.id && t.cwdOnTaskInitialization ? [[t.id, t.cwdOnTaskInitialization] as [string, string]] : [])) : []) };
    histories.set(f, h);
  }
  return h.cwd.get(id) ?? '';
}

async function readLegacy(file: string): Promise<Session> {
  const id = basename(dirname(file));
  const rows = await readJson<{ ts?: number; type?: string; say?: string; text?: string; partial?: boolean }[]>(file);
  if (!Array.isArray(rows)) throw new Error('not a Cline task');
  const messages: Message[] = [];
  rows.forEach((r, i) => {
    if (r?.type !== 'say' || r.partial || typeof r.text !== 'string') return;
    const user = r.say === 'task' || r.say === 'user_feedback';
    if (!user && r.say !== 'text' && r.say !== 'completion_result') return;
    const text = r.text.trim();
    if (text) messages.push({ id: `${id}:${r.ts ?? i}`, sessionId: id, role: user ? 'user' : 'assistant', text, ts: iso(r.ts), isOriginal: user });
  });
  const mtime = (await stat(file)).mtime.toISOString();
  const project = await workspaceOf(dirname(dirname(dirname(file))), id);
  return withTimes({ id, agent: 'cline', file, project, startedAt: messages[0]?.ts || mtime, endedAt: messages.at(-1)?.ts || mtime, messages });
}

export const clineSource: Source = {
  agent: 'cline',
  home: () => clineDataHome(),
  sessionsDir: 'sessions',

  async files(home: string): Promise<string[]> {
    const out: string[] = [];
    const sessions = process.env.CLINE_SESSION_DATA_DIR || join(home, 'sessions');
    const ids = new Set<string>();
    for (const id of await dirs(sessions)) {
      const f = join(sessions, id, `${id}${SUFFIX}`);
      if (existsSync(f)) {
        out.push(f);
        ids.add(id);
      }
    }
    for (const root of legacyRoots(home))
      for (const id of await dirs(join(root, 'tasks'))) {
        const f = join(root, 'tasks', id, 'ui_messages.json');
        if (ids.has(id) || !existsSync(f)) continue;
        out.push(f);
        ids.add(id);
      }
    return out;
  },

  parse: (file: string) => (file.endsWith(SUFFIX) ? readSdk(file) : readLegacy(file)),
};
