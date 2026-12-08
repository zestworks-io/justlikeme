/**
 * OpenCode session source. Format verified 2026-11-29 (spec "Verified formats"): since 1.2 sessions live in SQLite
 * `$XDG_DATA_HOME/opencode/opencode.db` (tables session, message, part; message and part rows carry a JSON `data`);
 * older versions kept `storage/session/<project>/<id>.json`, `storage/message/<session>/*.json` and
 * `storage/part/<message>/*.json`. The database is read when it exists (it imported the JSON files once, which stay
 * on disk), the JSON files only without one. A session in the database is addressed as `<db>#<session id>`.
 * Sessions with a parent were started by an agent (subagents), so nothing in them was typed by the user.
 */
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { openReadOnly } from '../db.js';
import { opencodeDataHome } from '../paths.js';
import type { Message, Session, Source } from '../types.js';
import { withTimes } from './time.js';
import { attachEdits, patchFiles, type SeenEdit } from './edits.js';

const DB = 'opencode.db';
/** Tools that change a file, by their input field. */
const EDIT_TOOLS = new Set(['edit', 'write', 'multiedit']);

interface Msg {
  id: string;
  role?: string;
  time?: { created?: number };
}
interface Part {
  type?: string;
  text?: string;
  synthetic?: boolean;
  tool?: string;
  state?: { input?: { filePath?: string; patchText?: string } };
}

const iso = (ms: number | undefined) => (typeof ms === 'number' && Number.isFinite(ms) ? new Date(ms).toISOString() : '');

/** A session from its messages (oldest first) and each message's parts. */
function toSession(file: string, s: { id: string; directory: string; parent?: string | null; created?: number }, msgs: Msg[], parts: Map<string, Part[]>): Session {
  const messages: Message[] = [];
  const edits: SeenEdit[] = [];
  const typed = !s.parent;
  let endedAt = iso(s.created);
  for (const m of msgs) {
    const ps = parts.get(m.id) ?? [];
    for (const p of ps) {
      if (p.type !== 'tool' || !p.tool) continue;
      const input = p.state?.input;
      if (EDIT_TOOLS.has(p.tool) && input?.filePath) edits.push({ at: messages.length, path: input.filePath });
      else if (p.tool === 'patch' && input?.patchText) for (const f of patchFiles(input.patchText)) edits.push({ at: messages.length, path: f });
    }
    const text = ps.filter((p) => p.type === 'text' && !p.synthetic && typeof p.text === 'string').map((p) => p.text!).join('\n').trim();
    if (!text || (m.role !== 'user' && m.role !== 'assistant')) continue;
    const ts = iso(m.time?.created);
    if (ts) endedAt = ts;
    messages.push({ id: `${s.id}:${m.id}`, sessionId: s.id, role: m.role, text, ts, isOriginal: m.role === 'user' && typed });
  }
  attachEdits(messages, edits, s.directory);
  return withTimes({ id: s.id, agent: 'opencode', file, project: s.directory, startedAt: iso(s.created) || messages[0]?.ts || '', endedAt, messages });
}

function splitAddress(file: string): { db: string; id: string } | null {
  const i = file.lastIndexOf('#');
  return i > 0 && file.slice(0, i).endsWith(DB) ? { db: file.slice(0, i), id: file.slice(i + 1) } : null;
}

function readDbSession(db: string, id: string): Session {
  const conn = openReadOnly(db);
  try {
    const s = conn.prepare('SELECT id, directory, parent_id AS parent, time_created AS created FROM session WHERE id = ?').get(id) as
      | { id: string; directory: string; parent: string | null; created: number }
      | undefined;
    if (!s) throw new Error(`no session ${id}`);
    const msgs = (conn.prepare('SELECT id, data FROM message WHERE session_id = ? ORDER BY time_created, id').all(id) as { id: string; data: string }[]).map(
      (r) => ({ ...(JSON.parse(r.data) as Msg), id: r.id }),
    );
    const parts = new Map<string, Part[]>();
    for (const r of conn.prepare('SELECT message_id AS mid, data FROM part WHERE session_id = ? ORDER BY time_created, id').all(id) as { mid: string; data: string }[])
      parts.set(r.mid, [...(parts.get(r.mid) ?? []), JSON.parse(r.data) as Part]);
    return toSession(`${db}#${id}`, s, msgs, parts);
  } finally {
    conn.close();
  }
}

async function jsonFiles(dir: string): Promise<string[]> {
  try {
    return (await readdir(dir)).filter((n) => n.endsWith('.json')).sort().map((n) => join(dir, n));
  } catch {
    return [];
  }
}
const readJson = async <T>(f: string): Promise<T | undefined> => {
  try {
    return JSON.parse(await readFile(f, 'utf8')) as T;
  } catch {
    return undefined;
  }
};

async function readJsonSession(file: string): Promise<Session> {
  const s = await readJson<{ id?: string; directory?: string; parentID?: string; time?: { created?: number } }>(file);
  if (!s?.id) throw new Error('not an OpenCode session');
  const storage = join(file, '..', '..', '..');
  const msgs = (await Promise.all((await jsonFiles(join(storage, 'message', s.id))).map((f) => readJson<Msg>(f)))).filter((m): m is Msg => !!m?.id);
  msgs.sort((a, b) => (a.time?.created ?? 0) - (b.time?.created ?? 0) || a.id.localeCompare(b.id));
  const parts = new Map<string, Part[]>();
  for (const m of msgs) parts.set(m.id, (await Promise.all((await jsonFiles(join(storage, 'part', m.id))).map((f) => readJson<Part>(f)))).filter((p): p is Part => !!p));
  return toSession(file, { id: s.id, directory: s.directory ?? '', parent: s.parentID, created: s.time?.created }, msgs, parts);
}

export const opencodeSource: Source = {
  agent: 'opencode',
  home: () => opencodeDataHome(),
  sessionsDir: DB,

  async files(home: string): Promise<string[]> {
    const db = join(home, DB);
    if (existsSync(db)) {
      try {
        const conn = openReadOnly(db);
        try {
          return (conn.prepare('SELECT id FROM session ORDER BY time_created, id').all() as { id: string }[]).map((r) => `${db}#${r.id}`);
        } finally {
          conn.close();
        }
      } catch {
        return [];
      }
    }
    const out: string[] = [];
    const sessions = join(home, 'storage', 'session');
    let projects: string[] = [];
    try {
      projects = (await readdir(sessions)).sort();
    } catch {
      return out;
    }
    for (const p of projects) out.push(...(await jsonFiles(join(sessions, p))));
    return out;
  },

  async parse(file: string): Promise<Session> {
    const a = splitAddress(file);
    return a ? readDbSession(a.db, a.id) : readJsonSession(file);
  },

  async stat(file: string): Promise<{ mtimeMs: number; size: number }> {
    const a = splitAddress(file);
    if (!a) {
      const { stat } = await import('node:fs/promises');
      return stat(file);
    }
    const conn = openReadOnly(a.db);
    try {
      const r = conn.prepare('SELECT s.time_updated AS t, (SELECT COUNT(*) FROM part WHERE session_id = s.id) AS n FROM session s WHERE s.id = ?').get(a.id) as { t: number; n: number } | undefined;
      if (!r) throw new Error(`no session ${a.id} in ${basename(a.db)}`);
      return { mtimeMs: Number(r.t), size: Number(r.n) };
    } finally {
      conn.close();
    }
  },
};
