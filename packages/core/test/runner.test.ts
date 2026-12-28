import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { setExec, resetExec, type ExecFn } from '../src/exec.js';
import { runAgent, DENIED_COMMANDS, SECRET_READ_DENY, claudeArgs, classify } from '../src/runner/run.js';
import { NEXT_STEP, problemOf } from '../src/runner/problem.js';
import { detectAgents } from '../src/runner/detect.js';

afterEach(() => resetExec());

function capture(result: { code?: number; stdout?: string; stderr?: string } | Error, calls: { cmd: string; args: string[]; input?: string }[]) {
  const fn: ExecFn = async (cmd, args, opts) => {
    calls.push({ cmd, args, input: opts?.input });
    if (result instanceof Error) throw result;
    return { code: result.code ?? 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
  return fn;
}

const claudeOk = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: 'hello', total_cost_usd: 0.0123, usage: { input_tokens: 100, output_tokens: 20 } });

describe('runAgent claude', () => {
  it('runs headless with JSON output, prompt on stdin, no session persistence', async () => {
    const calls: { cmd: string; args: string[]; input?: string }[] = [];
    setExec(capture({ stdout: claudeOk }, calls));
    const r = await runAgent({ agent: 'claude', prompt: 'PROMPT', model: 'sonnet' });
    expect(r).toEqual({ ok: true, text: 'hello', usage: { inputTokens: 100, outputTokens: 20, costUsd: 0.0123 } });
    const { cmd, args, input } = calls[0];
    expect(cmd).toBe('claude');
    expect(args).toEqual(expect.arrayContaining(['-p', '--output-format', 'json', '--no-session-persistence', '--strict-mcp-config', '--model', 'sonnet']));
    expect(input).toBe('PROMPT');
  });

  it('disables every tool', async () => {
    const calls: { cmd: string; args: string[] }[] = [];
    setExec(capture({ stdout: claudeOk }, calls));
    await runAgent({ agent: 'claude', prompt: 'x' });
    const a = calls[0].args;
    expect(a[a.indexOf('--tools') + 1]).toBe('');
  });

  it('still denies commit, push, merge, PR actions and secret reads (a second line behind no tools)', async () => {
    const a = claudeArgs({ agent: 'claude', prompt: 'x' });
    const denied = a.slice(a.indexOf('--disallowedTools') + 1);
    for (const c of DENIED_COMMANDS) expect(denied).toContain(`Bash(${c}:*)`);
    for (const r of SECRET_READ_DENY) expect(denied).toContain(r);
    expect(a[a.indexOf('--permission-mode') + 1]).toBe('dontAsk');
    expect(a[a.indexOf('--setting-sources') + 1]).toBe('');
    expect(DENIED_COMMANDS).toEqual(['git commit', 'git push', 'git merge', 'git rebase', 'git reset', 'git checkout', 'gh pr merge', 'gh pr review', 'gh pr comment', 'gh pr close', 'gh pr edit', 'gh api', 'gh issue', 'curl', 'wget']);
  });

  it('maps errors: missing binary, rate limit, non-JSON, timeout, is_error', async () => {
    const enoent = Object.assign(new Error('spawn claude ENOENT'), { code: 'ENOENT' });
    setExec(capture(enoent, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'not-installed' });

    setExec(capture({ code: 1, stderr: 'Claude AI usage limit reached|1764000000' }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'quota' });

    setExec(capture({ stdout: JSON.stringify({ type: 'result', is_error: true, api_error_status: 429, result: 'Rate limited' }) }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'quota' });

    setExec(capture({ code: 1, stderr: 'Invalid API key · Please run /login' }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'not-logged-in' });

    setExec(capture({ stdout: 'not json' }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'bad-output' });

    setExec(capture(Object.assign(new Error('timeout'), { code: 'ETIMEDOUT' }), []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'timeout' });

    setExec(capture({ stdout: JSON.stringify({ type: 'result', is_error: true, result: 'something broke' }) }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'failed', message: 'something broke' });
  });

  it('calls no network, DNS failures, overload and 5xx unavailable (the learning run stops; nothing is counted)', async () => {
    for (const msg of ['API Error: Connection error.', 'connect ECONNREFUSED 127.0.0.1:443', 'getaddrinfo ENOTFOUND api.anthropic.com', 'API Error: 529 {"type":"overloaded_error"}', 'API Error: 503 Service Unavailable', 'fetch failed']) {
      setExec(capture({ stdout: JSON.stringify({ type: 'result', is_error: true, result: msg }) }, []));
      expect(await runAgent({ agent: 'claude', prompt: 'x' }), msg).toMatchObject({ ok: false, error: 'unavailable' });
    }
    setExec(capture({ stdout: JSON.stringify({ type: 'result', is_error: true, api_error_status: 500, result: 'Internal' }) }, []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'unavailable' });
    setExec(capture(Object.assign(new Error('connect ENETUNREACH'), { code: 'ENETUNREACH' }), []));
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ ok: false, error: 'unavailable' });
    expect(classify('Unexpected token in answer')).toBe('failed');
  });

  it('knows a limit, used-up credit and an expired sign-in in the words Claude Code uses, and no number that holds a 429 or 401', () => {
    const says: Record<string, string[]> = {
      quota: ["You've reached your Fable limit for this week. Switch models?", "You're out of extra usage", "You're out of usage credits. Run /usage-credits to keep using", 'Your org is out of usage · contact your admin', 'Credit balance is too low', "You've hit your monthly spend limit", "You've hit your session limit", 'API Error: 429 {"type":"error"}'],
      'not-logged-in': ['Failed to authenticate: this login reached its time limit · Sign in again to continue', 'Failed to authenticate: OAuth token revoked. Log in again.', 'Failed to authenticate: OAuth session expired and could not be refreshed', 'Session expired. Please run /login to sign in again.', 'OAuth token has expired', 'API Error: 401'],
      failed: ['prompt is too long: 214290 tokens > 200000 maximum', 'request req_01401429 was refused', 'You reached your goal: no limit found here, only prose', 'something broke'],
    };
    for (const [kind, texts] of Object.entries(says)) for (const t of texts) expect([t, classify(t)]).toEqual([t, kind]);
  });

  it('a failure with no message says why, and what it cost is kept', async () => {
    const failed = (o: object) => setExec(capture({ code: 1, stdout: JSON.stringify({ type: 'result', is_error: true, total_cost_usd: 0.42, usage: { input_tokens: 9, output_tokens: 3 }, ...o }) }, []));
    failed({ subtype: 'error_max_structured_output_retries' });
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toEqual({ ok: false, error: 'failed', message: 'error_max_structured_output_retries', usage: { inputTokens: 9, outputTokens: 3, costUsd: 0.42 } });
    failed({ subtype: 'error_during_execution', errors: ['no valid answer', 'gave up'] });
    expect(await runAgent({ agent: 'claude', prompt: 'x' })).toMatchObject({ message: 'no valid answer; gave up' });
  });
});

