import { describe, it, expect, afterEach } from 'vitest';
import { join } from 'node:path';
import { geminiSource } from '../src/sources/gemini.js';
import { allSources } from '../src/sources/index.js';

const HOME = join(__dirname, 'fixtures/gemini');
const JSONL = join(HOME, 'tmp/keepic/chats/session-2026-11-20T10-00-aaaa1111.jsonl');
const CHATS = join(HOME, 'tmp/keepic/chats');
const LEGACY = join(HOME, 'tmp/7542a27b500a3fbe093358d093a035e71a027fbcede398ac18d18a8174935c2b/chats/session-2026-03-01T09-00-bbbb2222.json');

describe('geminiSource', () => {
  const saved = process.env.GEMINI_CLI_HOME;
  afterEach(() => (saved === undefined ? delete process.env.GEMINI_CLI_HOME : (process.env.GEMINI_CLI_HOME = saved)));

  it('lists main sessions, current and legacy, never subagent ones nor a whole-file copy of a resumed session', async () => {
    expect(await geminiSource.files(HOME)).toEqual(
      [LEGACY, JSONL, join(CHATS, 'session-2026-11-21T08-00-cccc3333.jsonl'), join(CHATS, 'session-2026-01-01T00-00-dddd4444.jsonl')].sort(),
    );
  });

  it('replays patches (updates, moves to the end), a rewind to an unknown id, and skips what Gemini CLI records itself', async () => {
    const s = await geminiSource.parse(join(CHATS, 'session-2026-11-21T08-00-cccc3333.jsonl'));
    // Everything before the unknown rewind is gone; shell output, editor context and steering are not typed.
    expect(s.messages.filter((m) => m.isOriginal).map((m) => m.text)).toEqual(['keep the changelog short', '/tmp is full, clean it', 'write commit messages in English']);
    // A thought part is not the reply.
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => m.text)).toEqual(['Done.']);
  });

  it('keeps what the user typed (before @file expansion), and only that, as their words', async () => {
    const s = await geminiSource.parse(JSONL);
    expect(s).toMatchObject({ id: 'aaaa1111-0000-0000-0000-000000000000', agent: 'gemini', project: '/work/keepic', startedAt: '2026-11-20T10:00:00.000Z', endedAt: '2026-11-20T10:08:00.000Z' });
    expect(s.messages.filter((m) => m.isOriginal).map((m) => m.text)).toEqual([
      'look at @src/app.ts and never delete photos on the test phone',
      // A prompt may start with a path; only Gemini CLI's own commands are skipped.
      '/work/keepic/README.md is out of date, rewrite it shorter',
      // A message id seen again replaces the earlier version.
      'always run the tests before committing',
    ]);
    const all = s.messages.map((m) => m.text).join('\n');
    // Tool results, notices, slash commands, injected context, rewound and removed messages are not kept.
    for (const gone of ['export const x', 'Checkpoint saved', '/memory', '<session_context>', 'gets rewound', 'Working on the draft', 'removed by a patch', 'first wording']) expect(all).not.toContain(gone);
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => m.text)).toEqual(['Reading the file now.']);
  });

  it('reads whole-file sessions and finds the project of a folder named by its hash', async () => {
    const s = await geminiSource.parse(LEGACY);
    expect(s).toMatchObject({ id: 'bbbb2222-0000-0000-0000-000000000000', project: '/work/legacy' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([['user', 'keep commits small', true], ['assistant', 'Understood.', false]]);
  });

  it('lives in .gemini under GEMINI_CLI_HOME, and is registered', () => {
    process.env.GEMINI_CLI_HOME = '/somewhere';
    expect(geminiSource.home()).toBe(join('/somewhere', '.gemini'));
    expect(allSources().map((s) => s.agent)).toContain('gemini');
  });

  it('a missing folder has no sessions', async () => {
    expect(await geminiSource.files(join(HOME, 'nope'))).toEqual([]);
  });
});
