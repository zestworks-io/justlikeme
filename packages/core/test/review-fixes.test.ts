import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, forAgents, plan } from '../src/apply/apply.js';
import { targetsFor } from '../src/agents/problems.js';
import { parsePlaybook } from '../src/playbooks/format.js';
import { globMatcher } from '../src/glob.js';
import { projectRelative } from '../src/sources/edits.js';
import { backfillEditedFiles } from '../src/backfill.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import type { Rule, Source } from '../src/types.js';
import { GIT_SUITE } from './helpers/timeouts.js';

const saved = { ...process.env };
let root: string;
let claude: string;
let project: string;
let store: PlaybookStore;
const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });
const opts = { minConfidence: 0.5, writeTrackedFiles: false };

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-fix-')));
  claude = join(root, 'claude');
  project = join(root, 'proj');
  mkdirSync(claude);
  mkdirSync(project);
  execFileSync('git', ['init', '-q'], { cwd: project });
  Object.assign(process.env, {
    JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: claude, COPILOT_HOME: join(root, 'copilot'), XDG_CONFIG_HOME: join(root, 'xdg'), XDG_DATA_HOME: join(root, 'data'),
    CODEX_HOME: join(root, 'no-codex'), GEMINI_CLI_HOME: join(root, 'no-gemini'), HOME: join(root, 'home'),
  });
  store = new PlaybookStore(openDb(':memory:'), join(root, 'jlm', 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise'));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(root, { recursive: true, force: true });
});

describe('review fixes: which agent a file belongs to', GIT_SUITE, () => {
  it("Copilot's and Cursor's project path files are theirs, not Claude Code's", async () => {
    mkdirSync(join(root, 'copilot'));
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    store.upsert(r('p1', 'Use the design tokens', { scope: `project:${project}`, paths: ['packages/ui/**'] }));
    const changes = await plan(store, opts);
    const copilotFile = join(project, '.github', 'instructions', 'jlm-release.instructions.md');
    const cursorFile = join(project, '.cursor', 'rules', 'justlikeme-release.mdc');
    expect(forAgents(changes, ['copilot']).map((c) => c.target)).toContain(copilotFile);
    expect(forAgents(changes, ['cursor']).map((c) => c.target)).toContain(cursorFile);
    expect(forAgents(changes, ['claude']).map((c) => c.target)).not.toContain(copilotFile);
    expect(targetsFor('copilot', changes).map((t) => t.path)).toContain(copilotFile);
    expect(targetsFor('claude', changes).map((t) => t.path)).not.toContain(cursorFile);
  });

  it("Claude Code's rules folder is not shown for Cursor, which does not read it", async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    const changes = await plan(store, { ...opts, agents: { cursor: false } });
    expect(changes.some((c) => c.target.startsWith(join(claude, 'rules')))).toBe(true);
    expect(targetsFor('cursor', changes).some((t) => t.path.startsWith(join(claude, 'rules')))).toBe(false);
  });
});

