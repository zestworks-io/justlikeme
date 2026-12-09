import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, cpSync, appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { scan, addExclusion, tail } from '../src/indexer.js';
import { estimate } from '../src/evidence.js';
import { claudeCodeSource } from '../src/sources/claude-code.js';
import { codexSource } from '../src/sources/codex.js';
import { setExec, resetExec } from '../src/exec.js';
import type { Source } from '../src/types.js';

const listEvidence = (db: Db) => db.prepare('SELECT text, project FROM evidence ORDER BY ts, id').all() as { text: string; project: string }[];

let db: Db;
let claudeHome: string;
let sources: Source[];

beforeEach(() => {
  resetExec();
  const root = mkdtempSync(join(tmpdir(), 'jlm-idx-'));
  claudeHome = join(root, 'claude');
  cpSync(join(__dirname, 'fixtures/claude'), claudeHome, { recursive: true });
  db = openDb(join(root, 'jlm.db'));
  sources = [
    { ...claudeCodeSource, files: () => claudeCodeSource.files(claudeHome) },
    { ...codexSource, files: () => codexSource.files(join(__dirname, 'fixtures/codex')) },
  ];
});

describe('scan', () => {
  it('indexes user-original prompts as evidence and is incremental', async () => {
    const first = await scan(db, { sources });
    expect(first.newSessions).toBe(4);
    const texts = listEvidence(db).map((e) => e.text);
    expect(texts).toContain('不要删照片，测试完清理测试数据');
    expect(texts).toContain('compressed prompt');
    expect(texts).not.toContain('subagent task prompt');
    expect(texts).not.toContain('Understood.');

    const second = await scan(db, { sources });
    expect(second.newSessions).toBe(0);
  });


  it('a file that takes messages back, read again, forgets prompts it no longer has and the quotes they gave', async () => {
    sources = [{ ...sources[0]!, takesBack: true }];
    const f = join(claudeHome, 'projects/-Users-me-proj-a/s1.jsonl');
    appendFileSync(f, JSON.stringify({ type: 'user', uuid: 'u98', sessionId: 's1', cwd: '/Users/me/proj-a', timestamp: '2026-11-20T11:00:00Z', message: { role: 'user', content: 'later taken back' } }) + '\n');
    await scan(db, { sources });
    expect(listEvidence(db).map((e) => e.text)).toContain('later taken back');
    db.prepare("INSERT INTO rules_meta (id, domain, evidence_ids, confidence, updated_at, text, type, scope) VALUES ('r', 'workstyle', '[\"s1:u98\"]', 0.8, 'x', 't', 'rule', 'global')").run();
    db.prepare("INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES ('c', 'workstyle', 'rule', 'global', 't', '[\"s1:u98\"]', 0.5, 'pending', 'x', 'x')").run();
    // The file loses that message (as a rewind does) and is read again.
    writeFileSync(f, readFileSync(f, 'utf8').split('\n').filter((l) => !l.includes('u98')).join('\n'));
    await scan(db, { sources });
    expect(listEvidence(db).map((e) => e.text)).not.toContain('later taken back');
    expect((db.prepare("SELECT evidence_ids FROM rules_meta WHERE id = 'r'").get() as { evidence_ids: string }).evidence_ids).toBe('[]');
    expect(db.prepare("SELECT id FROM candidates WHERE id = 'c'").get()).toBeUndefined();
  });

  it('a file that only ever adds, read again with fewer messages (caught mid-write), forgets nothing', async () => {
    const f = join(claudeHome, 'projects/-Users-me-proj-a/s1.jsonl');
    await scan(db, { sources });
    const before = listEvidence(db).length;
    writeFileSync(f, readFileSync(f, 'utf8').split('\n').slice(0, 2).join('\n'));
    await scan(db, { sources });
    expect(listEvidence(db)).toHaveLength(before);
  });

  it('re-indexes only a file that changed', async () => {
    await scan(db, { sources });
    const f = join(claudeHome, 'projects/-Users-me-proj-a/s1.jsonl');
    appendFileSync(f, JSON.stringify({ type: 'user', uuid: 'u99', sessionId: 's1', cwd: '/Users/me/proj-a', timestamp: '2026-11-20T11:00:00Z', message: { role: 'user', content: 'new prompt' } }) + '\n');
    const r = await scan(db, { sources });
    expect(r.newSessions).toBe(1);
    const texts = listEvidence(db).map((e) => e.text);
    expect(texts.filter((t) => t === 'new prompt')).toHaveLength(1);
    expect(texts.filter((t) => t === '不要删照片，测试完清理测试数据')).toHaveLength(1);
  });

  describe('a transcript that only grew', () => {
    const line = (o: object) => JSON.stringify({ sessionId: 'g1', cwd: '/p', ...o }) + '\n';
    const user = (uuid: string, ts: string, content: string) => line({ type: 'user', uuid, timestamp: ts, message: { role: 'user', content } });
    const said = (uuid: string, ts: string, text: string, edit?: string) =>
      line({ type: 'assistant', uuid, timestamp: ts, message: { role: 'assistant', content: [{ type: 'text', text }, ...(edit ? [{ type: 'tool_use', name: 'Edit', input: { file_path: edit } }] : [])] } });
    const rows = (d: Db) => d.prepare("SELECT id, text, context, files FROM evidence WHERE session_id = 'g1' ORDER BY id").all();
    let f: string;
    beforeEach(() => {
      f = join(claudeHome, 'projects/-p/g1.jsonl');
      mkdirSync(join(claudeHome, 'projects/-p'), { recursive: true });
      writeFileSync(f, said('a0', '2026-11-20T09:59:00Z', 'Which screen?') + user('u1', '2026-11-20T10:00:00Z', 'fix the login screen') + said('a1', '2026-11-20T10:00:05Z', 'On it.', '/p/src/login.ts'));
    });

    it('is read from its last prompt on, with the same outcome as reading it whole', async () => {
      await scan(db, { sources });
      const first = claudeCodeSource.resume!(f);
      const st = (await first).state;
      expect(st.offset).toBe(Buffer.byteLength(said('a0', '2026-11-20T09:59:00Z', 'Which screen?')));
      // Its turn goes on (another file edited), then the next prompt and a name.
      appendFileSync(f, said('a2', '2026-11-20T10:00:09Z', 'Also the form.', '/p/src/form.ts') + user('u2', '2026-11-20T10:01:00Z', 'now ship it') + line({ type: 'custom-title', customTitle: 'Login fix' }));
      const read: number[] = [];
      const spied: Source = { ...sources[0]!, resume: (file, from) => (read.push(from?.offset ?? 0), claudeCodeSource.resume!(file, from)) };
      expect((await scan(db, { sources: [spied] })).newSessions).toBe(1);
      expect(read).toEqual([st.offset]);
      // The same as a fresh read of the whole file.
      const whole = openDb(join(mkdtempSync(join(tmpdir(), 'jlm-idx-')), 'jlm.db'));
      await scan(whole, { sources });
      expect(rows(db)).toEqual(rows(whole));
      expect(rows(db)).toEqual([
        { id: 'g1:u1', text: 'fix the login screen', context: 'Which screen?', files: '["src/form.ts","src/login.ts"]' },
        { id: 'g1:u2', text: 'now ship it', context: 'Also the form.', files: '["src/form.ts","src/login.ts"]' },
      ]);
      expect(db.prepare("SELECT title, started_at AS s, ended_at AS e FROM sessions WHERE id = 'g1'").get()).toEqual({ title: 'Login fix', s: '2026-11-20T09:59:00.000Z', e: '2026-11-20T10:01:00.000Z' });
    });

    it('keeps a line still being written for the next read', async () => {
      const next = user('u2', '2026-11-20T10:01:00Z', 'now ship it');
      appendFileSync(f, next.slice(0, 30));
      await scan(db, { sources });
      appendFileSync(f, next.slice(30));
      await scan(db, { sources });
      expect(listEvidence(db).filter((e) => e.text === 'now ship it')).toHaveLength(1);
    });

    it('is read whole again when it shrank', async () => {
      await scan(db, { sources });
      writeFileSync(f, user('u9', '2026-11-20T10:00:00Z', 'a new start'));
      const read: (number | undefined)[] = [];
      const spied: Source = { ...sources[0]!, resume: (file, from) => (read.push(from?.offset), claudeCodeSource.resume!(file, from)) };
      await scan(db, { sources: [spied] });
      expect(read).toEqual([undefined]);
      expect(listEvidence(db).map((e) => e.text)).toContain('a new start');
    });
  });

  it('skips excluded projects and sessions', async () => {
    addExclusion(db, 'project', '/Users/me/proj-a');
    addExclusion(db, 'session', '11111111-1111-1111-1111-111111111111');
    await scan(db, { sources });
    const ev = listEvidence(db);
    expect(ev.some((e) => e.project === '/Users/me/proj-a')).toBe(false);
    expect(ev.some((e) => e.text.startsWith('review the diff'))).toBe(false);
    expect(ev.some((e) => e.text === 'compressed prompt')).toBe(true);
  });

  it('stores prompts redacted', async () => {
    const f = join(claudeHome, 'projects/-Users-me-proj-a/s1.jsonl');
    appendFileSync(f, JSON.stringify({ type: 'user', uuid: 'u98', sessionId: 's1', cwd: '/Users/me/proj-a', timestamp: '2026-11-20T12:00:00Z', message: { role: 'user', content: 'use key ghp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8 please' } }) + '\n');
    await scan(db, { sources });
    const t = listEvidence(db).find((e) => e.text.startsWith('use key'))!.text;
    expect(t).toBe('use key [REDACTED:github] please');
  });

  it('honors since', async () => {
    await scan(db, { sources, since: '2026-11-21T00:00:00Z' });
    const texts = listEvidence(db).map((e) => e.text);
    expect(texts).toEqual(['compressed prompt']);
  });

  it('fetches github review comments when asked, deduped, and reports auth errors without throwing', async () => {
    const comment = JSON.stringify({ login: 'me', body: 'name this better', url: 'https://github.com/o/r/pull/1#c1', ts: '2026-11-01T00:00:00Z' });
    setExec(async (_c, args) => {
      const a = args.join(' ');
      if (a.includes('api user')) return { code: 0, stdout: 'me', stderr: '' };
      if (a.includes('search prs')) return { code: 0, stdout: JSON.stringify([{ number: 1, repository: { nameWithOwner: 'o/r' } }]), stderr: '' };
      if (a.includes('/comments')) return { code: 0, stdout: [comment, comment.replace('#c1', '#c2').replace('name this', 'split this'), comment.replace('#c1', '#c3').replace('name this', 'test this')].join('\n'), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
    const r1 = await scan(db, { sources: [], github: { since: '2026-01-01', limit: 50 } });
    expect(r1.reviewComments).toBe(3);
    const r2 = await scan(db, { sources: [], github: { since: '2026-01-01', limit: 50 } });
    expect(r2.reviewComments).toBe(0);

    setExec(async () => ({ code: 1, stdout: '', stderr: 'please run: gh auth login' }));
    const r3 = await scan(db, { sources, github: { since: '2026-01-01', limit: 50 } });
    expect(r3.githubError).toMatch(/gh auth login/);
    expect(r3.newSessions).toBe(4);

    // No gh at all: said in words, not "spawn gh ENOENT".
    setExec(async () => { throw Object.assign(new Error('spawn gh ENOENT'), { code: 'ENOENT' }); });
    const r4 = await scan(db, { sources: [], github: { since: '2026-01-01', limit: 50 } });
    expect(r4.githubError).toBe('GitHub CLI not installed, so review comments were not read');
  });
});

describe('estimate', () => {
  it('counts sessions, prompts and characters since a date', async () => {
    await scan(db, { sources });
    const e = estimate(db, '2026-01-01T00:00:00Z');
    expect(e.sessions).toBe(3);
    expect(e.prompts).toBe(5);
    expect(e.chars).toBeGreaterThan(50);
    expect(estimate(db, '2026-11-21T00:00:00Z').prompts).toBe(1);
  });
});

describe('review fixes: scan robustness', () => {
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('I1: an unreadable file is skipped and retried, others still index', async () => {
    const { chmodSync } = await import('node:fs');
    const bad = join(claudeHome, 'projects/-Users-me-proj-a/zz-bad.jsonl');
    writeFileSync(bad, JSON.stringify({ type: 'user', uuid: 'b1', sessionId: 'bad', cwd: '/b', timestamp: '2026-11-20T00:00:00Z', message: { role: 'user', content: 'locked prompt' } }) + '\n');
    chmodSync(bad, 0o000);
    const r = await scan(db, { sources });
    expect(r.newSessions).toBe(4);
    expect(r.skipped).toBe(1);
    chmodSync(bad, 0o644);
    const again = await scan(db, { sources });
    expect(again.newSessions).toBe(1);
    expect(listEvidence(db).map((e) => e.text)).toContain('locked prompt');
  });

  it('I5: widening since re-reads files that were scanned with a narrower window', async () => {
    await scan(db, { sources, since: '2026-11-21T00:00:00Z' });
    expect(listEvidence(db).map((e) => e.text)).toEqual(['compressed prompt']);
    await scan(db, { sources, since: '2026-01-01T00:00:00Z' });
    expect(listEvidence(db).map((e) => e.text)).toContain('不要删照片，测试完清理测试数据');
  });
});

describe('tail', () => {
  it('keeps short text whole, and cuts long text at a word so it never starts mid-word', () => {
    expect(tail('short', 10)).toBe('short');
    expect(tail('accept and reject buttons', 12)).toBe('…buttons');
    expect(tail('accept and reject', 6)).toBe('…reject');
    expect(tail('nospacesatallhere', 5)).toBe('…lhere');
  });
});
