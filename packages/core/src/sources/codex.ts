/**
 * Codex session source.
 * Format verified 2026-11-29 against github.com/openai/codex (main @ 8b2a4a40, release rust-v0.172.0):
 *   codex-rs/rollout/src/rollout_file_name.rs — sessions/YYYY/MM/DD/rollout-<ts>-<threadId>[_<rolloutId>].jsonl (a
 *     rewound thread continues in a new file with the same thread id, so the rollout id keeps sessions apart)
 *   codex-rs/rollout/src/lib.rs, recorder.rs  — archiving moves a rollout into the flat archived_sessions/ folder
 *   codex-rs/rollout/src/compression.rs       — rollouts may be compressed to `.jsonl.zst`; while both exist the
 *     plain file is the current one
 *   codex-rs/protocol/src/protocol.rs         — line shape {timestamp, type, payload}; SessionMeta {id, cwd, timestamp,
 *     source, thread_source, forked_from_id}; `source` {"subagent": …} or {"internal": …}, or "mcp" (Codex driven by
 *     another agent): none of those prompts were typed by the user
 *   codex-rs/rollout/src/policy.rs, protocol/src/items.rs — since paginated history (Aug 2026) a turn is recorded as
 *     event_msg item_completed with item {type: "UserMessage", content: [{type: "text", text}]} or {type:
 *     "AgentMessage", content: [{type: "Text", text}]}; older files have event_msg user_message / agent_message {message}
 *   codex-rs/core/src/session/mod.rs          — a fork copies its parent's records, then writes thread_settings_applied
 *   codex-rs/protocol/src/protocol.rs         — the IDE extension sends its context first ("# Context from my IDE
 *     setup:", open tabs, the selection), then USER_MESSAGE_BEGIN "## My request for Codex:" and what was typed; the
 *     rollout keeps all of it, and Codex strips up to the marker only to show it (strip_user_message_prefix)
 * `response_item` user messages also carry injected context (<environment_context>, AGENTS.md instructions), so they
 * are only a fallback for files with neither kind of event.
 */
import { readdir } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readJsonl } from '../jsonl.js';
import { codexHome } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, patchFiles, type SeenEdit } from './edits.js';
import { githubPost, inputText } from '../agentwritten.js';

type Parts = { type?: string; text?: string }[];
interface Line {
  timestamp?: string;
  type?: string;
  payload?: {
    type?: string;
    id?: string;
    cwd?: string;
    timestamp?: string;
    source?: unknown;
    thread_source?: string;
    forked_from_id?: string;
    message?: string;
    role?: string;
    name?: string;
    input?: string;
    arguments?: string;
    /** A local_shell_call's command. */
    action?: unknown;
    changes?: Record<string, unknown>;
    content?: Parts;
    item?: { type?: string; content?: Parts };
  };
}

const ROLLOUT = /^rollout-.*\.jsonl(\.zst)?$/;
/** The rollout id a rewound thread's later files carry after the thread id. */
const ROLLOUT_ID = /^rollout-.+-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}_([^.]+)\.jsonl/;

const textOf = (parts: Parts | undefined, kind: string) => (parts ?? []).filter((c) => c?.type === kind).map((c) => c.text ?? '').join('\n');

/** A session another agent or Codex itself drove: a subagent, an internal job (guardian, memory), or Codex as an MCP server. */
function notTypedByUser(source: unknown, threadSource: string | undefined): boolean {
  if (source === 'mcp') return true;
  if (source && typeof source === 'object' && ('subagent' in source || 'internal' in source)) return true;
  return threadSource !== undefined && threadSource !== 'user';
}

function isInjected(text: string): boolean {
  const t = text.trimStart();
  return t.startsWith('<') || t.startsWith('# AGENTS.md instructions');
}

async function walk(dir: string, out: string[], deep = true): Promise<void> {
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (deep) await walk(p, out);
    } else if (ROLLOUT.test(e.name) && !(e.name.endsWith('.zst') && entries.some((x) => x.name === e.name.slice(0, -4)))) out.push(p);
  }
}

const USER_MESSAGE_BEGIN = '## My request for Codex:';
/** What was typed: the text after the IDE extension's context, as Codex shows it (strip_user_message_prefix). */
export const typedPart = (text: string): string => {
  const at = text.indexOf(USER_MESSAGE_BEGIN);
  return (at < 0 ? text : text.slice(at + USER_MESSAGE_BEGIN.length)).trim();
};

