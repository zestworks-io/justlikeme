import { describe, it, expect, afterEach } from 'vitest';
import { setExec, resetExec, type ExecFn } from '../src/exec.js';
import { fetchMyReviewComments, fetchReviewComments, forgetLogin, GhAuthError } from '../src/sources/github.js';

const line = (o: object) => JSON.stringify(o);

function fakeGh(handlers: Record<string, string>, calls: string[][] = []): ExecFn {
  return async (cmd, args) => {
    calls.push([cmd, ...args]);
    const key = Object.keys(handlers).find((k) => args.join(' ').includes(k));
    if (key === undefined) return { code: 1, stdout: '', stderr: 'unexpected ' + args.join(' ') };
    return { code: 0, stdout: handlers[key], stderr: '' };
  };
}

afterEach(() => resetExec());

describe('fetchMyReviewComments', () => {
  it("keeps only the user's own non-empty comments and reviews, as review-comment evidence", async () => {
    setExec(
      fakeGh({
        'api user': 'me\n',
        'search prs': JSON.stringify([{ url: 'https://github.com/o/r/pull/1', number: 1, repository: { nameWithOwner: 'o/r' } }]),
        'pulls/1/comments': [
          line({ login: 'me', body: 'extract this into a helper', url: 'https://github.com/o/r/pull/1#c1', ts: '2026-11-01T00:00:00Z' }),
          line({ login: 'other', body: 'lgtm', url: 'https://github.com/o/r/pull/1#c2', ts: '2026-11-01T00:00:00Z' }),
        ].join('\n'),
        'pulls/1/reviews': [
          line({ login: 'me', body: 'needs a test for the empty state', url: 'https://github.com/o/r/pull/1#r1', ts: '2026-11-02T00:00:00Z' }),
          line({ login: 'me', body: '', url: 'https://github.com/o/r/pull/1#r2', ts: '2026-11-02T00:00:00Z' }),
        ].join('\n'),
      }),
    );
    const ev = await fetchMyReviewComments({ since: '2026-01-01', limit: 50 });
    expect(ev.map((e) => e.text)).toEqual(['extract this into a helper', 'needs a test for the empty state']);
    expect(ev.every((e) => e.kind === 'review-comment')).toBe(true);
    expect(ev[0].ref).toBe('https://github.com/o/r/pull/1#c1');
    expect(ev[0].project).toBe('github:o/r');
    expect(new Set(ev.map((e) => e.id)).size).toBe(2);
  });

  it('honors limit', async () => {
    const many = Array.from({ length: 10 }, (_, i) => line({ login: 'me', body: `c${i}`, url: `u${i}`, ts: '2026-11-01T00:00:00Z' })).join('\n');
    setExec(fakeGh({ 'api user': 'me', 'search prs': JSON.stringify([{ url: 'x', number: 1, repository: { nameWithOwner: 'o/r' } }]), 'pulls/1/comments': many, 'pulls/1/reviews': '' }));
    expect(await fetchMyReviewComments({ since: '2026-01-01', limit: 3 })).toHaveLength(3);
  });

  it('throws GhAuthError when gh is not logged in', async () => {
    setExec(async () => ({ code: 1, stdout: '', stderr: 'To get started with GitHub CLI, please run:  gh auth login' }));
    await expect(fetchMyReviewComments({ since: '2026-01-01', limit: 5 })).rejects.toBeInstanceOf(GhAuthError);
  });

  it('asks for the login once, skips pull requests not updated since, and keeps the file and diff a comment is on', async () => {
    forgetLogin();
    const calls: string[][] = [];
    const prs = [1, 2, 3, 4, 5].map((n) => ({ number: n, repository: { nameWithOwner: 'o/r' }, updatedAt: `2026-11-0${n}T00:00:00Z` }));
    const comment = (n: number) => line({ login: 'me', body: `comment ${n}`, url: `https://github.com/o/r/pull/${n}#c`, ts: '2026-11-01T00:00:00Z', path: 'src/a.ts', hunk: '@@ -1 +1 @@\n-old\n+new' });
    setExec(async (_cmd, args) => {
      calls.push(args);
      const a = args.join(' ');
      if (a.includes('api user')) return { code: 0, stdout: 'me\n', stderr: '' };
      if (a.includes('search prs')) return { code: 0, stdout: JSON.stringify(prs), stderr: '' };
      const n = Number(/pulls\/(\d+)\/comments/.exec(a)?.[1]);
      return { code: 0, stdout: n ? comment(n) : '', stderr: '' };
    });
    const seen = new Map([['o/r#1', '2026-11-01T00:00:00Z'], ['o/r#2', 'older']]);
    const r = await fetchReviewComments({ since: '2026-01-01', limit: 50, seen });
    expect(r.comments.map((c) => c.text)).toEqual(['comment 2', 'comment 3', 'comment 4', 'comment 5']);
    expect(r.comments[0]).toMatchObject({ context: '@@ -1 +1 @@\n-old\n+new', files: ['src/a.ts'] });
    expect(r.prs.map((p) => p.key)).toEqual(['o/r#2', 'o/r#3', 'o/r#4', 'o/r#5']);
    expect(calls.some((a) => a.join(' ').includes('pulls/1/'))).toBe(false);
    await fetchReviewComments({ since: '2026-01-01', limit: 50, seen });
    expect(calls.filter((a) => a.join(' ').includes('api user'))).toHaveLength(1);
  });

  it('remembers only the pull requests read in full when the limit cuts it short', async () => {
    forgetLogin();
    const many = (n: number) => [0, 1].map((i) => line({ login: 'me', body: `pr${n} c${i}`, url: `u${n}-${i}`, ts: '2026-11-01T00:00:00Z' })).join('\n');
    setExec(async (_c, args) => {
      const a = args.join(' ');
      if (a.includes('api user')) return { code: 0, stdout: 'me', stderr: '' };
      if (a.includes('search prs')) return { code: 0, stdout: JSON.stringify([1, 2].map((n) => ({ number: n, repository: { nameWithOwner: 'o/r' }, updatedAt: 'x' }))), stderr: '' };
      const n = Number(/pulls\/(\d+)\/comments/.exec(a)?.[1]);
      return { code: 0, stdout: n ? many(n) : '', stderr: '' };
    });
    const r = await fetchReviewComments({ since: '2026-01-01', limit: 3 });
    expect(r.comments).toHaveLength(3);
    expect(r.prs.map((p) => p.key)).toEqual(['o/r#1']);
  });
});
