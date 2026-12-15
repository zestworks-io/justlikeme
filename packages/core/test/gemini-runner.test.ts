import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, expect, afterEach } from 'vitest';
import { setExec, resetExec, type ExecFn } from '../src/exec.js';
import { GEMINI_RUN_PREFIX, geminiRunDir, parseGemini, removeGeminiRunChats, runAgent } from '../src/runner/run.js';
import { detectAgents, geminiSignedIn } from '../src/runner/detect.js';
import { geminiSource } from '../src/sources/gemini.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-gemini-run-');
afterEach(() => resetExec());

type Call = { cmd: string; args: string[]; input?: string; cwd?: string };
const ok = (response: string) =>
  JSON.stringify({
    session_id: 'x',
    response,
    stats: { models: { 'gemini-3-pro': { tokens: { input: 80, prompt: 100, candidates: 15, total: 125, cached: 20, thoughts: 5, tool: 0 } } }, tools: {}, files: {} },
  });
function capture(result: { code?: number; stdout?: string; stderr?: string }, calls: Call[], during?: (cwd: string, args: string[]) => void): ExecFn {
  return async (cmd, args, opts) => {
    calls.push({ cmd, args, input: opts?.input, cwd: opts?.cwd });
    during?.(opts?.cwd ?? '', args);
    return { code: result.code ?? 0, stdout: result.stdout ?? '', stderr: result.stderr ?? '' };
  };
}
const gemini = () => join(home.root(), 'gemini', '.gemini');

