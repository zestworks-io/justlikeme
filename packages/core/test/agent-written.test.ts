import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DEFAULT_MARKERS, githubPost, hasMarker, postedByAgent, postKey, withFiles } from '../src/agentwritten.js';
import { openDb, type Db } from '../src/db.js';
import { forgetAgentWritten, rereadAll, scan } from '../src/indexer.js';
import { claudeCodeSource } from '../src/sources/claude-code.js';
import { codexSource } from '../src/sources/codex.js';
import { forgetLogin } from '../src/sources/github.js';
import { setExec, resetExec } from '../src/exec.js';
import { defaultConfig, mergeConfig } from '../src/config.js';
import type { Source } from '../src/types.js';

const REPLY = 'Addressed: the handler now returns the error from saveConfig instead of swallowing it.';
const AI_REVIEW = 'This handler swallows the error from saveConfig, so a failed write looks like success to the caller.';

describe('hasMarker', () => {
  it('matches a line that starts with a marker, after quote, list and emphasis marks, case aside', () => {
    expect(hasMarker('🤖 Generated with [Claude Code](https://claude.com/claude-code)', DEFAULT_MARKERS)).toBe(true);
    expect(hasMarker('Fixed the race.\n\n> **generated with** some tool', DEFAULT_MARKERS)).toBe(true);
    expect(hasMarker('Looks good\n\nCo-Authored-By: Claude <noreply@anthropic.com>', DEFAULT_MARKERS)).toBe(true);
  });
  it('leaves a marker in the middle of a line, and no markers at all, alone', () => {
    expect(hasMarker('remove the 🤖 from commit messages', DEFAULT_MARKERS)).toBe(false);
    expect(hasMarker('🤖 anything', [])).toBe(false);
    expect(hasMarker('🤖 anything', ['  '])).toBe(false);
  });
});

describe('githubPost', () => {
  it('knows gh commands that post comments and reviews, and GitHub tools that do', () => {
    for (const command of [
      `gh pr comment 12 --body "${AI_REVIEW}"`,
      `cd repo && gh pr review 4 --approve --body "x"`,
      'GH_TOKEN=abc gh pr comment 1 -b x',
      `gh api repos/o/r/pulls/1/comments \\\n  -f body="x" -f path=a.ts`,
      "gh api graphql -f query='\n  mutation { addPullRequestReviewComment(input: {}) { clientMutationId } }'",
      'echo hi; gh issue comment 3 --body-file /tmp/b.md',
      'out=$(gh pr comment 1 -b x)',
      `gh pr comment 1 --body-file - <<'EOF'\n${AI_REVIEW}\nEOF`,
    ])
      expect(githubPost({ command }), command).toBeDefined();
    expect(githubPost({ tool: 'mcp__github__add_issue_comment', input: { owner: 'o', body: AI_REVIEW } })).toContain(AI_REVIEW);
  });
  it('leaves reads alone, and text that only mentions gh (a heredoc writing a file)', () => {
    for (const command of [
      "cat > t.ts <<'EOF'\nexpect(githubPost({ command: `gh pr comment 12 --body x` }))\nEOF",
      'gh api repos/o/r/pulls/12/comments --paginate',
      "gh api graphql -f query='query { repository(owner: \"o\") { id } }'",
      'gh api repos/o/r/pulls/1 -f state=closed',
      'gh pr view 12 --comments',
      'echo "run gh pr comment later"',
      "python3 - <<'EOF'\ncases = [\n  'echo hi; gh issue comment 3 --body-file /tmp/b.md',\n]\nEOF",
    ])
      expect(githubPost({ command }), command).toBeUndefined();
    expect(githubPost({ tool: 'mcp__github__list_pull_request_reviews', input: { owner: 'o' } })).toBeUndefined();
    expect(githubPost({ tool: 'Bash', input: { command: 'ls' } })).toBeUndefined();
  });
  it('adds the files a post sends that the agent wrote, a JSON one by its strings', () => {
    const written = new Map([['/tmp/review.md', AI_REVIEW], ['/tmp/c.json', JSON.stringify({ body: 'line one\nline two of the body', path: 'a.ts' })], ['/tmp/other.md', 'unrelated']]);
    const md = withFiles('gh pr comment 1 --body-file /tmp/review.md', written);
    expect(postedByAgent(AI_REVIEW, [postKey(md)])).toBe(true);
    expect(md).not.toContain('unrelated');
    const json = withFiles('gh api repos/o/r/pulls/1/comments --input /tmp/c.json', written);
    expect(postedByAgent('line one\nline two of the body', [postKey(json)])).toBe(true);
  });
});

