/**
 * GitHub Copilot session source. Formats verified 2026-11-29 (spec "Verified formats"):
 * - Copilot CLI and VS Code's default Copilot agent: `<COPILOT_HOME|~/.copilot>/session-state/<id>/events.jsonl`, one
 *   event per line {id, timestamp, type, data}: `session.start` (data.context.cwd, startTime), `user.message`
 *   (data.content), `assistant.message` (data.content), `tool.execution_start` (toolName, arguments.path) and
 *   `tool.execution_complete` (fileEdits[].path). Before 1.0 a flat `session-state/<id>.jsonl`.
 * - VS Code's in-editor chat: `<User>/workspaceStorage/<hash>/chatSessions/<id>.json` (ISerializableChatData v3) or
 *   `.jsonl` (a change log: kind 0 snapshot, 1 set, 2 push, 3 delete, replayed in order); the folder is in the
 *   storage's workspace.json. Edits are `textEditGroup` response parts and `editedFileEvents`.
 */
import { readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJsonl } from '../jsonl.js';
import { copilotHome, vscodeUserDirs } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, patchFiles, type SeenEdit } from './edits.js';

/** Copilot CLI tools that change a file. */
const CLI_EDIT_TOOLS = new Set(['edit', 'create', 'str_replace_editor', 'insert', 'write']);

async function list(dir: string): Promise<{ name: string; dir: boolean }[]> {
  try {
    return (await readdir(dir, { withFileTypes: true })).map((e) => ({ name: e.name, dir: e.isDirectory() })).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}

const iso = (ms: unknown) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : '');
const pathOfUri = (u: unknown): string | undefined => {
  const o = u as { fsPath?: string; path?: string; scheme?: string } | undefined;
  if (typeof o?.fsPath === 'string') return o.fsPath;
  return o?.scheme === 'file' && typeof o.path === 'string' ? o.path : undefined;
};

async function parseCli(file: string): Promise<Session> {
  let id = basename(file) === 'events.jsonl' ? basename(dirname(file)) : basename(file, '.jsonl');
  let project = '';
  let startedAt = '';
  let endedAt = '';
  const messages: Message[] = [];
  const edits: SeenEdit[] = [];
  const edit = (path: unknown) => {
    if (typeof path === 'string' && path && !edits.some((e) => e.at === messages.length && e.path === path)) edits.push({ at: messages.length, path });
  };
  for await (const { line, value } of readJsonl(file)) {
    const e = value as { timestamp?: string; type?: string; data?: Record<string, unknown> };
    const d = e?.data ?? {};
    const ts = e?.timestamp ?? '';
    if (e?.type === 'session.start') {
      if (typeof d.sessionId === 'string') id = d.sessionId;
      const ctx = d.context as { cwd?: string } | undefined;
      if (ctx?.cwd) project = ctx.cwd;
      if (typeof d.startTime === 'string') startedAt = d.startTime;
      continue;
    }
    if (e?.type === 'tool.execution_start' && typeof d.toolName === 'string') {
      const args = (d.arguments ?? {}) as Record<string, unknown>;
      if (CLI_EDIT_TOOLS.has(d.toolName)) edit(args.path ?? args.file_path);
      else if (d.toolName === 'apply_patch') for (const f of patchFiles(String(args.input ?? args.patch ?? ''))) edit(f);
      continue;
    }
    if (e?.type === 'tool.execution_complete' && Array.isArray(d.fileEdits)) {
      for (const f of d.fileEdits as { path?: string }[]) edit(f?.path);
      continue;
    }
    if ((e?.type === 'user.message' || e?.type === 'assistant.message') && typeof d.content === 'string' && d.content.trim()) {
      if (ts) {
        if (!startedAt) startedAt = ts;
        endedAt = ts;
      }
      const user = e.type === 'user.message';
      messages.push({ id: `${id}:${line}`, sessionId: id, role: user ? 'user' : 'assistant', text: d.content.trim(), ts, isOriginal: user });
    }
  }
  for (const m of messages) m.sessionId = id;
  attachEdits(messages, edits, project);
  return withTimes({ id, agent: 'copilot', file, project, startedAt, endedAt, messages });
}

