import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { claudeCodeSource } from '../src/sources/claude-code.js';
import { codexSource } from '../src/sources/codex.js';
import { attachEdits } from '../src/sources/edits.js';
import { scan } from '../src/indexer.js';
import { batches } from '../src/distill/batch.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { extract, listCandidates } from '../src/distill/extract.js';
import { backfillEditedFiles } from '../src/backfill.js';
import type { Message } from '../src/types.js';

let tmp: string;
const PROJ = '/tmp/jlm-edits-proj';
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jlm-edits-'));
});
afterEach(() => rmSync(tmp, { recursive: true, force: true }));

const jsonl = (file: string, lines: unknown[]) => {
  mkdirSync(join(file, '..'), { recursive: true });
  writeFileSync(file, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
  return file;
};

/** A Claude Code transcript: the agent edits App.tsx, the user corrects it, the agent edits theme.ts. */
function claudeSession(dir: string) {
  const base = { sessionId: 's1', cwd: PROJ };
  return jsonl(join(dir, 'projects', '-tmp-jlm-edits-proj', 's1.jsonl'), [
    { ...base, type: 'user', uuid: 'u1', timestamp: '2026-11-20T10:00:00Z', message: { role: 'user', content: 'make the header blue' } },
    { ...base, type: 'assistant', uuid: 'a1', timestamp: '2026-11-20T10:00:05Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Edit', input: { file_path: `${PROJ}/packages/ui/src/App.tsx`, old_string: 'a', new_string: 'b' } }] } },
    { ...base, type: 'user', uuid: 'r1', timestamp: '2026-11-20T10:00:06Z', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } },
    { ...base, type: 'assistant', uuid: 'a2', timestamp: '2026-11-20T10:00:07Z', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] } },
    { ...base, type: 'user', uuid: 'u2', timestamp: '2026-11-20T10:01:00Z', message: { role: 'user', content: 'always use the design tokens, never raw hex colors' } },
    { ...base, type: 'assistant', uuid: 'a3', timestamp: '2026-11-20T10:01:05Z', message: { role: 'assistant', content: [{ type: 'tool_use', id: 't2', name: 'Write', input: { file_path: `${PROJ}/packages/ui/src/theme.ts`, content: 'x' } }, { type: 'tool_use', id: 't3', name: 'Edit', input: { file_path: '/etc/hosts' } }] } },
  ]);
}

describe('edited files near each message', () => {
  it('attachEdits gives each user message the files edited since the previous one and before the next one', () => {
    const m = (id: string, role: 'user' | 'assistant'): Message => ({ id, sessionId: 's', role, text: id, ts: '', isOriginal: role === 'user' });
    const messages = [m('u1', 'user'), m('a1', 'assistant'), m('u2', 'user'), m('a2', 'assistant')];
    attachEdits(messages, [{ at: 1, path: `${PROJ}/a.ts` }, { at: 3, path: 'b.ts' }, { at: 3, path: '/elsewhere/c.ts' }, { at: 4, path: `${PROJ}/d.ts` }], PROJ);
    // b.ts was edited after u2 was typed: it belongs to u2 (and what follows), not to u1.
    expect(messages[0].files).toEqual(['a.ts']);
    expect(messages[2].files).toEqual(['a.ts', 'b.ts', 'd.ts']);
    expect(messages[1].files).toBeUndefined();
  });

  it('Claude Code: Edit / Write tool calls inside the project become project-relative files', async () => {
    const s = await claudeCodeSource.parse(claudeSession(tmp));
    const users = s.messages.filter((x) => x.isOriginal);
    expect(users.map((u) => u.text)).toEqual(['make the header blue', 'always use the design tokens, never raw hex colors']);
    expect(users[1].files).toEqual(['packages/ui/src/App.tsx', 'packages/ui/src/theme.ts']);
  });

  it('Codex: apply_patch calls and patch events name the files', async () => {
    const file = jsonl(join(tmp, 'sessions', '2026', '11', '20', 'rollout-2026-11-20T10-00-00-11111111-1111-1111-1111-111111111111.jsonl'), [
      { timestamp: '2026-11-20T10:00:00Z', type: 'session_meta', payload: { id: '11111111-1111-1111-1111-111111111111', cwd: PROJ, timestamp: '2026-11-20T10:00:00Z' } },
      { timestamp: '2026-11-20T10:00:01Z', type: 'event_msg', payload: { type: 'user_message', message: 'fix the login screen' } },
      { timestamp: '2026-11-20T10:00:02Z', type: 'response_item', payload: { type: 'custom_tool_call', name: 'apply_patch', input: `*** Begin Patch\n*** Update File: ${PROJ}/app/login.tsx\n@@\n-a\n+b\n*** Add File: app/new.tsx\n+x\n*** End Patch` } },
      { timestamp: '2026-11-20T10:00:03Z', type: 'event_msg', payload: { type: 'patch_apply_begin', changes: { [`${PROJ}/app/styles.css`]: { update: {} } } } },
      { timestamp: '2026-11-20T10:00:04Z', type: 'event_msg', payload: { type: 'user_message', message: 'never inline styles, keep them in the stylesheet' } },
    ]);
    const s = await codexSource.parse(file);
    const users = s.messages.filter((x) => x.isOriginal);
    expect(users[1].files).toEqual(['app/login.tsx', 'app/new.tsx', 'app/styles.css']);
  });
});

