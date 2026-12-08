import { describe, it, expect, afterEach, beforeAll } from 'vitest';
import { utimesSync } from 'node:fs';
import { join } from 'node:path';
import { antigravitySource, typedText } from '../src/sources/antigravity.js';
import { allSources } from '../src/sources/index.js';

const HOME = join(__dirname, 'fixtures/antigravity');
const t = (root: string, id: string) => join(HOME, root, 'brain', id, '.system_generated/logs/transcript.jsonl');

describe('antigravitySource', () => {
  const saved = process.env.GEMINI_CLI_HOME;
  afterEach(() => (saved === undefined ? delete process.env.GEMINI_CLI_HOME : (process.env.GEMINI_CLI_HOME = saved)));
  // git does not keep mtimes: make the desktop app's copy of c2 the newer one.
  beforeAll(() => {
    utimesSync(t('antigravity-cli', 'c2'), new Date('2026-11-27T00:00:00Z'), new Date('2026-11-27T00:00:00Z'));
    utimesSync(t('antigravity', 'c2'), new Date('2026-11-28T00:00:00Z'), new Date('2026-11-28T00:00:00Z'));
  });

  it('lists transcripts from the CLI and the desktop app, one per conversation (the newer), never markdown-only folders', async () => {
    expect(await antigravitySource.files(HOME)).toEqual([t('antigravity-cli', 'c1'), t('antigravity', 'c2'), t('antigravity', 'c3')].sort());
  });

  it('keeps what the user typed and the answers; drops metadata, settings changes, thinking, tool output and bookkeeping', async () => {
    const s = await antigravitySource.parse(t('antigravity-cli', 'c1'));
    expect(s).toMatchObject({ id: 'c1', agent: 'antigravity', project: '/work/shop', startedAt: '2026-11-29T09:00:01.000Z', endedAt: '2026-11-29T09:02:00.000Z' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([
      ['user', 'never touch prod, use the staging db', true],
      ['assistant', 'Switching to staging.', false],
      ['user', 'keep migrations reversible', true],
    ]);
    const all = s.messages.map((m) => m.text).join('\n');
    for (const gone of ['prior context', 'Active document', 'I should check config', 'db.ts index.ts', 'applied', 'checkpoint', 'Model Selection']) expect(all).not.toContain(gone);
  });

  it('notes the files the agent edited inside the project, decoding JSON-encoded args', async () => {
    const s = await antigravitySource.parse(t('antigravity-cli', 'c1'));
    // The edit is what the first prompt asked for and what the next one reacts to; /elsewhere is outside the project.
    expect(s.messages[0].files).toEqual(['src/db.ts']);
    expect(s.messages[2].files).toEqual(['src/db.ts']);
  });

  it('takes the project from a run_command Cwd when the prompt history does not know the conversation', async () => {
    const s = await antigravitySource.parse(t('antigravity', 'c3'));
    expect(s).toMatchObject({ id: 'c3', project: '/work/app' });
    expect(s.messages.filter((m) => m.isOriginal).map((m) => m.text)).toEqual(['write tests first']);
  });

  it('unwraps a prompt with or without its <USER_REQUEST> wrapper', () => {
    expect(typedText('<USER_REQUEST>\n hi \n</USER_REQUEST><ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>')).toBe('hi');
    expect(typedText('plain <ADDITIONAL_METADATA>x</ADDITIONAL_METADATA>')).toBe('plain');
    expect(typedText('<USER_SETTINGS_CHANGE>only settings</USER_SETTINGS_CHANGE>')).toBe('');
  });

  it('lives in .gemini under GEMINI_CLI_HOME, and is registered', () => {
    process.env.GEMINI_CLI_HOME = '/somewhere';
    expect(antigravitySource.home()).toBe(join('/somewhere', '.gemini'));
    expect(allSources().map((s) => s.agent)).toContain('antigravity');
  });

  it('a missing folder has no sessions', async () => {
    expect(await antigravitySource.files(join(HOME, 'nope'))).toEqual([]);
  });
});
