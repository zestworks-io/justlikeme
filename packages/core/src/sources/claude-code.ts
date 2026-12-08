import { readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { readJsonlFrom } from '../jsonl.js';
import { claudeHome } from '../paths.js';
import type { Message, ResumeState, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, type SeenEdit } from './edits.js';

/** Tools that change a file, and the input field naming it. */
const EDIT_TOOLS: Record<string, string> = { Edit: 'file_path', Write: 'file_path', MultiEdit: 'file_path', NotebookEdit: 'notebook_path' };

/** Files an assistant entry's tool calls edit. */
function editedIn(content: unknown): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const c of content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
    const field = c?.type === 'tool_use' && c.name ? EDIT_TOOLS[c.name] : undefined;
    const path = field ? c.input?.[field] : undefined;
    if (typeof path === 'string' && path) out.push(path);
  }
  return out;
}

const INJECTED_PREFIXES = [
  '<command-name>', '<command-message>', '<command-args>', '<local-command-stdout>', '<local-command-stderr>',
  '<local-command-caveat>', '<system-reminder>', '<bash-input>', '<bash-stdout>', '<bash-stderr>', '<task-notification>',
  'Caveat:', 'This session is being continued', '[Request interrupted', '<browser_instruction>', '<user-prompt-submit-hook>',
];
/** Prompt sources that are not the user's own words: an accepted suggestion, or text Claude Code added. */
const NOT_THEIRS = new Set(['system', 'suggestion_accepted']);
/** Top-level transcripts only: `<session>.jsonl`, not set-aside copies (`.orphaned-…`) or subagents/ in a subfolder. */
const TRANSCRIPT = /^[^.]+\.jsonl$/;

interface Entry {
  type?: string;
  uuid?: string;
  sessionId?: string;
  cwd?: string;
  timestamp?: string;
  isMeta?: boolean;
  isSidechain?: boolean;
  isCompactSummary?: boolean;
  isVisibleInTranscriptOnly?: boolean;
  isApiErrorMessage?: boolean;
  /** Since 2026: who a user line came from (`human`, `task-notification`, `peer`) and how (`typed`, `queued`, `sdk`, …). */
  origin?: { kind?: string };
  promptSource?: string;
  message?: { role?: string; content?: unknown; model?: string };
  /** On `custom-title` (the user's /rename) and `ai-title` lines: the session's name. */
  customTitle?: unknown;
  aiTitle?: unknown;
}

function textOf(content: unknown): { text: string; hasToolResult: boolean } {
  if (typeof content === 'string') return { text: content, hasToolResult: false };
  if (!Array.isArray(content)) return { text: '', hasToolResult: false };
  let hasToolResult = false;
  const parts: string[] = [];
  for (const c of content as { type?: string; text?: string }[]) {
    if (c?.type === 'tool_result') hasToolResult = true;
    if (c?.type === 'text' && typeof c.text === 'string') parts.push(c.text);
  }
  return { text: parts.join('\n'), hasToolResult };
}

export const claudeCodeSource: Source = {
  agent: 'claude-code',
  home: () => claudeHome(),
  sessionsDir: 'projects',

  async files(home: string): Promise<string[]> {
    const root = join(home, 'projects');
    let dirs: string[];
    try {
      dirs = await readdir(root);
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const d of dirs.sort()) {
      let names: string[];
      try {
        names = await readdir(join(root, d));
      } catch {
        continue;
      }
      for (const n of names.sort()) if (TRANSCRIPT.test(n)) out.push(join(root, d, n));
    }
    return out;
  },

  async parse(file: string): Promise<Session> {
    return (await readTranscript(file)).session;
  },

  resume: readTranscript,
};

/**
 * Where the next read of a transcript starts: the line of the last prompt typed, so that prompt is read again with
 * what follows it (files its turn edits are written after it), and what was known just before that line.
 */
interface TranscriptState extends ResumeState {
  /** Lines before `offset`, so lines keep their numbers. */
  line: number;
  sessionId: string;
  project: string;
  startedAt: string;
  endedAt: string;
  custom: string | null;
  ai: string | null;
  /** The end of the agent's last words before that prompt: its context. */
  context: string;
  /** Files edited since the prompt before that one (attachEdits gives a prompt every edit since the previous prompt). */
  edits: string[];
}

