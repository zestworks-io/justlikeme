import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { clineSource, typedText } from '../src/sources/cline.js';
import { clineHome, vscodeUserDirs } from '../src/paths.js';
import { allSources } from '../src/sources/index.js';

const saved = { ...process.env };
let tmp: string;
let data: string;
const put = (f: string, v: unknown) => {
  mkdirSync(dirname(f), { recursive: true });
  writeFileSync(f, JSON.stringify(v));
};
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jlm-cline-'));
  process.env.HOME = tmp;
  delete process.env.CLINE_DIR;
  delete process.env.CLINE_DATA_DIR;
  delete process.env.CLINE_SESSION_DATA_DIR;
  // The VS Code folder must be under the temp home too, or a test writes into the machine's own (as on CI runners).
  delete process.env.XDG_CONFIG_HOME;
  if (process.platform === 'win32') process.env.APPDATA = join(tmp, 'AppData', 'Roaming');
  data = join(tmp, '.cline', 'data');
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(tmp, { recursive: true, force: true });
});

const t = 1764583200000;
const text = (s: string) => [{ type: 'text', text: s }];
function sdkSession(id: string, agent = 'lead') {
  const dir = join(data, 'sessions', id);
  put(join(dir, `${id}.json`), { version: 1, session_id: id, source: 'vscode', cwd: '/work/shop/pkg', workspace_root: '/work/shop', started_at: '2026-12-01T10:00:00.000Z' });
  put(join(dir, `${id}.messages.json`), {
    version: 1, agent, sessionId: id,
    messages: [
      { id: 'm1', role: 'user', ts: t, content: text(`<mode_notice>Plan mode</mode_notice>\n<user_input mode="act">always use pnpm 'src/a.ts' (see below for file content)\n\n<file_content path="src/a.ts">\nconst x = 1;\n</file_content></user_input>`) },
      { id: 'm2', role: 'assistant', ts: t + 1000, content: [{ type: 'text', text: 'OK' }, { type: 'tool_use', name: 'read_file' }] },
      { id: 'm3', role: 'user', ts: t + 2000, content: [{ type: 'tool_result', content: 'The user provided the following feedback:\n<feedback>\nno\n</feedback>' }] },
      { id: 'm4', role: 'user', ts: t + 3000, content: text('Summary of the conversation so far'), metadata: { kind: 'compaction_summary' } },
      { id: 'm5', role: 'user', ts: t + 4000, content: '<user_command slash="release">patch</user_command>' },
      { id: 'm6', role: 'user', ts: t + 5000, content: text('[TASK RESUMPTION] This task was interrupted') },
    ],
  });
  // A subagent of this session writes its own transcript in the same folder: never read.
  put(join(dir, 'sub-1.messages.json'), { version: 1, agent: 'subagent', messages: [{ role: 'user', content: 'look for config' }] });
}
function legacyTask(root: string, id: string, says: object[], cwd?: string) {
  put(join(root, 'tasks', id, 'ui_messages.json'), says);
  if (cwd) put(join(root, 'state', 'taskHistory.json'), [{ id, ts: t, task: 'x', cwdOnTaskInitialization: cwd }]);
}

describe('Cline sessions', () => {
  it('lives in ~/.cline (CLINE_DIR), its data in data/ (CLINE_DATA_DIR)', () => {
    expect(clineHome({ HOME: '/h' })).toBe(join('/h', '.cline'));
    expect(clineHome({ HOME: '/h', CLINE_DIR: '/c' })).toBe('/c');
  });

  it('reads a v4 session: only what was typed, without the mentioned files, tool results, summaries or resumptions', async () => {
    sdkSession('s1');
    const [f] = await clineSource.files(data);
    expect(f).toBe(join(data, 'sessions', 's1', 's1.messages.json'));
    const s = await clineSource.parse(f!);
    expect(s).toMatchObject({ id: 's1', agent: 'cline', project: '/work/shop', startedAt: '2026-12-01T10:00:00.000Z' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([
      ['user', "always use pnpm 'src/a.ts'", true],
      ['assistant', 'OK', false],
      ['user', '/release patch', true],
    ]);
  });

  it("a subagent's or teammate's session was not typed by the user", async () => {
    sdkSession('s2', 'teammate');
    const s = await clineSource.parse(join(data, 'sessions', 's2', 's2.messages.json'));
    expect(s.messages.some((m) => m.isOriginal)).toBe(false);
  });

  it("reads tasks from before v4 (VS Code's globalStorage and the data folder), once when v4 continued them", async () => {
    sdkSession('1700000000001');
    const vscode = join(vscodeUserDirs()[0]!, 'globalStorage', 'saoudrizwan.claude-dev');
    const says = [
      { ts: t, type: 'say', say: 'task', text: 'write tests first' },
      { ts: t + 1, type: 'say', say: 'text', text: 'Sure.' },
      { ts: t + 2, type: 'ask', ask: 'followup', text: 'Which framework?' },
      { ts: t + 3, type: 'say', say: 'user_feedback', text: 'vitest' },
      { ts: t + 4, type: 'say', say: 'text', text: 'partial…', partial: true },
      { ts: t + 5, type: 'say', say: 'completion_result', text: 'Tests added.' },
    ];
    legacyTask(vscode, '1700000000000', says, '/work/old');
    legacyTask(vscode, '1700000000001', says);
    legacyTask(data, '1700000000002', [{ ts: t, type: 'say', say: 'task', text: 'from the CLI' }]);
    const files = await clineSource.files(data);
    expect(files).toEqual([
      join(data, 'sessions', '1700000000001', '1700000000001.messages.json'),
      join(data, 'tasks', '1700000000002', 'ui_messages.json'),
      join(vscode, 'tasks', '1700000000000', 'ui_messages.json'),
    ]);
    const s = await clineSource.parse(files[2]!);
    expect(s).toMatchObject({ id: '1700000000000', agent: 'cline', project: '/work/old' });
    expect(s.messages.map((m) => [m.role, m.text, m.isOriginal])).toEqual([
      ['user', 'write tests first', true],
      ['assistant', 'Sure.', false],
      ['user', 'vitest', true],
      ['assistant', 'Tests added.', false],
    ]);
    expect((await clineSource.parse(files[1]!)).project).toBe('');
  });

  it('keeps the typed words of a task from before v4 continued in v4', () => {
    expect(typedText('<task>\nkeep commits small\n</task>\n\n<environment_details>…</environment_details>')).toBe('keep commits small');
    expect(typedText('<hook_context source="x">…</hook_context>')).toBe('');
    expect(typedText('plain words')).toBe('plain words');
  });

  it('has no sessions without its folder, and is registered', async () => {
    expect(await clineSource.files(data)).toEqual([]);
    expect(allSources().map((x) => x.agent)).toContain('cline');
  });
});
