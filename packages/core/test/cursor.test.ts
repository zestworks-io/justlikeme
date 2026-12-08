import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { cursorSource, resolveFolder, stampTime } from '../src/sources/cursor.js';
import { allSources } from '../src/sources/index.js';

const HOME = join(__dirname, 'fixtures/cursor');
const T = join(HOME, 'projects/Users-me-shop/agent-transcripts');

describe('cursorSource.files', () => {
  it('lists current, flat and legacy transcripts; never subagents, a .txt twin of a JSONL, or folders that are not workspaces', async () => {
    expect(await cursorSource.files(HOME)).toEqual([join(T, 'abc/abc.jsonl'), join(T, 'def.jsonl'), join(T, 'ghi.txt')]);
    expect(await cursorSource.files(join(HOME, 'nope'))).toEqual([]);
  });
});

describe('cursorSource.parse', () => {
  it("keeps only what the user typed (the <user_query>, or plain text once Cursor's context is out), dated by its <timestamp>", async () => {
    const s = await cursorSource.parse(join(T, 'abc/abc.jsonl'));
    expect(s).toMatchObject({ id: 'abc', agent: 'cursor', project: 'Users-me-shop' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal, m.ts])).toEqual([
      ['user', 'never force-push to main', true, '2026-09-04T01:52:00.000Z'],
      ['assistant', 'Understood.', false, '2026-09-04T01:52:00.000Z'],
      ['user', 'keep the changelog short', true, '2026-09-04T02:05:00.000Z'],
    ]);
    expect(s.startedAt).toBe('2026-09-04T01:52:00.000Z');
  });

  it('reads legacy .txt transcripts: user and A: turns, without thinking or tool lines', async () => {
    const s = await cursorSource.parse(join(T, 'ghi.txt'));
    expect(s.messages.map((m) => [m.role, m.text])).toEqual([['user', 'write tests first'], ['assistant', 'Sure, writing the tests.']]);
  });

  it('is registered', () => {
    expect(allSources().map((x) => x.agent)).toContain('cursor');
  });
});

describe('Cursor helpers', () => {
  it('finds the workspace a project folder stands for by walking the folders on disk', () => {
    const root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-cur-')));
    mkdirSync(join(root, 'work', 'zestworks.io', 'just-like_me'), { recursive: true });
    mkdirSync(join(root, 'work', 'zestworks'), { recursive: true });
    const name = (p: string) => p.replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    expect(resolveFolder(name(join(root, 'work/zestworks.io/just-like_me')).replace(name(root) + '-', ''), [root])).toBe(join(root, 'work', 'zestworks.io', 'just-like_me'));
    expect(resolveFolder('work-nowhere', [root])).toBe('');
  });

  it('reads the timestamps Cursor writes, with their UTC offset', () => {
    expect(stampTime('Thursday, Sep 3, 2026, 6:52 AM (UTC-7)')).toBe('2026-09-03T13:52:00.000Z');
    expect(stampTime('Monday, Dec 1, 2026, 12:05 AM (UTC+5:30)')).toBe('2026-11-30T18:35:00.000Z');
    expect(stampTime('Friday, Jan 9, 2026, 17:00 (UTC)')).toBe('2026-01-09T17:00:00.000Z');
    expect(stampTime('yesterday')).toBeUndefined();
  });
});
