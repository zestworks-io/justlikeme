import { describe, it, expect } from 'vitest';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { codexSource } from '../src/sources/codex.js';

const HOME = join(__dirname, 'fixtures/codex');
const F1 = join(HOME, 'sessions/2026/11/20/rollout-2026-11-20T09-00-00-11111111-1111-1111-1111-111111111111.jsonl');
const F2 = join(HOME, 'sessions/2026/11/21/rollout-2026-11-21T09-00-00-22222222-2222-2222-2222-222222222222.jsonl.zst');
const F3 = join(HOME, 'sessions/2026/11/22/rollout-2026-11-22T09-00-00-33333333-3333-3333-3333-333333333333.jsonl');
const CURRENT = join(__dirname, 'fixtures/codex-current');
const PAGINATED = join(CURRENT, 'sessions/2026/11/25/rollout-2026-11-25T09-00-00-55555555-5555-5555-5555-555555555555.jsonl');
const MCP = join(CURRENT, 'sessions/2026/11/26/rollout-2026-11-26T09-00-00-66666666-6666-6666-6666-666666666666.jsonl');
const INTERNAL = join(CURRENT, 'sessions/2026/11/26/rollout-2026-11-26T10-00-00-77777777-7777-7777-7777-777777777777.jsonl');
const FORK = join(CURRENT, 'sessions/2026/11/27/rollout-2026-11-27T09-00-00-88888888-8888-8888-8888-888888888888.jsonl');
const REWOUND = join(CURRENT, 'sessions/2026/11/27/rollout-2026-11-27T10-00-00-55555555-5555-5555-5555-555555555555_r2.jsonl');
const ARCHIVED = join(CURRENT, 'archived_sessions/rollout-2026-10-01T09-00-00-99999999-9999-9999-9999-999999999999.jsonl');

describe('codexSource.parse', () => {
  it('uses user_message events as typed prompts and skips injected context items', async () => {
    const s = await codexSource.parse(F1);
    expect(s.messages.filter((m) => m.isOriginal).map((m) => m.text)).toEqual([
      'review the diff and keep release notes concise',
      '不要 push，先给我看 diff',
    ]);
    const all = s.messages.map((m) => m.text).join('\n');
    expect(all).not.toContain('<environment_context>');
    expect(all).not.toContain('AGENTS.md instructions');
  });

  it('keeps agent messages as non-original context', async () => {
    const s = await codexSource.parse(F1);
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => m.text)).toEqual(['Reviewing now.']);
    expect(s.messages).toHaveLength(3);
  });

  it('takes id and project from session_meta', async () => {
    const s = await codexSource.parse(F1);
    expect(s.agent).toBe('codex');
    expect(s.id).toBe('11111111-1111-1111-1111-111111111111');
    expect(s.project).toBe('/Users/me/proj-c');
    expect(s.startedAt).toBe('2026-11-20T09:00:00.000Z');
    expect(s.endedAt).toBe('2026-11-20T09:01:00.000Z');
  });

  it('reads zstd-compressed rollouts', async () => {
    const s = await codexSource.parse(F2);
    expect(s.project).toBe('/Users/me/proj-d');
    expect(s.messages.map((m) => m.text)).toEqual(['compressed prompt']);
  });

  it('treats subagent sessions as non-original (not typed by the user)', async () => {
    const s = await codexSource.parse(F3);
    expect(s.messages.every((m) => !m.isOriginal)).toBe(true);
  });
});

describe('codexSource.parse, current rollouts (paginated history)', () => {
  it('reads item_completed user and agent messages, not the injected response items', async () => {
    const s = await codexSource.parse(PAGINATED);
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([['user', 'run the tests before you push', true], ['assistant', 'Tests pass.', false]]);
  });

  it('sessions Codex ran for another agent or for itself are not typed by the user', async () => {
    for (const f of [MCP, INTERNAL]) expect((await codexSource.parse(f)).messages.every((m) => !m.isOriginal)).toBe(true);
  });

  it('a fork counts only what came after the copy of its parent', async () => {
    expect((await codexSource.parse(FORK)).messages.map((m) => m.text)).toEqual(['now try the other approach']);
  });

  it("keeps what was typed in the IDE extension, not the context it sends before '## My request for Codex:'", async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'jlm-cx-')), 'rollout-2026-12-10T10-00-00-aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa.jsonl');
    const ide = (typed: string) => `# Context from my IDE setup:\n\n## Active file: src/app.ts\n\n## Open tabs:\n- app.ts: src/app.ts\n\n## My request for Codex:\n${typed}\n`;
    const line = (type: string, payload: object) => JSON.stringify({ timestamp: '2026-12-10T10:00:00Z', type, payload });
    writeFileSync(f, [
      line('session_meta', { id: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', cwd: '/p', originator: 'codex_vscode', source: 'vscode' }),
      line('event_msg', { type: 'user_message', message: ide('always run the linter first') }),
      line('event_msg', { type: 'item_completed', item: { type: 'UserMessage', content: [{ type: 'text', text: ide('keep commits small') }] } }),
      line('event_msg', { type: 'user_message', message: 'typed in the CLI' }),
    ].join('\n'));
    expect((await codexSource.parse(f)).messages.map((m) => [m.text, m.isOriginal])).toEqual([
      ['always run the linter first', true],
      ['keep commits small', true],
      ['typed in the CLI', true],
    ]);
  });

  it('each file of a rewound thread is its own session', async () => {
    expect((await codexSource.parse(REWOUND)).id).toBe('55555555-5555-5555-5555-555555555555_r2');
    expect((await codexSource.parse(PAGINATED)).id).toBe('55555555-5555-5555-5555-555555555555');
  });
});

describe('codexSource.files', () => {
  it('walks sessions/** (a .zst only when its plain file is gone) and the archived sessions', async () => {
    expect(await codexSource.files(HOME)).toEqual([F1, F2, F3]);
    expect(await codexSource.files(CURRENT)).toEqual([PAGINATED, MCP, INTERNAL, FORK, REWOUND, ARCHIVED]);
  });
  it('returns [] when there is no sessions dir', async () => {
    expect(await codexSource.files(mkdtempSync(join(tmpdir(), 'jlm-cx-')))).toEqual([]);
  });
});

