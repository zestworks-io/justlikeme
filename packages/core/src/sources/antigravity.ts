/**
 * Google Antigravity session source (the `agy` CLI, and the desktop app from 2.25).
 * Antigravity is closed source and does not document this format. It was taken on 2026-11-29 from community readers
 * checked against real files: agent-sessions (AntigravityTranscriptParser.swift, AntigravitySessionDiscovery.swift;
 * Antigravity 1.1.14) and agentgrep (agy 1.4.7).
 *   Layout: <gemini>/antigravity-cli/brain/<conversation-id>/.system_generated/logs/transcript.jsonl (the CLI) and
 *     <gemini>/antigravity/brain/<conversation-id>/… (the desktop app; older builds left only *.md artifacts there,
 *     which hold no messages and are not read). When both roots hold one conversation, the newer file is read.
 *     transcript_full.jsonl beside it has the same records with long tool output unclipped; not needed here.
 *   Lines: one step each, {step_index, source, type, status, created_at, content?, thinking?, tool_calls?,
 *     truncated_fields?}. A typed prompt is `USER_INPUT`, its `content` wrapped in <USER_REQUEST>…</USER_REQUEST> next
 *     to <ADDITIONAL_METADATA> and <USER_SETTINGS_CHANGE> blocks. A model turn is `PLANNER_RESPONSE`: `content` is the
 *     answer, `thinking` its reasoning (not kept), `tool_calls` [{name, args}]. Tool results and bookkeeping
 *     (CHECKPOINT, CONVERSATION_HISTORY, SYSTEM_MESSAGE, …) are other types and are not kept.
 *   No session id or folder on a line: the conversation folder is the id, and the project comes from
 *     <gemini>/antigravity-cli/history.jsonl ({workspace, conversationId, …} per prompt), else from the `Cwd` a
 *     run_command call was given. Tool arg values may themselves be JSON-encoded strings.
 */
import { readFile, readdir, stat } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readJsonl } from '../jsonl.js';
import { geminiHome } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, type SeenEdit } from './edits.js';

/** The brain roots inside the `.gemini` folder: the CLI's first, then the desktop app's. */
export const ANTIGRAVITY_ROOTS = ['antigravity-cli', 'antigravity'] as const;
const TRANSCRIPT = join('.system_generated', 'logs', 'transcript.jsonl');
/** Tools that write a file, and the arg naming it. */
const EDIT_TOOLS = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content']);

interface Step {
  step_index?: unknown;
  type?: unknown;
  created_at?: unknown;
  content?: unknown;
  tool_calls?: { name?: unknown; args?: Record<string, unknown> }[];
}

/** An arg value, decoded once when it is a JSON-encoded string ("\"/a/b\""). */
function argText(v: unknown): string {
  if (typeof v !== 'string') return '';
  if (v.startsWith('"')) {
    try {
      const d = JSON.parse(v) as unknown;
      if (typeof d === 'string') return d;
    } catch {
      /* not JSON: used as written */
    }
  }
  return v;
}

/** What the user typed: the inside of <USER_REQUEST>, else the text before any metadata block. */
export function typedText(content: string): string {
  const m = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
  if (m) return m[1].trim();
  return content.split(/<ADDITIONAL_METADATA>|<USER_SETTINGS_CHANGE>/)[0].trim();
}

/** Conversation id → workspace, from the CLI's prompt history. */
async function workspaces(gemini: string): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  try {
    for await (const { value } of readJsonl(join(gemini, 'antigravity-cli', 'history.jsonl'))) {
      const v = value as { workspace?: unknown; conversationId?: unknown };
      if (typeof v.conversationId === 'string' && typeof v.workspace === 'string' && v.workspace && !out.has(v.conversationId)) out.set(v.conversationId, v.workspace);
    }
  } catch {
    /* no history: the desktop app, or nothing typed yet */
  }
  return out;
}

const mtime = async (f: string) => (await stat(f)).mtimeMs;

export const antigravitySource: Source = {
  agent: 'antigravity',
  home: () => geminiHome(),
  sessionsDir: join('antigravity-cli', 'brain'),

  async files(home: string): Promise<string[]> {
    /** Conversation id → its newest transcript, across both roots. */
    const byId = new Map<string, { file: string; at: number }>();
    for (const root of ANTIGRAVITY_ROOTS) {
      let ids: string[] = [];
      try {
        ids = (await readdir(join(home, root, 'brain'), { withFileTypes: true })).filter((e) => e.isDirectory() && !e.name.startsWith('.')).map((e) => e.name);
      } catch {
        continue;
      }
      for (const id of ids) {
        const file = join(home, root, 'brain', id, TRANSCRIPT);
        try {
          const at = await mtime(file);
          const seen = byId.get(id);
          if (!seen || at > seen.at) byId.set(id, { file, at });
        } catch {
          /* artifacts only, no transcript */
        }
      }
    }
    return [...byId.values()].map((v) => v.file).sort();
  },

  async parse(file: string): Promise<Session> {
    // <gemini>/<root>/brain/<id>/.system_generated/logs/transcript.jsonl
    const convo = dirname(dirname(dirname(file)));
    const id = basename(convo);
    const gemini = dirname(dirname(dirname(convo)));
    const messages: Message[] = [];
    const edits: SeenEdit[] = [];
    let cwd = '';
    let n = 0;
    for await (const { value } of readJsonl(file)) {
      const s = value as Step;
      if (typeof s.type !== 'string') continue;
      const ts = typeof s.created_at === 'string' ? s.created_at : '';
      const key = typeof s.step_index === 'number' ? s.step_index : n;
      n++;
      if (s.type === 'USER_INPUT' && typeof s.content === 'string') {
        const text = typedText(s.content);
        if (text) messages.push({ id: `${id}:${key}`, sessionId: id, role: 'user', text, ts, isOriginal: true });
      } else if (s.type === 'PLANNER_RESPONSE') {
        const text = typeof s.content === 'string' ? s.content.trim() : '';
        if (text) messages.push({ id: `${id}:${key}`, sessionId: id, role: 'assistant', text, ts, isOriginal: false });
        for (const c of Array.isArray(s.tool_calls) ? s.tool_calls : []) {
          const args = c?.args && typeof c.args === 'object' ? c.args : {};
          if (c?.name === 'run_command' && !cwd) cwd = argText(args.Cwd);
          if (typeof c?.name === 'string' && EDIT_TOOLS.has(c.name)) {
            const path = argText(args.TargetFile);
            if (path) edits.push({ at: messages.length, path });
          }
        }
      }
    }
    const project = (await workspaces(gemini)).get(id) || cwd;
    attachEdits(messages, edits, project);
    const times = messages.map((m) => m.ts).filter(Boolean);
    return withTimes({ id, agent: 'antigravity', file, project, startedAt: times[0] ?? '', endedAt: times.at(-1) ?? '', messages });
  },
};