type Path = (string | number)[];
/** Replays a VS Code chat change log into the session object; a line it cannot apply ends the replay. */
async function replay(file: string): Promise<Record<string, unknown> | undefined> {
  let root: Record<string, unknown> | undefined;
  const at = (k: Path) => k.reduce<unknown>((o, key) => (o && typeof o === 'object' ? (o as Record<string | number, unknown>)[key] : undefined), root);
  for await (const { value } of readJsonl(file)) {
    const op = value as { kind?: number; k?: Path; v?: unknown; i?: number };
    if (op?.kind === 0 && op.v && typeof op.v === 'object') {
      root = op.v as Record<string, unknown>;
      continue;
    }
    if (!root || !Array.isArray(op?.k) || !op.k.length) break;
    // Never walk into an object's prototype (a crafted file could otherwise change every object).
    if (op.k.some((key) => key === '__proto__' || key === 'constructor' || key === 'prototype')) continue;
    const parent = at(op.k.slice(0, -1)) as Record<string | number, unknown> | undefined;
    const key = op.k[op.k.length - 1];
    if (!parent || typeof parent !== 'object') break;
    if (op.kind === 1) parent[key] = op.v;
    else if (op.kind === 2) {
      const arr = Array.isArray(parent[key]) ? (parent[key] as unknown[]) : (parent[key] = []) as unknown[];
      if (typeof op.i === 'number') arr.length = Math.min(arr.length, op.i);
      if (Array.isArray(op.v)) arr.push(...op.v);
    } else if (op.kind === 3) delete parent[key];
    else break;
  }
  return root;
}

async function workspaceFolder(sessionFile: string): Promise<string> {
  try {
    const ws = JSON.parse(await readFile(join(dirname(dirname(sessionFile)), 'workspace.json'), 'utf8')) as { folder?: string };
    if (!ws.folder?.startsWith('file:')) return '';
    try {
      return fileURLToPath(ws.folder);
    } catch {
      return decodeURIComponent(new URL(ws.folder).pathname); // on Windows, a POSIX path from another machine
    }
  } catch {
    return '';
  }
}

async function parseVscode(file: string): Promise<Session> {
  let data: Record<string, unknown> | undefined;
  if (file.endsWith('.jsonl')) data = await replay(file);
  else {
    try {
      data = JSON.parse(await readFile(file, 'utf8')) as Record<string, unknown>;
    } catch {
      data = undefined;
    }
  }
  const id = typeof data?.sessionId === 'string' ? data.sessionId : basename(file).replace(/\.jsonl?$/, '');
  const project = await workspaceFolder(file);
  const messages: Message[] = [];
  const edits: SeenEdit[] = [];
  let startedAt = iso(data?.creationDate);
  let endedAt = startedAt;
  const requests = Array.isArray(data?.requests) ? (data.requests as Record<string, unknown>[]) : [];
  requests.forEach((r, n) => {
    const msg = r?.message as { text?: string } | string | undefined;
    const text = (typeof msg === 'string' ? msg : msg?.text ?? '').trim();
    const ts = iso(r?.timestamp);
    if (ts) {
      if (!startedAt) startedAt = ts;
      endedAt = ts;
    }
    if (text) messages.push({ id: `${id}:${r.requestId ?? n}`, sessionId: id, role: 'user', text, ts, isOriginal: true });
    const parts = Array.isArray(r?.response) ? (r.response as Record<string, unknown>[]) : [];
    const said = parts.filter((p) => !p?.kind && typeof p?.value === 'string').map((p) => p.value as string).join('').trim();
    for (const p of parts) if (p?.kind === 'textEditGroup' || (p?.kind === 'codeblockUri' && p.isEdit)) {
      const path = pathOfUri(p.uri);
      if (path) edits.push({ at: messages.length, path });
    }
    for (const ev of Array.isArray(r?.editedFileEvents) ? (r.editedFileEvents as { uri?: unknown }[]) : []) {
      const path = pathOfUri(ev?.uri);
      if (path) edits.push({ at: messages.length, path });
    }
    if (said) messages.push({ id: `${id}:${r.responseId ?? `${n}-reply`}`, sessionId: id, role: 'assistant', text: said, ts, isOriginal: false });
  });
  attachEdits(messages, edits, project);
  return withTimes({ id, agent: 'copilot', file, project, startedAt, endedAt, messages });
}

export const copilotSource: Source = {
  agent: 'copilot',
  home: () => copilotHome(),
  sessionsDir: 'session-state',

  async files(home: string): Promise<string[]> {
    const out: string[] = [];
    const state = join(home, 'session-state');
    for (const e of await list(state)) {
      if (e.dir && (await list(join(state, e.name))).some((x) => x.name === 'events.jsonl')) out.push(join(state, e.name, 'events.jsonl'));
      else if (!e.dir && e.name.endsWith('.jsonl')) out.push(join(state, e.name));
    }
    for (const user of vscodeUserDirs()) {
      const ws = join(user, 'workspaceStorage');
      for (const h of await list(ws)) {
        if (!h.dir) continue;
        for (const f of await list(join(ws, h.name, 'chatSessions'))) if (!f.dir && /\.jsonl?$/.test(f.name)) out.push(join(ws, h.name, 'chatSessions', f.name));
      }
    }
    return out;
  },

  async parse(file: string): Promise<Session> {
    return file.includes(`${'chatSessions'}`) ? parseVscode(file) : parseCli(file);
  },
};
