import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { appendFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { copilotSource } from '../src/sources/copilot.js';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, plan } from '../src/apply/apply.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

const FIX = join(__dirname, 'fixtures', 'copilot');
const WS = join(FIX, 'Code', 'User', 'workspaceStorage', 'abc123', 'chatSessions');
const saved = { ...process.env };
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jlm-copilot-'));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(tmp, { recursive: true, force: true });
});

describe('Copilot sessions', () => {
  it('reads a VS Code chat session (.json): the request, its project, and the file it edited', async () => {
    const s = await copilotSource.parse(join(WS, '11111111-1111-4111-8111-111111111111.json'));
    expect(s).toMatchObject({ id: '11111111-1111-4111-8111-111111111111', agent: 'copilot', project: '/tmp/jlm-fixture-proj' });
    const users = s.messages.filter((m) => m.isOriginal);
    expect(users[0].text).toBe('Add a greet(name) function to src/app.ts and export it');
    expect(users[0].files).toEqual(['src/app.ts']);
    expect(s.messages.some((m) => m.role === 'assistant')).toBe(true);
    expect(s.startedAt).toBe(new Date(1795856400000).toISOString());
  });

  it('reads the newer .jsonl change log by replaying it', async () => {
    const s = await copilotSource.parse(join(WS, '22222222-2222-4222-8222-222222222222.jsonl'));
    expect(s.project).toBe('/tmp/jlm-fixture-proj');
    const users = s.messages.filter((m) => m.isOriginal);
    expect(users).toHaveLength(1);
    expect(users[0].files).toEqual(['src/app.ts']);
  });

  it('a .jsonl caught mid-write still reads what is complete', async () => {
    const dir = join(tmp, 'ws', 'h1', 'chatSessions');
    mkdirSync(dir, { recursive: true });
    cpSync(join(WS, '..', 'workspace.json'), join(tmp, 'ws', 'h1', 'workspace.json'));
    const f = join(dir, 'cut.jsonl');
    cpSync(join(WS, '22222222-2222-4222-8222-222222222222.jsonl'), f);
    appendFileSync(f, '{"kind":2,"k":["requests"],"v":[{"requestId":"x","mess');
    const s = await copilotSource.parse(f);
    expect(s.messages.filter((m) => m.isOriginal)).toHaveLength(1);
  });

  it('reads a Copilot CLI session (events.jsonl): typed messages, folder, edited files', async () => {
    const s = await copilotSource.parse(join(FIX, '.copilot', 'session-state', '33333333-3333-4333-8333-333333333333', 'events.jsonl'));
    expect(s).toMatchObject({ id: '33333333-3333-4333-8333-333333333333', project: '/tmp/jlm-fixture-proj', startedAt: '2026-11-25T09:00:00.000Z' });
    const users = s.messages.filter((m) => m.isOriginal);
    expect(users.map((u) => u.text)).toEqual(['add input validation to the signup form', 'always validate on the server too, never trust the client']);
    expect(users[1].files).toEqual(['src/signup.ts', 'src/validate.ts']);
  });

  it('finds CLI sessions in its home and VS Code sessions in the VS Code user folder', async () => {
    process.env.HOME = tmp;
    delete process.env.XDG_CONFIG_HOME; // set on CI runners: the VS Code folder is then under it
    const home = join(tmp, '.copilot');
    cpSync(join(FIX, '.copilot'), home, { recursive: true });
    const vscode = process.platform === 'darwin' ? join(tmp, 'Library', 'Application Support', 'Code', 'User') : process.platform === 'win32' ? join(tmp, 'AppData', 'Roaming', 'Code', 'User') : join(tmp, '.config', 'Code', 'User');
    if (process.platform === 'win32') process.env.APPDATA = join(tmp, 'AppData', 'Roaming');
    cpSync(join(FIX, 'Code', 'User'), vscode, { recursive: true });
    const files = await copilotSource.files(home);
    expect(files.map((f) => f.split(/[\\/]/).slice(-2).join('/')).sort()).toEqual([
      '33333333-3333-4333-8333-333333333333/events.jsonl',
      'chatSessions/11111111-1111-4111-8111-111111111111.json',
      'chatSessions/22222222-2222-4222-8222-222222222222.jsonl',
    ]);
  });
});

describe('apply for Copilot', GIT_SUITE, () => {
  const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });
  it("writes its instructions file and applyTo files, never skills of its own, and keeps Claude's skills while it is on", async () => {
    const claude = join(tmp, 'claude');
    const copilot = join(tmp, 'copilot');
    mkdirSync(claude);
    mkdirSync(copilot);
    const project = join(tmp, 'proj');
    mkdirSync(project);
    execFileSync('git', ['init', '-q'], { cwd: project });
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, COPILOT_HOME: copilot, CODEX_HOME: join(tmp, 'no-codex'), JLM_HOME: join(tmp, 'jlm'), GEMINI_CLI_HOME: join(tmp, 'gh'), HOME: join(tmp, 'home') });
    const store = new PlaybookStore(openDb(':memory:'), join(tmp, 'jlm', 'playbooks'));
    store.upsert(r('g1', 'Release notes are concise'));
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts', 'test/**'] }));
    store.upsert(r('p1', 'Use the design tokens', { scope: `project:${project}`, paths: ['packages/ui/**'] }));
    expect(applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { claude: false } })).failed).toEqual([]);
    expect(readFileSync(join(copilot, 'copilot-instructions.md'), 'utf8')).toContain('Release notes are concise');
    const ins = readFileSync(join(copilot, 'instructions', 'jlm-release.instructions.md'), 'utf8');
    expect(ins).toContain("applyTo: '**/*.test.ts, test/**'");
    expect(ins).toContain('Tests use the fake clock');
    expect(readFileSync(join(copilot, 'copilot-instructions.md'), 'utf8')).not.toContain('Tests use the fake clock');
    // A project rule with paths: a git-ignored instructions file in the repo.
    expect(readFileSync(join(project, '.github', 'instructions', 'jlm-release.instructions.md'), 'utf8')).toContain('Use the design tokens');
    expect(readFileSync(join(project, '.git', 'info', 'exclude'), 'utf8').split('\n')).toContain('.github/instructions/jlm-release.instructions.md');
    expect(existsSync(join(copilot, 'skills'))).toBe(false);
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(true);
  });
});

describe('Copilot change log safety', () => {
  it('a change log path through __proto__ or constructor is ignored', async () => {
    const dir = join(tmp, 'ws2', 'h', 'chatSessions');
    mkdirSync(dir, { recursive: true });
    const f = join(dir, 'p.jsonl');
    const { writeFileSync } = await import('node:fs');
    writeFileSync(f, [JSON.stringify({ kind: 0, v: { sessionId: 'p', requests: [] } }), JSON.stringify({ kind: 1, k: ['__proto__', 'polluted'], v: true }), JSON.stringify({ kind: 1, k: ['constructor', 'prototype', 'polluted'], v: true })].join('\n'));
    await copilotSource.parse(f);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});