export const codexSource: Source = {
  agent: 'codex',
  home: () => codexHome(),
  sessionsDir: 'sessions',

  async files(home: string): Promise<string[]> {
    const out: string[] = [];
    await walk(join(home, 'sessions'), out);
    await walk(join(home, 'archived_sessions'), out, false);
    return out;
  },

  async parse(file: string): Promise<Session> {
    let id = basename(file).replace(/\.jsonl(\.zst)?$/, '');
    let project = '';
    let startedAt = '';
    let endedAt = '';
    const rolloutId = ROLLOUT_ID.exec(basename(file))?.[1];
    let typedByUser = true;
    // A fork starts with a copy of its parent's records: they count only from thread_settings_applied on.
    let copied = false;
    const events: Message[] = [];
    const fallback: Message[] = [];
    let sawUserEvent = false;
    const edits: SeenEdit[] = [];
    const posts: string[] = [];
    /** A patch is reported as a tool call and as begin/end events: each file counts once per position. */
    const edit = (path: string) => {
      if (!edits.some((x) => x.at === events.length && x.path === path)) edits.push({ at: events.length, path });
    };

    for await (const { line, value } of readJsonl(file)) {
      const l = value as Line;
      const p = l?.payload;
      if (!p) continue;
      const ts = l.timestamp ?? '';
      if (l.type === 'session_meta') {
        if (p.id) id = rolloutId ? `${p.id}_${rolloutId}` : p.id;
        if (p.cwd) project = p.cwd;
        if (p.timestamp) startedAt = startedAt || p.timestamp;
        if (notTypedByUser(p.source, p.thread_source)) typedByUser = false;
        if (p.forked_from_id) copied = true;
        continue;
      }
      if (l.type === 'event_msg' && p.type === 'thread_settings_applied') copied = false;
      if (copied) continue;
      const push = (list: Message[], role: 'user' | 'assistant', text: string) => {
        const trimmed = role === 'user' ? typedPart(text) : text.trim();
        if (!trimmed) return;
        if (ts) {
          if (!startedAt) startedAt = ts;
          endedAt = ts;
        }
        list.push({ id: `${id}:${line}`, sessionId: id, role, text: trimmed, ts, isOriginal: role === 'user' && typedByUser });
      };
      if (l.type === 'response_item' && (p.type === 'custom_tool_call' || p.type === 'function_call' || p.type === 'local_shell_call') && p.name !== 'apply_patch') {
        const raw = p.arguments ?? p.input ?? (p.action === undefined ? '' : JSON.stringify(p.action));
        let input: unknown = raw;
        try {
          input = JSON.parse(raw);
        } catch {
          /* a plain-text input */
        }
        const post = githubPost({ command: inputText(input), tool: p.name, input });
        if (post) posts.push(post);
        continue;
      }
      if (l.type === 'response_item' && (p.type === 'custom_tool_call' || p.type === 'function_call') && p.name === 'apply_patch') {
        for (const f of patchFiles(p.input ?? p.arguments ?? '')) edit(f);
        continue;
      }
      if (l.type === 'event_msg' && (p.type === 'patch_apply_begin' || p.type === 'patch_apply_end') && p.changes && typeof p.changes === 'object') {
        for (const f of Object.keys(p.changes)) edit(f);
        continue;
      }
      if (l.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') {
        sawUserEvent = true;
        push(events, 'user', textOf(p.item.content, 'text'));
      } else if (l.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'AgentMessage') {
        push(events, 'assistant', textOf(p.item.content, 'Text'));
      } else if (l.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') {
        sawUserEvent = true;
        push(events, 'user', p.message);
      } else if (l.type === 'event_msg' && p.type === 'agent_message' && typeof p.message === 'string') {
        push(events, 'assistant', p.message);
      } else if (l.type === 'response_item' && p.type === 'message' && p.role === 'user' && Array.isArray(p.content)) {
        const text = textOf(p.content, 'input_text');
        if (!isInjected(text)) push(fallback, 'user', text);
      }
    }

    let messages = events;
    if (!sawUserEvent) messages = [...fallback, ...events].sort((a, b) => a.ts.localeCompare(b.ts));
    for (const m of messages) m.sessionId = id;
    // Edits are placed among the event messages; a file read only from the fallback has no positions for them.
    if (sawUserEvent) attachEdits(messages, edits, project);
    return withTimes({ id, agent: 'codex', file, project, startedAt, endedAt, messages, ...(posts.length ? { posts } : {}) });
  },
};