describe('postedByAgent', () => {
  it('finds a comment in a command whatever its quoting', () => {
    const cmd = postKey(`gh pr comment 1 --body 'This handler swallows the error from saveConfig, so a failed write looks like success to the caller.'`);
    expect(postedByAgent(AI_REVIEW, [cmd])).toBe(true);
    const escaped = postKey(`gh api x -f body="don'\\''t swallow \\"errors\\" from saveConfig in handlers"`);
    expect(postedByAgent(`don't swallow "errors" from saveConfig in handlers`, [escaped])).toBe(true);
  });
  it('does not match a short comment, or one no agent posted', () => {
    expect(postedByAgent('fixed', [postKey('gh pr comment 1 --body fixed')])).toBe(false);
    expect(postedByAgent(AI_REVIEW, [postKey('gh pr comment 1 --body "something else entirely, much longer than that"')])).toBe(false);
  });
});

describe('config agentWritten', () => {
  it('is on by default with the default markers, and a patch keeps the other field', () => {
    const c = defaultConfig();
    expect(c.agentWritten).toEqual({ skip: true, markers: [...DEFAULT_MARKERS] });
    expect(mergeConfig(c, { agentWritten: { skip: false } }).agentWritten).toEqual({ skip: false, markers: [...DEFAULT_MARKERS] });
    expect(() => mergeConfig(c, { agentWritten: { markers: [''] } })).toThrow();
  });
});