describe('runAgent gemini', () => {
  it('runs headless with JSON out, the prompt on stdin, in its own folder, with no tools, MCP servers or extensions', async () => {
    const calls: Call[] = [];
    setExec(capture({ stdout: ok('hello') }, calls));
    const r = await runAgent({ agent: 'gemini', prompt: 'PROMPT', model: 'gemini-3-pro' });
    expect(r).toEqual({
      ok: true,
      text: 'hello',
      usage: { inputTokens: 80, outputTokens: 20, byModel: { 'gemini-3-pro': { inputTokens: 80, outputTokens: 20, cacheReadTokens: 20 } } },
    });
    const { cmd, args, input, cwd } = calls[0];
    expect(cmd).toBe('gemini');
    expect(input).toBe('PROMPT');
    expect(cwd).toBe(geminiRunDir());
    expect(args).toEqual(expect.arrayContaining(['--output-format', 'json', '-e', 'none', '-m', 'gemini-3-pro']));
    // Never headless-with-approval flags: nothing may run without asking, and nothing can be asked.
    for (const f of ['-y', '--yolo', '--approval-mode', '-p', '--prompt']) expect(args).not.toContain(f);
    const policy = args[args.indexOf('--admin-policy') + 1];
    expect(readFileSync(policy, 'utf8')).toMatch(/toolName = "\*"\ndecision = "deny"/);
    expect(args[args.indexOf('--allowed-mcp-server-names') + 1]).toMatch(/^__/);
    expect(args[args.indexOf('--session-id') + 1].startsWith(GEMINI_RUN_PREFIX)).toBe(true);
  });

  it('asks for the JSON schema in the prompt (Gemini CLI has no schema flag)', async () => {
    const calls: Call[] = [];
    setExec(capture({ stdout: ok('{"a":1}') }, calls));
    await runAgent({ agent: 'gemini', prompt: 'P', jsonSchema: { type: 'object', properties: { a: { type: 'number' } } } });
    expect(calls[0].input).toMatch(/^P\n\n.*JSON Schema:\n\{"type":"object"/s);
  });

  it("deletes the chat file its run left, and only that project's", async () => {
    const runs = join(gemini(), 'tmp', 'runs');
    const mine = join(gemini(), 'tmp', 'mine');
    setExec(capture({ stdout: ok('x') }, [], (cwd, args) => {
      const id = args[args.indexOf('--session-id') + 1];
      for (const [dir, root] of [[runs, realpathSync(cwd)], [mine, '/work/mine']]) {
        mkdirSync(join(dir, 'chats'), { recursive: true });
        writeFileSync(join(dir, '.project_root'), root);
        writeFileSync(join(dir, 'chats', `session-2026-11-29T10-00-${id.slice(0, 8)}.jsonl`), '{}\n');
      }
    }));
    await runAgent({ agent: 'gemini', prompt: 'x' });
    expect(readdir(join(runs, 'chats'))).toEqual([]);
    expect(readdir(join(mine, 'chats'))).toHaveLength(1);
  });

  it('maps errors: not signed in (exit 41), quota, a JSON error on stderr, non-JSON', () => {
    expect(parseGemini({ code: 41, stdout: '', stderr: JSON.stringify({ error: { type: 'Error', message: 'Please set an Auth method in your settings', code: 41 } }) })).toMatchObject({ ok: false, error: 'not-logged-in' });
    expect(parseGemini({ code: 1, stdout: JSON.stringify({ error: { type: 'ApiError', message: 'Quota exceeded for quota metric', code: 429 } }), stderr: '' })).toMatchObject({ ok: false, error: 'quota' });
    expect(parseGemini({ code: 1, stdout: '', stderr: 'Loaded cached credentials.\n{"error":{"type":"FatalError","message":"boom"}}' })).toMatchObject({ ok: false, error: 'failed', message: 'boom' });
    expect(parseGemini({ code: 0, stdout: 'not json', stderr: '' })).toMatchObject({ ok: false, error: 'bad-output' });
    expect(parseGemini({ code: 0, stdout: JSON.stringify({ response: 'r' }), stderr: '' })).toEqual({ ok: true, text: 'r', usage: {} });
  });
});

const readdir = (d: string): string[] => (existsSync(d) ? readdirSync(d) : []);

describe('Gemini CLI sign-in and detection', () => {
  it("is signed in by its settings' auth method, an auth variable, or its .env", () => {
    mkdirSync(gemini(), { recursive: true });
    expect(geminiSignedIn({}, gemini())).toBe(false);
    expect(geminiSignedIn({ GEMINI_API_KEY: 'k' }, gemini())).toBe(true);
    writeFileSync(join(gemini(), '.env'), 'export GEMINI_API_KEY=abc\n');
    expect(geminiSignedIn({}, gemini())).toBe(true);
    writeFileSync(join(gemini(), '.env'), 'GEMINI_API_KEY=\n');
    expect(geminiSignedIn({}, gemini())).toBe(false);
    writeFileSync(join(gemini(), 'settings.json'), '// mine\n{ "security": { "auth": { "selectedType": "oauth-personal" } } }');
    expect(geminiSignedIn({}, gemini())).toBe(true);
  });

  it('reports the CLI with its version, and how to sign in when it is not', async () => {
    setExec(async (cmd, args) => (cmd === 'gemini' && args[0] === '--version' ? { code: 0, stdout: '0.71.1\n', stderr: '' } : { code: 1, stdout: '', stderr: '' }));
    const d = await detectAgents({ env: { GEMINI_CLI_HOME: join(home.root(), 'gemini') } });
    expect(d.gemini).toEqual({ installed: true, version: '0.71.1', loggedIn: false, hint: 'gemini' });
  });

  it('without the CLI, Antigravity alone (no Gemini CLI sessions folder) is not Gemini CLI', async () => {
    setExec(async () => ({ code: 127, stdout: '', stderr: '' }));
    mkdirSync(join(gemini(), 'antigravity-cli'), { recursive: true });
    const env = { GEMINI_CLI_HOME: join(home.root(), 'gemini') };
    expect((await detectAgents({ env })).gemini.installed).toBe(false);
    mkdirSync(join(gemini(), 'tmp'), { recursive: true });
    // Used here (read, given rules), but with no command it cannot run learning: never counted as signed in.
    expect((await detectAgents({ env })).gemini).toEqual({ installed: true, noCli: true, hint: 'npm install -g @google/gemini-cli' });
  });

  it('Claude Code and Codex used through an IDE extension only, with no CLI, count as used here', async () => {
    setExec(async () => ({ code: 127, stdout: '', stderr: '' }));
    const env = { CLAUDE_CONFIG_DIR: join(home.root(), 'ide-claude'), CODEX_HOME: join(home.root(), 'ide-codex') };
    expect(await detectAgents({ env })).toMatchObject({ claude: { installed: false }, codex: { installed: false } });
    mkdirSync(env.CLAUDE_CONFIG_DIR, { recursive: true });
    mkdirSync(env.CODEX_HOME, { recursive: true });
    expect(await detectAgents({ env })).toMatchObject({ claude: { installed: true, noCli: true }, codex: { installed: true, noCli: true } });
  });
});

describe('the Gemini session reader and JustLikeMe runs', () => {
  it("never reads JustLikeMe's own runs as the user's words: their folder is skipped, and a run id anywhere has no messages", async () => {
    const tmp = join(gemini(), 'tmp');
    const line = (id: string) => [JSON.stringify({ sessionId: id, startTime: '2026-11-29T10:00:00Z' }), JSON.stringify({ id: 'm1', timestamp: '2026-11-29T10:00:01Z', type: 'user', content: 'Extract rules from these quotes' })].join('\n');
    for (const [p, root, id] of [['runs', geminiRunDir(), `${GEMINI_RUN_PREFIX}1`], ['mine', '/work/mine', 'user-1'], ['moved', '/work/moved', `${GEMINI_RUN_PREFIX}2`]]) {
      mkdirSync(join(tmp, p, 'chats'), { recursive: true });
      writeFileSync(join(tmp, p, '.project_root'), root);
      writeFileSync(join(tmp, p, 'chats', `session-2026-11-29T10-00-${id.slice(0, 8)}.jsonl`), line(id));
    }
    const files = await geminiSource.files(gemini());
    expect(files.some((f) => f.includes(join('tmp', 'runs')))).toBe(false);
    const moved = files.find((f) => f.includes(join('tmp', 'moved')))!;
    expect((await geminiSource.parse(moved)).messages).toEqual([]);
    const mine = files.find((f) => f.includes(join('tmp', 'mine')))!;
    expect((await geminiSource.parse(mine)).messages.map((m) => m.text)).toEqual(['Extract rules from these quotes']);
  });
});

describe('removeGeminiRunChats', () => {
  it('does nothing without a Gemini folder', () => {
    expect(() => removeGeminiRunChats(join(home.root(), 'nope'), geminiRunDir())).not.toThrow();
  });
});