describe('runAgent codex', () => {
  const events = [
    JSON.stringify({ type: 'thread.started', thread_id: 't' }),
    JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'final answer' } }),
    JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 7 } }),
  ].join('\n');

  it('runs codex exec read-only, ephemeral, JSON events, prompt on stdin', async () => {
    const calls: { cmd: string; args: string[]; input?: string }[] = [];
    setExec(capture({ stdout: events }, calls));
    const r = await runAgent({ agent: 'codex', prompt: 'P' });
    expect(r).toEqual({ ok: true, text: 'final answer', usage: { inputTokens: 50, outputTokens: 7 } });
    const { cmd, args, input } = calls[0];
    expect(cmd).toBe('codex');
    expect(args[0]).toBe('exec');
    expect(args).toEqual(expect.arrayContaining(['--json', '--ephemeral', '--sandbox', 'read-only', '--skip-git-repo-check']));
    expect(args[args.length - 1]).toBe('-');
    // I8: no MCP servers for runs JustLikeMe starts
    expect(args.join(' ')).toContain('-c mcp_servers={}');
    expect(input).toBe('P');
  });

  it('maps a rate-limit error event to quota', async () => {
    setExec(capture({ code: 1, stdout: JSON.stringify({ type: 'error', message: "You've hit your usage limit." }) }, []));
    expect(await runAgent({ agent: 'codex', prompt: 'x' })).toMatchObject({ ok: false, error: 'quota' });
  });

  it('reports bad-output when no agent message arrives', async () => {
    setExec(capture({ stdout: JSON.stringify({ type: 'turn.completed', usage: {} }) }, []));
    expect(await runAgent({ agent: 'codex', prompt: 'x' })).toMatchObject({ ok: false, error: 'bad-output' });
  });
});