/** More than the indexer keeps as a prompt's context (indexer.ts CONTEXT_CHARS), so its cut comes out the same. */
const CONTEXT_KEPT = 2000;

const nonEmpty = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);

/**
 * Reads a transcript, or only what was added since `from` (Claude Code only appends). Each read starts again at the
 * last prompt typed, so files edited in its turn are never missed; prompts are stored by id, so reading one again adds
 * nothing. The title: the user's /rename over Claude Code's own, the latest of each.
 */
async function readTranscript(file: string, from?: ResumeState): Promise<{ session: Session; state: TranscriptState }> {
  const start: TranscriptState = from
    ? (from as TranscriptState)
    : { offset: 0, line: 0, sessionId: basename(file, '.jsonl'), project: '', startedAt: '', endedAt: '', custom: null, ai: null, context: '', edits: [] };
  let { sessionId, project, startedAt, endedAt, custom, ai } = start;
  const messages: Message[] = [];
  const edits: SeenEdit[] = [];
  // Read again, the first prompt keeps the agent's words before it as its context, and the files edited just before it.
  if (start.context) messages.push({ id: `${sessionId}:context`, sessionId, role: 'assistant', text: start.context, ts: '', isOriginal: false });
  for (const path of start.edits) edits.push({ at: messages.length, path });
  let state = start;
  let lastAssistant = start.context;
  /** Edits from this index on came after the last prompt: the next prompt gets them all (attachEdits). */
  let sinceUser = 0;
  for await (const { line, value, offset } of readJsonlFrom(file, start.offset, start.line + 1)) {
    const e = value as Entry;
    if (!e || typeof e !== 'object') continue;
    const before = { sessionId, project, startedAt, endedAt, custom, ai };
    if (e.sessionId) sessionId = e.sessionId;
    if (!project && e.cwd) project = e.cwd;
    if (e.type === 'custom-title') custom = nonEmpty(e.customTitle) ?? custom;
    if (e.type === 'ai-title') ai = nonEmpty(e.aiTitle) ?? ai;
    if (e.type !== 'user' && e.type !== 'assistant') continue;
    if (e.isMeta || e.isSidechain || e.isCompactSummary || e.isVisibleInTranscriptOnly || e.isApiErrorMessage) continue;
    if (e.type === 'assistant' && e.message?.model === '<synthetic>') continue; // an error Claude Code wrote, not a reply
    if (e.type === 'assistant') for (const path of editedIn(e.message?.content)) edits.push({ at: messages.length, path });
    if (e.type === 'user' && e.origin && (e.origin.kind !== 'human' || NOT_THEIRS.has(e.promptSource ?? ''))) continue;
    const { text, hasToolResult } = textOf(e.message?.content);
    if (hasToolResult) continue;
    const trimmed = text.trim();
    if (!trimmed) continue;
    const isUser = e.type === 'user';
    if (isUser && INJECTED_PREFIXES.some((p) => trimmed.startsWith(p))) continue;
    if (isUser) state = { ...before, offset, line: line - 1, context: lastAssistant.slice(-CONTEXT_KEPT), edits: edits.slice(sinceUser).map((x) => x.path) };
    const ts = e.timestamp ?? '';
    if (ts) {
      if (!startedAt) startedAt = ts;
      endedAt = ts;
    }
    messages.push({
      id: `${sessionId}:${e.uuid ?? line}`,
      sessionId,
      role: isUser ? 'user' : 'assistant',
      text: trimmed,
      ts,
      isOriginal: isUser,
    });
    if (!isUser) lastAssistant = trimmed;
    else sinceUser = edits.length;
  }
  attachEdits(messages, edits, project);
  const session: Session = withTimes({
    id: sessionId,
    agent: 'claude-code',
    file,
    // Every line carries cwd; the folder name (cwd with non-alphanumerics as '-') cannot be decoded back reliably.
    project: project || basename(dirname(file)),
    startedAt,
    endedAt,
    messages,
    title: custom ?? ai,
  });
  return { session, state };
}
