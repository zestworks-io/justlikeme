import { describe, it, expect, beforeAll } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeCodeSource } from '../src/sources/claude-code.js';

const FIX = join(__dirname, 'fixtures/claude');
const S1 = join(FIX, 'projects/-Users-me-proj-a/s1.jsonl');

describe('claudeCodeSource.parse', () => {
  it('marks only user-typed prompts as original', async () => {
    const s = await claudeCodeSource.parse(S1);
    const originals = s.messages.filter((m) => m.isOriginal).map((m) => m.text);
    expect(originals).toEqual([
      'help me run the e2e in simulator and take screenshots',
      '不要删照片，测试完清理测试数据',
    ]);
  });

  it('keeps assistant text as non-original context and drops tool/meta/sidechain/injected entries', async () => {
    const s = await claudeCodeSource.parse(S1);
    const assistant = s.messages.filter((m) => m.role === 'assistant');
    expect(assistant.map((m) => m.text)).toEqual(['Running the simulator now.', 'Understood.']);
    expect(assistant.every((m) => !m.isOriginal)).toBe(true);
    const all = s.messages.map((m) => m.text).join('\n');
    for (const bad of ['meta stuff', 'subagent prompt', '<command-name>', '<local-command-stdout>', 'Caveat:', 'This session is being continued']) {
      expect(all).not.toContain(bad);
    }
    expect(s.messages).toHaveLength(4);
  });

  it('takes project from cwd, session metadata from entries', async () => {
    const s = await claudeCodeSource.parse(S1);
    expect(s.agent).toBe('claude-code');
    expect(s.project).toBe('/Users/me/proj-a');
    expect(s.id).toBe('s1');
    expect(s.startedAt).toBe('2026-11-20T10:00:00.000Z');
    expect(s.endedAt).toBe('2026-11-20T10:04:00.000Z');
  });

  it('falls back to the folder name as it is when cwd is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-cc-'));
    const p = join(dir, 'projects', '-Users-me-proj-b');
    mkdirSync(p, { recursive: true });
    const f = join(p, 'x.jsonl');
    writeFileSync(f, JSON.stringify({ type: 'user', uuid: 'u', sessionId: 'x', timestamp: 't', message: { role: 'user', content: 'hi' } }) + '\n');
    const s = await claudeCodeSource.parse(f);
    // Claude Code turns every non-alphanumeric into '-', which cannot be decoded back: keep the name.
    expect(s.project).toBe('-Users-me-proj-b');
  });

  it("takes the session's name while reading it: the user's /rename over Claude Code's own, the latest of each", async () => {
    const f = join(mkdtempSync(join(tmpdir(), 'jlm-cc-')), 't.jsonl');
    const lines = [
      '{"type":"user","message":{"role":"user","content":"hi"}}',
      '{"type":"ai-title","aiTitle":"Old name"}',
      '{"type":"ai-title","aiTitle":"Fix the release build"}',
      '{"type":"ai-ti',
    ];
    writeFileSync(f, lines.join('\n'));
    expect((await claudeCodeSource.parse(f)).title).toBe('Fix the release build');
    writeFileSync(f, [...lines.slice(0, 3), '{"type":"custom-title","customTitle":"My name"}', '{"type":"ai-title","aiTitle":"Newer made up"}'].join('\n'));
    expect((await claudeCodeSource.parse(f)).title).toBe('My name');
    writeFileSync(f, lines[0]);
    expect((await claudeCodeSource.parse(f)).title).toBeNull();
  });
});

describe('current transcripts (2026 fields)', () => {
  const line = (o: object) => JSON.stringify({ sessionId: 's3', cwd: '/p', timestamp: '2026-11-25T10:00:00Z', ...o });
  const user = (uuid: string, content: string, extra: object = {}) => line({ type: 'user', uuid, message: { role: 'user', content }, ...extra });
  let file: string;
  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-cc-'));
    file = join(dir, 's3.jsonl');
    writeFileSync(file, [
      user('u1', 'typed by me', { origin: { kind: 'human' }, promptSource: 'typed' }),
      user('u2', 'a background task finished', { origin: { kind: 'task-notification' } }),
      user('u3', 'a message from another agent', { origin: { kind: 'peer' } }),
      user('u4', 'an accepted suggestion', { origin: { kind: 'human' }, promptSource: 'suggestion_accepted' }),
      user('u5', 'Summary of the earlier part of the conversation', { isCompactSummary: true, isVisibleInTranscriptOnly: true }),
      user('u6', '<browser_instruction>open the page</browser_instruction>', { origin: { kind: 'human' }, promptSource: 'sdk' }),
      user('u7', 'sent from the IDE extension', { origin: { kind: 'human' }, promptSource: 'sdk' }),
      line({ type: 'assistant', uuid: 'a1', message: { role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'API Error: overloaded' }] } }),
      line({ type: 'assistant', uuid: 'a2', isApiErrorMessage: true, message: { role: 'assistant', content: [{ type: 'text', text: 'API Error: 500' }] } }),
      line({ type: 'assistant', uuid: 'a3', message: { role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Done.' }] } }),
    ].join('\n'));
  });

  it("uses origin when it is there: only the human's own prompts, never errors Claude Code wrote", async () => {
    const s = await claudeCodeSource.parse(file);
    expect(s.messages.map((m) => [m.role, m.text])).toEqual([['user', 'typed by me'], ['user', 'sent from the IDE extension'], ['assistant', 'Done.']]);
  });

  it('lists top-level transcripts only: not set-aside copies, not subagents', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-cc-'));
    const p = join(dir, 'projects', '-p');
    mkdirSync(join(p, 'abc', 'subagents'), { recursive: true });
    for (const n of ['abc.jsonl', 'abc.orphaned-2026-11-25T10-00-00-x.jsonl', 'abc.jsonl.superseded-1']) writeFileSync(join(p, n), '');
    writeFileSync(join(p, 'abc', 'subagents', 'agent-1.jsonl'), '');
    expect(await claudeCodeSource.files(dir)).toEqual([join(p, 'abc.jsonl')]);
  });
});

describe('tolerance', () => {
  let file: string;
  beforeAll(() => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-cc-'));
    file = join(dir, 's2-truncated.jsonl');
    const ok = JSON.stringify({ type: 'user', uuid: 'u1', sessionId: 's2', cwd: '/p', timestamp: 't1', message: { role: 'user', content: 'first prompt' } });
    const huge = JSON.stringify({ type: 'assistant', uuid: 'a1', sessionId: 's2', cwd: '/p', timestamp: 't2', message: { role: 'assistant', content: [{ type: 'text', text: 'x'.repeat(5 * 1024 * 1024) }] } });
    const broken = '{"type":"user","uuid":"u2","message":{"role":"us';
    writeFileSync(file, [ok, 'not json at all', huge, broken].join('\n'));
  });

  it('skips malformed and truncated lines without throwing', async () => {
    const s = await claudeCodeSource.parse(file);
    expect(s.messages.filter((m) => m.isOriginal).map((m) => m.text)).toEqual(['first prompt']);
    expect(s.messages).toHaveLength(2);
  });
});

describe('claudeCodeSource.files', () => {
  it('lists projects/*/*.jsonl under the claude home', async () => {
    const files = await claudeCodeSource.files(FIX);
    expect(files).toEqual([S1]);
  });
});
