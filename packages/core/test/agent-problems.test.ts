import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { agentProblems } from '../src/agents/problems.js';
import { agentByKey } from '../src/agents/index.js';
import type { Rule } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

// The agents' commands as found on this computer would make results depend on what the developer has installed
// (CI has no `claude`): every agent is installed and signed in here.
vi.mock('../src/runner/detect.js', async (orig) => {
  const real = await orig<typeof import('../src/runner/detect.js')>();
  const on = { installed: true, loggedIn: true };
  return { ...real, detectLocalAgents: async () => ({ claude: on, codex: on, gemini: on, cursor: on, copilot: on, opencode: on, kilo: on, cline: on, antigravity: on }) };
});

const saved = { ...process.env };
let root: string;
let core: Core;
let claude: string;
let copilot: string;
let oc: string;
const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-agents-')));
  claude = join(root, 'claude');
  copilot = join(root, 'copilot');
  oc = join(root, 'xdg', 'opencode');
  for (const d of [claude, copilot, oc]) mkdirSync(d, { recursive: true });
  Object.assign(process.env, {
    JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: claude, COPILOT_HOME: copilot, XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'data'),
    CODEX_HOME: join(root, 'no-codex'), GEMINI_CLI_HOME: join(root, 'no-gemini'), HOME: join(root, 'home'),
  });
  const db = openDb(':memory:');
  const store = new PlaybookStore(db, join(root, 'jlm', 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise'));
  store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
  core = new Core({ db, store, config: defaultConfig(), run: async () => ({ ok: true, text: '{"candidates":[]}', usage: {} }) });
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

const byKey = async (key: string) => (await core.agents()).find((a) => a.key === key)!;

describe('agent problems (pure)', () => {
  it('a signed-out learning agent, changes waiting, and files that cannot be written', () => {
    const p = agentProblems({
      d: agentByKey('claude'), isLearner: true, loggedIn: false, rulesOn: true, installed: true, ownSkills: [],
      targets: [{ path: '/x/CLAUDE.md', kind: 'block', rules: 1, pending: true }], errors: [{ target: '/p/CLAUDE.local.md', error: 'symlink' }],
    });
    expect(p.map((x) => x.id)).toEqual(['signed-out', 'changes-waiting', 'cannot-write']);
    expect(p.find((x) => x.id === 'signed-out')!.detail).toBe('claude auth login');
  });

  it('a learning agent whose command is not found says how to install it, not how to sign in', () => {
    const p = agentProblems({ d: agentByKey('gemini'), isLearner: true, noCli: true, signInHint: 'npm install -g @google/gemini-cli', rulesOn: true, installed: true, ownSkills: [], targets: [], errors: [] });
    expect(p).toEqual([{ id: 'no-cli', detail: 'npm install -g @google/gemini-cli', fixes: [] }]);
  });
});

describe('/api/agents: targets, problems, fixes', GIT_SUITE, () => {
  it("each agent's files match what apply would write, with borrowed Claude files marked", async () => {
    const plan = await core.applyPlan();
    const agents = await core.agents();
    const copilotRows = agents.find((a) => a.key === 'copilot')!.targets;
    expect(copilotRows.map((t) => t.path)).toEqual(expect.arrayContaining([join(copilot, 'copilot-instructions.md'), join(copilot, 'instructions', 'jlm-release.instructions.md')]));
    expect(copilotRows.find((t) => t.path.endsWith('jlm-release.instructions.md'))).toMatchObject({ kind: 'rule-file', paths: ['**/*.test.ts'], pending: true, rules: 1 });
    // Copilot reads Claude Code's skills: shown as borrowed.
    expect(copilotRows.find((t) => t.path === join(claude, 'skills'))).toMatchObject({ via: 'claude' });
    // Every pending row is a planned change for that agent.
    for (const a of agents) for (const t of a.targets.filter((x) => x.pending && x.kind !== 'skills')) expect(plan.map((c) => c.target)).toContain(t.path);
    expect(agents.find((a) => a.key === 'claude')!.problems.map((p) => p.id)).toContain('changes-waiting');
  });

  it('after apply, files already written are listed as not pending', async () => {
    await core.apply();
    const rows = (await byKey('copilot')).targets;
    expect(rows.find((t) => t.path === join(copilot, 'copilot-instructions.md'))).toMatchObject({ pending: false, rules: 1 });
    expect((await byKey('copilot')).problems.map((p) => p.id)).not.toContain('changes-waiting');
    expect((await byKey('copilot')).lastAppliedAt).toBeTruthy();
    // An agent nothing was written for has no apply time, though JustLikeMe's shared skill source was written.
    expect((await byKey('antigravity')).lastAppliedAt).toBeNull();
  });

  it('OpenCode without its own AGENTS.md asks once; the choice is saved and the problem goes', async () => {
    expect((await byKey('opencode')).problems.map((p) => p.id)).toContain('opencode-fallback');
    const after = await core.fixAgent('opencode', 'opencode-fallback', 'own');
    expect(after.problems.map((p) => p.id)).not.toContain('opencode-fallback');
    expect(core.config.agents.opencode.claudeFallback).toBe('own');
    expect(after.targets.map((t) => t.path)).toContain(join(oc, 'AGENTS.md'));
  });

  it("skills twice: our skills in an agent's own folder that also reads Claude's are removed, Claude's kept", async () => {
    await core.apply();
    mkdirSync(join(copilot, 'skills'), { recursive: true });
    symlinkSync(join(root, 'jlm', 'skills', 'jlm-release'), join(copilot, 'skills', 'jlm-release'));
    mkdirSync(join(copilot, 'skills', 'my-own'));
    expect((await byKey('copilot')).problems.map((p) => p.id)).toContain('skills-twice');
    const after = await core.fixAgent('copilot', 'skills-twice', 'claude-only');
    expect(after.problems.map((p) => p.id)).not.toContain('skills-twice');
    expect(existsSync(join(copilot, 'skills', 'jlm-release'))).toBe(false);
    expect(existsSync(join(copilot, 'skills', 'my-own'))).toBe(true);
    expect(existsSync(join(claude, 'skills', 'jlm-release'))).toBe(true);
  });

  it('preview shows the exact text a target will have', async () => {
    const p = await core.agentPreview('copilot', join(copilot, 'instructions', 'jlm-release.instructions.md'));
    expect(p.before).toBeNull();
    expect(p.after).toContain("applyTo: '**/*.test.ts'");
    await expect(core.agentPreview('copilot', join(root, 'elsewhere.md'))).rejects.toThrow();
  });

  it('an unknown fix is refused', async () => {
    writeFileSync(join(oc, 'AGENTS.md'), 'mine\n');
    await expect(core.fixAgent('opencode', 'opencode-fallback', 'own')).rejects.toThrow();
    await expect(core.fixAgent('copilot', 'skills-twice', 'nope')).rejects.toThrow();
  });
});
