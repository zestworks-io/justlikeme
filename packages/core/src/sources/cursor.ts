/**
 * Cursor session source (the agent in the Cursor IDE and the Cursor CLI). Best-effort: Cursor documents none of this,
 * so it follows what Cursor staff said on forum.cursor.com and how maintained exporters parse it (getagentseal/codeburn
 * src/providers/cursor-agent.ts, S2thend/cursor-history, yetone/magpie internal/sessions/cursor.go), read 2026-11-29.
 *   Transcripts are plain files under ~/.cursor/projects/<folder>/agent-transcripts/: <id>/<id>.jsonl now, a flat
 *   <id>.jsonl, or <id>.txt up to Cursor 2.4 (skipped when a JSONL of the same id exists); subagent runs sit in
 *   <id>/subagents/ and are skipped. Folders named by 13 digits or `empty-window` are not workspaces.
 *   <folder> is the workspace path with every run of non-alphanumerics as '-', trimmed (Cursor's slugifyPath): lossy,
 *   so it is matched against the folders on disk instead of decoded (resolveFolder).
 *   A JSONL row is {role: 'user' | 'assistant', message: {content: [{type: 'text', text} | {type: 'tool_use', …}]}};
 *   rows carry no time or id. What the user typed is inside <user_query>…</user_query>; the rest of a user row is
 *   context Cursor adds (<user_info>, <open_and_recently_viewed_files>, <system_reminder>…). Cursor stamps the prompt
 *   with <timestamp>Thursday, Sep 3, 2026, 6:52 AM (UTC-7)</timestamp>. The .txt form marks turns `user:` and `A:`.
 *   Tool outputs are not kept in transcripts at all.
 */