describe('edited files through indexing and learning', () => {
  let db: Db;
  beforeEach(() => {
    db = openDb(':memory:');
  });
  const source = () => ({ ...claudeCodeSource, home: () => tmp });

  it('indexing stores them on the evidence, and learning shows them to the model', async () => {
    claudeSession(tmp);
    await scan(db, { sources: [source()] });
    const row = db.prepare("SELECT files FROM evidence WHERE text LIKE 'always use%'").get() as { files: string };
    expect(JSON.parse(row.files)).toEqual(['packages/ui/src/App.tsx', 'packages/ui/src/theme.ts']);
    const [b] = batches(db, { since: '2026-01-01' });
    const id = b.evidence.find((e) => e.text.startsWith('always'))!.id;
    expect(b.files?.[id]).toEqual(['packages/ui/src/App.tsx', 'packages/ui/src/theme.ts']);
    expect(buildExtractionPrompt(b, [{ id: 'design', title: 'Design', covers: 'UI' }])).toContain('"editing":"packages/ui/src/App.tsx, packages/ui/src/theme.ts"');
  });

  it('a path the model suggests is kept when valid and dropped (keeping the suggestion) when not', async () => {
    claudeSession(tmp);
    await scan(db, { sources: [source()] });
    const [b] = batches(db, { since: '2026-01-01' });
    const answer = { candidates: [
      { domain: 'design', type: 'rule', scope: 'global', text: 'Use the design tokens, never raw hex colors', evidenceIds: ['2'], paths: ['packages/ui/**'] },
      { domain: 'design', type: 'rule', scope: 'global', text: 'Make headers blue', evidenceIds: ['1'], paths: ['../x'] },
    ] };
    await extract(db, b, 'claude', async () => ({ ok: true, text: JSON.stringify(answer), usage: {} }));
    const got = new Map(listCandidates(db, 'pending').map((c) => [c.text, c.paths]));
    expect(got.get('Use the design tokens, never raw hex colors')).toEqual(['packages/ui/**']);
    expect(got.has('Make headers blue')).toBe(true);
    expect(got.get('Make headers blue')).toBeUndefined();
  });

  it('backfill fills edited files for evidence indexed before they were read, once', async () => {
    claudeSession(tmp);
    await scan(db, { sources: [source()] });
    db.prepare('UPDATE evidence SET files = NULL').run();
    expect(await backfillEditedFiles(db, [source()])).toMatchObject({ sessions: 1 });
    const row = db.prepare("SELECT files FROM evidence WHERE text LIKE 'always use%'").get() as { files: string };
    expect(JSON.parse(row.files)).toEqual(['packages/ui/src/App.tsx', 'packages/ui/src/theme.ts']);
    // The agent edited App.tsx right after the first message: it goes with that message too.
    expect(JSON.parse((db.prepare("SELECT files FROM evidence WHERE text LIKE 'make the header%'").get() as { files: string }).files)).toEqual(['packages/ui/src/App.tsx']);
    expect(await backfillEditedFiles(db, [source()])).toMatchObject({ sessions: 0 });
  });
});