describe('detectAgents', () => {
  it('reports installed + logged-in state with hints', async () => {
    setExec(async (cmd, args) => {
      const a = `${cmd} ${args.join(' ')}`;
      if (a === 'claude --version') return { code: 0, stdout: '2.1.330 (Claude Code)\n', stderr: '' };
      if (a === 'claude auth status --json') return { code: 0, stdout: JSON.stringify({ loggedIn: true }), stderr: '' };
      if (cmd === 'codex') throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
      if (a === 'gh --version') return { code: 0, stdout: 'gh version 2.80.0 (2026-10-01)\n', stderr: '' };
      if (a === 'gh auth status') return { code: 1, stdout: '', stderr: 'You are not logged into any GitHub hosts.' };
      return { code: 1, stdout: '', stderr: '' };
    });
    const d = await detectAgents({ env: {} });
    expect(d.claude).toEqual({ installed: true, version: '2.1.330', loggedIn: true });
    expect(d.codex.installed).toBe(false);
    expect(d.codex.hint).toMatch(/npm install -g @openai\/codex|brew install/);
    expect(d.gh).toMatchObject({ installed: true, version: '2.80.0', loggedIn: false });
    expect(d.gh.hint).toBe('gh auth login');
  });

  const claudeOnly = (auth: object) => async (cmd: string, args: string[]) => {
    const a = `${cmd} ${args.join(' ')}`;
    if (a === 'claude --version') return { code: 0, stdout: '2.1.330 (Claude Code)\n', stderr: '' };
    if (a === 'claude auth status --json') return { code: 0, stdout: JSON.stringify(auth), stderr: '' };
    throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
  };

  it('warns, without the value, when ANTHROPIC_API_KEY would bill the API instead of the subscription', async () => {
    setExec(claudeOnly({ loggedIn: true, authMethod: 'api_key', apiKeySource: 'ANTHROPIC_API_KEY' }));
    const d = await detectAgents({ env: { ANTHROPIC_API_KEY: 'sk-ant-secret-value' } });
    expect(d.claude.warnings).toEqual([
      { code: 'anthropic-api-key', message: expect.stringContaining('ANTHROPIC_API_KEY'), hint: expect.stringContaining('unset ANTHROPIC_API_KEY') },
    ]);
    expect(JSON.stringify(d)).not.toContain('sk-ant-secret-value');
    expect(d.claude.loggedIn).toBe(true);
  });

  it('warns about ANTHROPIC_AUTH_TOKEN too', async () => {
    setExec(claudeOnly({ loggedIn: true, authMethod: 'oauth_token' }));
    const d = await detectAgents({ env: { ANTHROPIC_AUTH_TOKEN: 'tok-secret' } });
    expect(d.claude.warnings?.[0]).toMatchObject({ code: 'anthropic-api-key', message: expect.stringContaining('ANTHROPIC_AUTH_TOKEN') });
    expect(JSON.stringify(d)).not.toContain('tok-secret');
  });

  it('warns when claude itself reports API-key auth from another source (e.g. apiKeyHelper)', async () => {
    setExec(claudeOnly({ loggedIn: true, authMethod: 'api_key', apiKeySource: 'apiKeyHelper' }));
    const d = await detectAgents({ env: {} });
    expect(d.claude.warnings?.[0]).toMatchObject({ code: 'anthropic-api-key', message: expect.stringContaining('apiKeyHelper') });
  });

  it('warns when Claude Code settings auth (apiKeyHelper, Bedrock, Vertex) will not be used by JustLikeMe runs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'jlm-cc-'));
    setExec(claudeOnly({ loggedIn: true, authMethod: 'claude.ai' }));
    for (const [settings, word] of [
      [{ apiKeyHelper: '/usr/local/bin/get-key --secret-flag' }, 'apiKeyHelper'],
      [{ env: { CLAUDE_CODE_USE_BEDROCK: '1', AWS_SECRET_ACCESS_KEY: 'shh-secret' } }, 'Bedrock'],
      [{ env: { CLAUDE_CODE_USE_VERTEX: 'true' } }, 'Vertex'],
    ] as const) {
      writeFileSync(join(dir, 'settings.json'), JSON.stringify(settings));
      const d = await detectAgents({ env: { CLAUDE_CONFIG_DIR: dir } });
      const w = d.claude.warnings?.find((x) => x.code === 'settings-auth');
      expect(w?.message).toContain(word);
      expect(w?.message).toMatch(/settings/);
      expect(JSON.stringify(d)).not.toMatch(/secret/);
    }
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_USE_BEDROCK: '0' }, model: 'opus' }));
    expect((await detectAgents({ env: { CLAUDE_CONFIG_DIR: dir } })).claude.warnings).toBeUndefined();
    rmSync(dir, { recursive: true });
  });

  it('no warning with a subscription login and no key in the environment', async () => {
    setExec(claudeOnly({ loggedIn: true, authMethod: 'claude.ai' }));
    const d = await detectAgents({ env: { ANTHROPIC_API_KEY: '' } });
    expect(d.claude.warnings).toBeUndefined();
  });
});




describe('a run error with its next step', () => {
  it('splits the kind from the message and says what to do', () => {
    expect(problemOf('quota: You hit your limit: resets 5pm')).toEqual({ kind: 'quota', message: 'You hit your limit: resets 5pm', next: NEXT_STEP.quota });
    expect(problemOf('cancelled: Cancelled')).toEqual({ kind: 'cancelled', message: 'Cancelled' });
    // Not the runner's own: shown as it is.
    for (const e of ['Interrupted — JustLikeMe was closed', 'database is not open', 'constructor: x', 'ENOSPC: no space left']) expect(problemOf(e)).toEqual({ message: e });
  });
});