import { stat, readFile, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { folderSkips } from '../folders.js';
import { isDir, listDir } from '../fsutil.js';
import { readJsonl } from '../jsonl.js';
import { cursorHome } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';

const NOT_A_WORKSPACE = /^(\d{13}|empty-window)$/;
const QUERY = /<user_query>([\s\S]*?)<\/user_query>/g;
const STAMP = /<timestamp>([\s\S]*?)<\/timestamp>/;
/** Context blocks Cursor puts around a prompt (exporters strip the same ones when a row has no <user_query>). */
const CONTEXT = new RegExp(
  `<(${[
    'timestamp', 'user_info', 'project_layout', 'rules', 'always_applied_workspace_rules', 'agent_requestable_workspace_rules',
    'user_rules', 'agent_skills', 'available_skills', 'open_and_recently_viewed_files', 'system_reminder', 'git_status',
    'attached_files', 'system_notification', 'task_notification', 'agent_notification', 'image_files', 'manually_attached_skills',
    'external_links', 'in-app-browser-context', 'pasted_content', 'chat_selection',
  ].join('|')})\\b[^>]*>[\\s\\S]*?<\\/\\1>`,
  'g',
);
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

/** Cursor's folder name for a path segment: runs of non-alphanumerics as '-', trimmed. */
const slug = (name: string) => name.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').toLowerCase();

const folders = new Map<string, string>();
/**
 * The workspace a project folder name stands for: walks down from the filesystem root, taking each directory whose own
 * name, shortened as Cursor does, starts what is left of the folder name ('' when nothing on disk matches).
 */
export function resolveFolder(folder: string, from?: readonly string[]): string {
  // Walked from the drive (Windows: the name starts with it, `d-…`) or /, unless given folders to walk from.
  const fromDrive = !from && process.platform === 'win32';
  const roots = from ?? (fromDrive ? [`${folder[0]?.toUpperCase()}:\\`] : ['/']);
  const hit = folders.get(folder);
  if (hit !== undefined) return hit;
  const want = folder.toLowerCase();
  const walk = (dir: string, rest: string, depth: number): string | undefined => {
    if (!rest) return dir;
    if (depth > 40) return undefined;
    for (const name of listDir(dir)) {
      const s = slug(name);
      if (!s || !(rest === s || rest.startsWith(`${s}-`))) continue;
      const p = join(dir, name);
      if (!isDir(p)) continue;
      const found = walk(p, rest.slice(s.length + 1), depth + 1);
      if (found) return found;
    }
    return undefined;
  };
  const start = fromDrive ? want.slice(2) : want;
  const skips = folderSkips();
  const found = roots.map((r) => walk(r, start, 0)).find(Boolean) ?? '';
  // Not kept when a folder read as missing because macOS was still asking about it (folders.ts): the next scan looks again.
  if (folderSkips() === skips) folders.set(folder, found);
  return found;
}

/** A <timestamp> Cursor wrote ("Thursday, Sep 3, 2026, 6:52 AM (UTC-7)") as ISO, or undefined. */
export function stampTime(text: string): string | undefined {
  const m = /([A-Za-z]{3})[a-z]* (\d{1,2}), (\d{4}),? (\d{1,2}):(\d{2})\s*(AM|PM)?\s*\(UTC([+-]\d{1,2})?(?::?(\d{2}))?\)/i.exec(text);
  if (!m) return undefined;
  const month = MONTHS.indexOf(m[1]!.toLowerCase());
  if (month < 0) return undefined;
  const hour = !m[6] ? Number(m[4]) : (Number(m[4]) % 12) + (m[6].toUpperCase() === 'PM' ? 12 : 0);
  const sign = m[7]?.startsWith('-') ? -1 : 1;
  const offset = sign * (Math.abs(Number(m[7] ?? 0)) * 60 + Number(m[8] ?? 0));
  return new Date(Date.UTC(Number(m[3]), month, Number(m[2]), hour, Number(m[5])) - offset * 60_000).toISOString();
}

/** What the user typed in a user turn: the <user_query> blocks, else what is left once Cursor's context is taken out. */
function typed(text: string): string {
  const queries = [...text.matchAll(QUERY)].map((m) => m[1]!.trim()).filter(Boolean);
  if (queries.length) return queries.join('\n\n');
  const rest = text.replace(CONTEXT, '').trim();
  return rest.startsWith('<') ? '' : rest;
}

const textParts = (content: unknown): string =>
  typeof content === 'string'
    ? content
    : Array.isArray(content)
      ? (content as { type?: string; text?: string }[]).filter((c) => c?.type === 'text' && typeof c.text === 'string').map((c) => c.text).join('\n')
      : '';

/** Turns of a legacy .txt transcript: `user:` and `A:` start a turn; [Thinking] / [Tool …] lines are not text. */
function txtTurns(text: string): { role: 'user' | 'assistant'; text: string }[] {
  const out: { role: 'user' | 'assistant'; text: string[] }[] = [];
  for (const line of text.split('\n')) {
    const m = /^(user|A|assistant):\s?(.*)$/.exec(line);
    if (m) out.push({ role: m[1] === 'user' ? 'user' : 'assistant', text: [m[2]!] });
    else if (out.length && !/^\[(Thinking|Tool call|Tool result)\]/.test(line)) out.at(-1)!.text.push(line);
  }
  return out.map((t) => ({ role: t.role, text: t.text.join('\n').trim() }));
}

export const cursorSource: Source = {
  agent: 'cursor',
  home: () => cursorHome(),
  sessionsDir: 'projects',

  async files(home: string): Promise<string[]> {
    const out: string[] = [];
    let projects: string[] = [];
    try {
      projects = (await readdir(join(home, 'projects'))).filter((p) => !NOT_A_WORKSPACE.test(p)).sort();
    } catch {
      return out;
    }
    for (const p of projects) {
      const dir = join(home, 'projects', p, 'agent-transcripts');
      let entries;
      try {
        entries = await readdir(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      const jsonl = new Set<string>();
      for (const e of entries) {
        if (e.isDirectory()) {
          // <id>/<id>.jsonl (or transcript.jsonl); <id>/subagents/ is never read.
          for (const name of [`${e.name}.jsonl`, 'transcript.jsonl']) {
            const f = join(dir, e.name, name);
            if (await stat(f).then((s) => s.isFile(), () => false)) {
              out.push(f);
              jsonl.add(e.name);
              break;
            }
          }
        } else if (e.name.endsWith('.jsonl')) {
          out.push(join(dir, e.name));
          jsonl.add(e.name.slice(0, -6));
        }
      }
      for (const e of entries) if (e.isFile() && e.name.endsWith('.txt') && !jsonl.has(e.name.slice(0, -4))) out.push(join(dir, e.name));
    }
    return out.sort();
  },

  async parse(file: string): Promise<Session> {
    const stem = basename(file).replace(/\.(jsonl|txt)$/, '');
    const id = stem === 'transcript' ? basename(dirname(file)) : stem;
    let dir = dirname(file);
    while (basename(dir) !== 'agent-transcripts' && dirname(dir) !== dir) dir = dirname(dir);
    const folder = basename(dirname(dir));
    const project = resolveFolder(folder) || folder;
    const st = await stat(file);
    const mtime = st.mtime.toISOString();
    const turns: { role: 'user' | 'assistant'; text: string; line: number | string }[] = [];
    if (file.endsWith('.txt')) {
      // Ids by turn, apart from a JSONL's line ids, in case the same conversation is later found as JSONL.
      txtTurns(await readFile(file, 'utf8')).forEach((t, i) => turns.push({ ...t, line: `t${i + 1}` }));
    } else {
      for await (const { line, value } of readJsonl(file)) {
        const row = value as { role?: string; message?: { content?: unknown } };
        if (row?.role === 'user' || row?.role === 'assistant') turns.push({ role: row.role, text: textParts(row.message?.content), line });
      }
    }
    const messages: Message[] = [];
    let ts = '';
    for (const t of turns) {
      if (t.role === 'user') ts = stampTime(STAMP.exec(t.text)?.[1] ?? '') ?? ts;
      const text = t.role === 'user' ? typed(t.text) : t.text.trim();
      if (!text) continue;
      // A row before the first <timestamp> takes the session's start (withTimes), not the file's last change.
      messages.push({ id: `${id}:${t.line}`, sessionId: id, role: t.role, text, ts, isOriginal: t.role === 'user' });
    }
    // The start: the first stamp, else when the file was created (birthtime is 0 where the system keeps none).
    const first = messages.map((m) => m.ts).filter(Boolean).sort()[0];
    const startedAt = first ?? (st.birthtimeMs > 0 ? st.birthtime.toISOString() : mtime);
    return withTimes({ id, agent: 'cursor', file, project, startedAt, endedAt: mtime, messages });
  },
};
