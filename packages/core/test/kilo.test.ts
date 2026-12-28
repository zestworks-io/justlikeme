import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kiloSource } from '../src/sources/opencode.js';
import { kiloDataHome } from '../src/paths.js';
import { allSources } from '../src/sources/index.js';

const { DatabaseSync } = createRequire(import.meta.url)('node:sqlite') as typeof import('node:sqlite');

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'jlm-kilo-'));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

/** A kilo.db with OpenCode's tables (Kilo-Org/kilocode packages/core/src/session/sql.ts). */
function makeDb(): string {
  mkdirSync(home, { recursive: true });
  const file = join(home, 'kilo.db');
  const db = new DatabaseSync(file);
  db.exec(`CREATE TABLE session (id TEXT PRIMARY KEY, directory TEXT, parent_id TEXT, title TEXT, time_created INTEGER, time_updated INTEGER);
    CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);
    CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, time_updated INTEGER, data TEXT);`);
  // One transaction: each insert on its own is written through to the disk, which takes seconds on a slow one.
  db.exec('BEGIN');
  const t = 1765372800000;
  db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run('ses_a', '/work/shop', null, 'Lint', t, t + 9000);
  db.prepare('INSERT INTO session VALUES (?, ?, ?, ?, ?, ?)').run('ses_child', '/work/shop', 'ses_a', 'Sub', t + 1, t + 2);
  const msg = (id: string, session: string, at: number, role: string) =>
    db.prepare('INSERT INTO message VALUES (?, ?, ?, ?, ?)').run(id, session, t + at, t + at, JSON.stringify({ role, time: { created: t + at } }));
  const part = (id: string, m: string, session: string, at: number, data: object) =>
    db.prepare('INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)').run(id, m, session, t + at, t + at, JSON.stringify(data));
  msg('msg_1', 'ses_a', 1000, 'user');
  part('prt_1', 'msg_1', 'ses_a', 1000, { type: 'text', text: 'always run the linter first' });
  part('prt_2', 'msg_1', 'ses_a', 1001, { type: 'text', text: '<environment_details>…</environment_details>', synthetic: true });
  msg('msg_2', 'ses_a', 2000, 'assistant');
  part('prt_3', 'msg_2', 'ses_a', 2000, { type: 'text', text: 'Done.' });
  msg('msg_3', 'ses_a', 3000, 'user');
  part('prt_4', 'msg_3', 'ses_a', 3000, { type: 'text', text: 'You are reviewing… (the expanded command)', metadata: { kilo: { injected: { title: '/review src' } } } });
  msg('msg_4', 'ses_a', 4000, 'user');
  part('prt_5', 'msg_4', 'ses_a', 4000, { type: 'text', text: 'ship the release', ignored: true });
  msg('msg_5', 'ses_a', 5000, 'user');
  part('prt_6', 'msg_5', 'ses_a', 5000, { type: 'text', text: 'Continue if you have next steps', synthetic: false, metadata: { compaction_continue: true } });
  msg('msg_6', 'ses_child', 6000, 'user');
  part('prt_7', 'msg_6', 'ses_child', 6000, { type: 'text', text: 'find the lint config' });
  db.exec('COMMIT');
  db.close();
  return file;
}

describe('Kilo Code sessions', () => {
  it('lives in $XDG_DATA_HOME/kilo, else ~/.local/share/kilo', () => {
    expect(kiloDataHome({ XDG_DATA_HOME: '/x', HOME: '/h' })).toBe(join('/x', 'kilo'));
    expect(kiloDataHome({ HOME: '/h' })).toBe(join('/h', '.local', 'share', 'kilo'));
  });

  it("reads kilo.db: what was typed, a slash command as typed, never Kilo's own text or a subagent's prompt as the user's", async () => {
    const db = makeDb();
    const files = await kiloSource.files(home);
    expect(files).toEqual([`${db}#ses_a`, `${db}#ses_child`]);
    const s = await kiloSource.parse(files[0]!);
    expect(s).toMatchObject({ id: 'ses_a', agent: 'kilo', project: '/work/shop' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([
      ['user', 'always run the linter first', true],
      ['assistant', 'Done.', false],
      ['user', '/review src', true],
    ]);
    expect((await kiloSource.parse(files[1]!)).messages.every((m) => !m.isOriginal)).toBe(true);
  });

  it('has no sessions without kilo.db, and is registered', async () => {
    expect(await kiloSource.files(home)).toEqual([]);
    expect(allSources().map((x) => x.agent)).toContain('kilo');
  });
});
