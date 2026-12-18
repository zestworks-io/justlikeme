import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, sep } from 'node:path';
import { readJsonlFrom } from '../jsonl.js';
import { claudeDesktopHome, claudeHome } from '../paths.js';
import type { Message, ResumeState, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, type SeenEdit } from './edits.js';
import { githubPost, MAX_POST, withFiles } from '../agentwritten.js';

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

/** Files a session wrote that are kept, the latest, for a post that sends one (`--body-file`). */
const WRITTEN_KEPT = 50;

/**
 * What an assistant entry's tool calls posted to GitHub (a `gh` command, a GitHub MCP tool), each with the files it
 * sends that the agent wrote (`--body-file`). `written` keeps what this session wrote to files, by path, as it goes.
 */
function postsIn(content: unknown, written: Map<string, string>): string[] {
  if (!Array.isArray(content)) return [];
  const out: string[] = [];
  for (const c of content as { type?: string; name?: string; input?: Record<string, unknown> }[]) {
    if (c?.type !== 'tool_use' || !c.name) continue;
    const { file_path: path, content: text, command } = c.input ?? {};
    if (c.name === 'Write' && typeof path === 'string' && typeof text === 'string') {
      // Only recent files, and only their start: a post sends a file it just wrote, and is found by its start.
      written.delete(path);
      written.set(path, text.slice(0, MAX_POST));
      if (written.size > WRITTEN_KEPT) written.delete(written.keys().next().value!);
    }
    const post = githubPost({ command: typeof command === 'string' ? command : undefined, tool: c.name, input: c.input });
    if (post) out.push(withFiles(post, written));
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

/**
 * Parts the IDE extensions (VS Code's, from its webview) add to a prompt as text parts of their own, beside what was
 * typed: the open file, the selected lines, a terminal's output, a browser tab, the browser tools' instructions.
 */
const IDE_PARTS = ['<ide_opened_file>', '<ide_selection>', '<ide_diagnostics>', '<terminal name="', '<browser tabGroupId="', '<browser_instruction>'];

function textOf(content: unknown): { text: string; hasToolResult: boolean } {
  if (typeof content === 'string') return { text: content, hasToolResult: false };
  if (!Array.isArray(content)) return { text: '', hasToolResult: false };
  let hasToolResult = false;
  const parts: string[] = [];
  for (const c of content as { type?: string; text?: string }[]) {
    if (c?.type === 'tool_result') hasToolResult = true;
    if (c?.type !== 'text' || typeof c.text !== 'string') continue;
    if (IDE_PARTS.some((p) => c.text!.trimStart().startsWith(p))) continue;
    parts.push(c.text);
  }
  return { text: parts.join('\n'), hasToolResult };
}

export const claudeCodeSource: Source = {
  agent: 'claude-code',
  home: () => claudeHome(),
  sessionsDir: 'projects',

  async files(home: string): Promise<string[]> {
    // Cowork sessions are Claude's too; read only with the real Claude home, never a folder a caller (a test) names.
    const cowork = home === claudeHome() ? await coworkFiles(join(claudeDesktopHome(), COWORK)) : [];
    const root = join(home, 'projects');
    let dirs: string[];
    try {
      dirs = await readdir(root);
    } catch {
      return cowork;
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
    return [...out, ...cowork];
  },

  async parse(file: string): Promise<Session> {
    return (await read(file)).session;
  },

  resume: read,
};

/** Where Claude's desktop app keeps Cowork sessions, inside claudeDesktopHome(). */
export const COWORK = 'local-agent-mode-sessions';

/** A Cowork session's record: `<…>/local_<id>.json`, beside the folder holding its transcripts. */
interface CoworkRecord {
  sessionId?: string;
  /** The transcript it continues now: a rewind starts a new one, with the earlier lines copied in. */
  cliSessionId?: string;
  userSelectedFolders?: unknown;
  title?: unknown;
}

const readRecord = async (file: string): Promise<CoworkRecord | null> => {
  try {
    const r = JSON.parse(await readFile(file, 'utf8'));
    return r && typeof r === 'object' ? (r as CoworkRecord) : null;
  } catch {
    return null;
  }
};

/**
 * Each Cowork session's current transcript: `<root>/<account>/<org>/local_<id>.json` names it (cliSessionId), in
 * `local_<id>/.claude/projects/<folder>/`. The forks a rewind left there repeat its prompts, so they are not read.
 */
export async function coworkFiles(root: string): Promise<string[]> {
  const out: string[] = [];
  const dirs = async (p: string) => (await readdir(p, { withFileTypes: true }).catch(() => [])).filter((d) => d.isDirectory()).map((d) => d.name).sort();
  for (const account of await dirs(root))
    for (const org of await dirs(join(root, account))) {
      const base = join(root, account, org);
      const names = (await readdir(base).catch(() => [] as string[])).sort();
      for (const n of names) {
        if (!/^local_[^.]+\.json$/.test(n)) continue;
        const cli = (await readRecord(join(base, n)))?.cliSessionId;
        if (typeof cli !== 'string' || !TRANSCRIPT.test(`${cli}.jsonl`)) continue;
        const projects = join(base, n.slice(0, -'.json'.length), '.claude', 'projects');
        for (const d of await dirs(projects)) {
          const names = await readdir(join(projects, d)).catch(() => [] as string[]);
          if (names.includes(`${cli}.jsonl`)) out.push(join(projects, d, `${cli}.jsonl`));
        }
      }
    }
  return out;
}

/** The record of the Cowork session a transcript belongs to; null for a Claude Code transcript. */
async function coworkRecordOf(file: string): Promise<CoworkRecord | null> {
  const parts = file.split(sep);
  const i = parts.lastIndexOf('.claude');
  if (i < 1 || !parts.includes(COWORK) || parts[i + 1] !== 'projects') return null;
  return readRecord(`${parts.slice(0, i).join(sep)}.json`);
}

/**
 * Reads a transcript; a Cowork one is made its session's: ids from the Cowork session (stable when a rewind starts a
 * new transcript, so a quote it copies is the same quote), the first folder picked for it as the project (none: no
 * project; its own outputs folder is not one), and its title when the transcript has none.
 */
async function read(file: string, from?: ResumeState): Promise<{ session: Session; state: TranscriptState }> {
  const rec = await coworkRecordOf(file);
  if (!rec) return readTranscript(file, from);
  const folders = Array.isArray(rec.userSelectedFolders) ? rec.userSelectedFolders.filter((f): f is string => typeof f === 'string' && !!f) : [];
  const project = folders[0] ?? '';
  // Edited files are kept only inside the folder picked (with none, only paths already relative).
  const r = await readTranscript(file, from, project);
  const s = r.session;
  const id = typeof rec.sessionId === 'string' && rec.sessionId ? rec.sessionId : s.id;
  const prefix = `${s.id}:`;
  const messages = s.messages.map((m) => ({ ...m, sessionId: id, id: m.id.startsWith(prefix) ? `${id}:${m.id.slice(prefix.length)}` : m.id }));
  return { ...r, session: { ...s, id, project, messages, title: s.title ?? nonEmpty(rec.title) } };
}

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
async function readTranscript(file: string, from?: ResumeState, projectOf?: string): Promise<{ session: Session; state: TranscriptState }> {
  const start: TranscriptState = from
    ? (from as TranscriptState)
    : { offset: 0, line: 0, sessionId: basename(file, '.jsonl'), project: '', startedAt: '', endedAt: '', custom: null, ai: null, context: '', edits: [] };
  let { sessionId, project, startedAt, endedAt, custom, ai } = start;
  const messages: Message[] = [];
  const edits: SeenEdit[] = [];
  const posts: string[] = [];
  const written = new Map<string, string>();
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
    if (e.type === 'assistant') {
      for (const path of editedIn(e.message?.content)) edits.push({ at: messages.length, path });
      posts.push(...postsIn(e.message?.content, written));
    }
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
  attachEdits(messages, edits, projectOf ?? project);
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
    ...(posts.length ? { posts } : {}),
  });
  return { session, state };
}
