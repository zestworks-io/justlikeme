import { it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, utimesSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { scan } from '../src/indexer.js';
import { claudeCodeSource } from '../src/sources/claude-code.js';

const cwd = '/tmp/proj';
const L = (o: object) => JSON.stringify({ sessionId: 's1', cwd, ...o }) + '\n';
const user = (uuid: string, text: string, ts: string) => L({ type: 'user', uuid, timestamp: ts, message: { role: 'user', content: text } });
const asst = (uuid: string, content: unknown, ts: string) => L({ type: 'assistant', uuid, timestamp: ts, message: { role: 'assistant', content } });

it('a resumed read keeps the files edited for the prompt it reads again', async () => {
  const root = mkdtempSync(join(tmpdir(), 'jlm-rv-'));
  const home = join(root, 'claude'); const dir = join(home, 'projects', '-tmp-proj'); mkdirSync(dir, { recursive: true });
  const f = join(dir, 's1.jsonl');
  const db = openDb(join(root, 'jlm.db'));
  const sources = [{ ...claudeCodeSource, files: () => claudeCodeSource.files(home) }];
  writeFileSync(f,
    user('u1', 'please refactor the parser', '2026-12-01T00:00:00Z') +
    asst('a1', [{ type: 'text', text: 'Sure, editing.' }], '2026-12-01T00:00:01Z') +
    asst('a2', [{ type: 'tool_use', name: 'Edit', input: { file_path: '/tmp/proj/src/foo.ts' } }], '2026-12-01T00:00:02Z') +
    asst('a3', [{ type: 'text', text: 'Done.' }], '2026-12-01T00:00:03Z') +
    user('u2', 'no, always use tabs in this file', '2026-12-01T00:00:04Z'));
  await scan(db, { sources });
  const q = () => db.prepare("SELECT id, files FROM evidence ORDER BY ts").all();
  appendFileSync(f, asst('a4', [{ type: 'text', text: 'OK.' }], '2026-12-01T00:00:05Z'));
  const t = new Date(Date.now() + 5000); utimesSync(f, t, t);
  await scan(db, { sources });
  const full = await claudeCodeSource.parse(f);
  const u2 = full.messages.find((m) => m.id === 's1:u2');
  expect(u2?.files).toEqual(['src/foo.ts']);
  const stored = (q() as { id: string; files: string | null }[]).find((r) => r.id.endsWith('u2'));
  expect(JSON.parse(stored?.files ?? '[]')).toEqual(['src/foo.ts']);
});