describe('scan with agentWritten', () => {
  let db: Db;
  let home: string;
  let sources: Source[];
  const aw = { markers: DEFAULT_MARKERS };
  const texts = () => (db.prepare('SELECT text FROM evidence ORDER BY ts').all() as { text: string }[]).map((r) => r.text);

  beforeEach(() => {
    resetExec();
    forgetLogin();
    const root = mkdtempSync(join(tmpdir(), 'jlm-aw-'));
    home = join(root, 'claude');
    mkdirSync(join(home, 'projects/-p'), { recursive: true });
    const lines = [
      { type: 'user', uuid: 'u1', sessionId: 's1', cwd: '/p', timestamp: '2026-11-20T10:00:00Z', message: { role: 'user', content: 'always run the tests before you commit' } },
      { type: 'user', uuid: 'u2', sessionId: 's1', cwd: '/p', timestamp: '2026-11-20T10:01:00Z', message: { role: 'user', content: '🤖 AI review: the handler swallows errors' } },
      {
        type: 'assistant', uuid: 'a1', sessionId: 's1', cwd: '/p', timestamp: '2026-11-20T10:02:00Z',
        message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `GH_TOKEN=ghp_${'a'.repeat(36)} gh pr comment 1 --body "${AI_REVIEW}"` } }] },
      },
      {
        type: 'assistant', uuid: 'a2', sessionId: 's1', cwd: '/p', timestamp: '2026-11-20T10:03:00Z',
        message: {
          role: 'assistant',
          content: [
            { type: 'tool_use', name: 'Write', input: { file_path: '/tmp/reply.md', content: REPLY } },
            { type: 'tool_use', name: 'Bash', input: { command: 'gh pr comment 1 --body-file /tmp/reply.md' } },
          ],
        },
      },
    ];
    writeFileSync(join(home, 'projects/-p/s1.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    db = openDb(join(root, 'jlm.db'));
    sources = [{ ...claudeCodeSource, files: () => claudeCodeSource.files(home) }];
  });
  afterEach(() => resetExec());

  const gh = (comments: object[]) =>
    setExec(async (_c, args) => {
      const a = args.join(' ');
      if (a.includes('api user')) return { code: 0, stdout: 'me\n', stderr: '' };
      if (a.includes('search prs')) return { code: 0, stdout: JSON.stringify([{ number: 1, repository: { nameWithOwner: 'o/r' }, updatedAt: '2026-11-21T00:00:00Z' }]), stderr: '' };
      if (a.includes('pulls/1/comments')) return { code: 0, stdout: comments.map((c) => JSON.stringify(c)).join('\n'), stderr: '' };
      return { code: 0, stdout: '', stderr: '' };
    });
  const comment = (n: number, body: string, app: string | null = null) => ({ login: 'me', body, url: `u${n}`, ts: '2026-11-21T00:00:00Z', app });

  it('leaves out marked prompts, and comments an agent here or a GitHub App posted as the user', async () => {
    gh([comment(1, AI_REVIEW), comment(2, 'Summary from Copilot of what changed in this pull request', 'copilot'), comment(3, '🤖 Addressed in 1a2b3c'), comment(4, 'name this after what it does'), comment(5, REPLY)]);
    const r = await scan(db, { sources, since: '2026-01-01T00:00:00Z', github: { since: '2026-01-01T00:00:00Z', limit: 50 }, agentWritten: aw });
    expect(texts()).toEqual(['always run the tests before you commit', 'name this after what it does']);
    expect(r.agentWritten).toBe(5);
    // What the agent posted is kept redacted: the token on its command line is not.
    const posts = (db.prepare('SELECT text FROM agent_posts').all() as { text: string }[]).map((p) => p.text).join(' ');
    expect(posts).not.toContain('a'.repeat(36));
    expect(r.reviewComments).toBe(1);
  });

  it('knows a comment an agent posted with a token in it, though the post is kept redacted', async () => {
    const body = `The deploy logs print ghp_${'b'.repeat(36)} in plain text: rotate it and mask the variable`;
    const line = {
      type: 'assistant', uuid: 'a3', sessionId: 's2', cwd: '/p', timestamp: '2026-11-20T11:00:00Z',
      message: { role: 'assistant', content: [{ type: 'tool_use', name: 'Bash', input: { command: `gh pr comment 1 --body "${body}"` } }] },
    };
    writeFileSync(join(home, 'projects/-p/s2.jsonl'), JSON.stringify(line) + '\n');
    gh([comment(6, body)]);
    await scan(db, { sources, since: '2026-01-01T00:00:00Z', github: { since: '2026-01-01T00:00:00Z', limit: 50 }, agentWritten: aw });
    expect(texts().some((t) => t.includes('deploy logs'))).toBe(false);
  });

  it('keeps everything with the setting off, and turning it on forgets what is an agent\'s', async () => {
    gh([comment(1, AI_REVIEW), comment(4, 'name this after what it does')]);
    await scan(db, { sources, since: '2026-01-01T00:00:00Z', github: { since: '2026-01-01T00:00:00Z', limit: 50 } });
    expect(texts()).toHaveLength(4);
    expect(forgetAgentWritten(db, aw)).toBe(2);
    expect(texts()).toEqual(['always run the tests before you commit', 'name this after what it does']);
  });

  it("a GitHub App's comment stored with the setting off goes when its pull request is read again with it on", async () => {
    gh([comment(2, 'Summary from Copilot of what changed in this pull request', 'copilot')]);
    const github = { since: '2026-01-01T00:00:00Z', limit: 50 };
    await scan(db, { sources, since: github.since, github });
    expect(texts()).toContain('Summary from Copilot of what changed in this pull request');
    rereadAll(db);
    await scan(db, { sources, since: github.since, github, agentWritten: aw });
    expect(texts()).not.toContain('Summary from Copilot of what changed in this pull request');
  });
});

describe('codex posts', () => {
  it('reads the gh commands a Codex session ran that posted to GitHub', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-aw-codex-'));
    const f = join(dir, 'rollout-2026-11-20T10-00-00-0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b.jsonl');
    const lines = [
      { timestamp: '2026-11-20T10:00:00Z', type: 'session_meta', payload: { id: 'cx1', cwd: '/p', timestamp: '2026-11-20T10:00:00Z' } },
      { timestamp: '2026-11-20T10:01:00Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', `gh pr comment 1 --body "${AI_REVIEW}"`] }) } },
      { timestamp: '2026-11-20T10:02:00Z', type: 'response_item', payload: { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', 'git status'] }) } },
    ];
    writeFileSync(f, lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const s = await codexSource.parse(f);
    expect(s.posts).toHaveLength(1);
    expect(postedByAgent(AI_REVIEW, s.posts!.map(postKey))).toBe(true);
  });
});