describe('review fixes: OpenCode left on CLAUDE.md', GIT_SUITE, () => {
  beforeEach(() => mkdirSync(join(root, 'xdg', 'opencode'), { recursive: true }));

  it("its page and its own apply include Claude Code's CLAUDE.md, which it reads", async () => {
    const changes = await plan(store, opts);
    expect(targetsFor('opencode', changes, {}).find((t) => t.path === join(claude, 'CLAUDE.md'))).toMatchObject({ via: 'claude' });
    expect(forAgents(changes, ['opencode'], {}).map((c) => c.target)).toContain(join(claude, 'CLAUDE.md'));
    // With its own file, CLAUDE.md is not its.
    expect(forAgents(changes, ['opencode'], { opencodeFallback: 'own' }).map((c) => c.target)).not.toContain(join(claude, 'CLAUDE.md'));
  });

  it('with Claude Code off, path rules go under a heading in CLAUDE.md (which it reads), not into rules files nobody reads', async () => {
    store.upsert(r('t1', 'Tests use the fake clock', { paths: ['**/*.test.ts'] }));
    applyChanges(await plan(store, { ...opts, agents: { claude: false } }));
    expect(existsSync(join(claude, 'rules', 'jlm-release.md'))).toBe(false);
    expect(readFileSync(join(claude, 'CLAUDE.md'), 'utf8')).toContain('When working on `**/*.test.ts`:');
  });

  it('an empty AGENTS.md the user made is theirs: never deleted', async () => {
    writeFileSync(join(root, 'xdg', 'opencode', 'AGENTS.md'), '');
    applyChanges(await plan(store, opts));
    applyChanges(await plan(store, opts));
    expect(existsSync(join(root, 'xdg', 'opencode', 'AGENTS.md'))).toBe(true);
    expect(readFileSync(join(root, 'xdg', 'opencode', 'AGENTS.md'), 'utf8')).toContain('Release notes are concise');
  });

  it('the agents API says which agents keep Claude Code files written, and how OpenCode is set', async () => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const db = openDb(':memory:');
    const core = new Core({ db, store: new PlaybookStore(db, join(root, 'jlm', 'playbooks')), config: defaultConfig(), run: async () => ({ ok: true, text: '{}', usage: {} }) });
    core.putConfig({ agents: { claude: { rules: false } } });
    const agents = await core.agents();
    expect(agents.find((a) => a.key === 'claude')!.keptBy).toEqual(['Cursor', 'OpenCode']);
    expect(agents.find((a) => a.key === 'opencode')!.opencodeMode).toBe('keep');
  });
});

describe('review fixes: robustness', () => {
  it('a hand-edited pattern with a space keeps the scope and reads as no limit', () => {
    const [a] = parsePlaybook('## Rules\n\n- Keep it <!-- jlm:r1 scope=has:ios paths=src/** foo -->\n').rules;
    expect(a).toMatchObject({ id: 'r1', scope: 'has:ios', text: 'Keep it' });
    expect(a.paths).toBeUndefined();
    const [b] = parsePlaybook('## Rules\n\n- Keep it <!-- jlm:r2 scope=project:/a/My App paths=Sources/a b -->\n').rules;
    expect(b).toMatchObject({ scope: 'project:/a/My App' });
    const [c] = parsePlaybook('## Rules\n\n- Keep it <!-- jlm:r3 scope=project:/a/My App paths=src/** -->\n').rules;
    expect(c).toMatchObject({ scope: 'project:/a/My App', paths: ['src/**'] });
  });

  it('a broken pattern never throws: it matches nothing', () => {
    expect(globMatcher('src/{a')('src/{a')).toBe(false);
    expect(globMatcher('src/[z-a].ts')('src/b.ts')).toBe(false);
  });

  it('relative paths that climb out of the project are dropped', () => {
    expect(projectRelative('a/../../x', '/p')).toBeUndefined();
    expect(projectRelative('a/../b.ts', '/p')).toBe('b.ts');
  });

  it('backfill leaves prompts for later when their agent is not read now or the file cannot be read', async () => {
    const db = openDb(':memory:');
    const file = join(root, 'f.jsonl');
    writeFileSync(file, '{}\n');
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES ('s1', 'codex', ?, '/p', 'a', 'a')").run(file);
    db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES ('e1', 'prompt', 'q', '/p', 't', 'r', 's1', 'x')").run();
    await backfillEditedFiles(db, []);
    expect((db.prepare("SELECT files FROM evidence WHERE id = 'e1'").get() as { files: string | null }).files).toBeNull();
    const flaky: Source = { agent: 'codex', home: () => '/x', sessionsDir: '', files: async () => [], parse: async () => { throw new Error('busy'); } };
    await backfillEditedFiles(db, [flaky]);
    expect((db.prepare("SELECT files FROM evidence WHERE id = 'e1'").get() as { files: string | null }).files).toBeNull();
    // Gone for good: marked, so it is not looked at again.
    rmSync(file);
    await backfillEditedFiles(db, [flaky]);
    expect((db.prepare("SELECT files FROM evidence WHERE id = 'e1'").get() as { files: string | null }).files).toBe('[]');
  });
});
