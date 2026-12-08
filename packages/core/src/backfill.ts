/**
 * Edited files for evidence indexed before they were read (sources/edits.ts). The indexer skips unchanged session
 * files, so prompts stored by an older build have no files; this re-reads their sessions once, locally, with no model
 * calls, and fills them in. A prompt with none gets `[]`, so it is never looked at again.
 */
import { existsSync } from 'node:fs';
import type { Db } from './db.js';
import type { Source } from './types.js';

export async function backfillEditedFiles(db: Db, sources: readonly Source[]): Promise<{ sessions: number; updated: number }> {
  const rows = db
    .prepare(`SELECT DISTINCT s.id, s.agent, s.file FROM evidence e JOIN sessions s ON s.id = e.session_id WHERE e.kind = 'prompt' AND e.files IS NULL`)
    .all() as { id: string; agent: string; file: string }[];
  const set = db.prepare('UPDATE evidence SET files = ? WHERE id = ? AND files IS NULL');
  const rest = db.prepare("UPDATE evidence SET files = '[]' WHERE session_id = ? AND kind = 'prompt' AND files IS NULL");
  let updated = 0;
  for (const r of rows) {
    // An agent not read now (learning from it is off) is left for when it is.
    const source = sources.find((s) => s.agent === r.agent);
    if (!source) continue;
    try {
      const session = await source.parse(r.file);
      for (const m of session.messages) if (m.isOriginal && m.files?.length) updated += Number(set.run(JSON.stringify(m.files), m.id).changes);
    } catch {
      // Gone for good: its prompts get none. Unreadable for now (busy, locked): tried again next time.
      if (existsSync(r.file.split('#')[0])) continue;
    }
    rest.run(r.id);
  }
  return { sessions: rows.length, updated };
}
