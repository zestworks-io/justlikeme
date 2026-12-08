import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { opencodeSource } from '../src/sources/opencode.js';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, plan, undo } from '../src/apply/apply.js';
import { START } from '../src/apply/blocks.js';
import { mergeConfig, defaultConfig } from '../src/config.js';
import type { Rule } from '../src/types.js';

const FIX = join(__dirname, 'fixtures', 'opencode');
const saved = { ...process.env };
let tmp: string;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jlm-opencode-'));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(tmp, { recursive: true, force: true });
});

describe('OpenCode sessions', () => {
  const expectFixtureSession = (s: Awaited<ReturnType<typeof opencodeSource.parse>>) => {
    expect(s).toMatchObject({ id: 'ses_7f3a1b2c4ffeQm8Xk2Lp9Rt4Vw', agent: 'opencode', project: '/tmp/jlm-fixture-proj' });
    const users = s.messages.filter((m) => m.isOriginal);
    expect(users.map((u) => u.text)).toEqual(['Add a greet(name) function to src/app.ts and export it', 'Now explain what greet returns']);
    expect(users[0].files).toEqual(['src/app.ts']);
    expect(s.messages.filter((m) => m.role === 'assistant').map((m) => m.text)[0]).toBe('Added greet and exported it.');
  };

  it('reads sessions from opencode.db, one address per session', async () => {
    const files = await opencodeSource.files(FIX);
    expect(files).toEqual([`${join(FIX, 'opencode.db')}#ses_7f3a1b2c4ffeQm8Xk2Lp9Rt4Vw`]);
    expectFixtureSession(await opencodeSource.parse(files[0]));
    // A session's stamp changes when it does, so the indexer re-reads only changed sessions.
    expect(await opencodeSource.stat!(files[0])).toEqual({ mtimeMs: 1795863660000, size: 7 });
  });

  it('reads the older storage/ JSON files only when there is no database', async () => {
    const data = join(tmp, 'data');
    cpSync(join(FIX, 'storage'), join(data, 'storage'), { recursive: true });
    const files = await opencodeSource.files(data);
    expect(files).toHaveLength(1);
    expect(files[0]).toMatch(/storage[\\/]session[\\/].+ses_7f3a1b2c4ffeQm8Xk2Lp9Rt4Vw\.json$/);
    expectFixtureSession(await opencodeSource.parse(files[0]));
  });
});

describe('apply for OpenCode', () => {
  const r = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });
  let claude: string;
  let oc: string;
  let store: PlaybookStore;
  beforeEach(() => {
    claude = join(tmp, 'claude');
    oc = join(tmp, 'xdg', 'opencode');
    mkdirSync(claude);
    mkdirSync(oc, { recursive: true });
    Object.assign(process.env, { CLAUDE_CONFIG_DIR: claude, XDG_CONFIG_HOME: join(tmp, 'xdg'), CODEX_HOME: join(tmp, 'no-codex'), JLM_HOME: join(tmp, 'jlm'), GEMINI_CLI_HOME: join(tmp, 'g'), HOME: join(tmp, 'home'), COPILOT_HOME: join(tmp, 'no-copilot') });
    store = new PlaybookStore(openDb(':memory:'), join(tmp, 'jlm', 'playbooks'));
    store.upsert(r('g1', 'Release notes are concise'));
  });

  it("with no AGENTS.md of its own, nothing is written for OpenCode by default and Claude Code's block stays (OpenCode reads it)", async () => {
    const changes = await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, agents: { claude: false } });
    expect(changes.some((c) => c.target.startsWith(oc))).toBe(false);
    applyChanges(changes);
    expect(readFileSync(join(claude, 'CLAUDE.md'), 'utf8')).toContain('Release notes are concise');
    expect(existsSync(join(oc, 'AGENTS.md'))).toBe(false);
  });

  it('"own": its own file carries a copy of what the user wrote in CLAUDE.md, refreshed each apply, and undo removes it', async () => {
    writeFileSync(join(claude, 'CLAUDE.md'), '# Mine\n\nAlways answer briefly.\n');
    const own = { minConfidence: 0.5, writeTrackedFiles: false, opencodeFallback: 'own' as const };
    const { applyId } = applyChanges(await plan(store, own));
    let a = readFileSync(join(oc, 'AGENTS.md'), 'utf8');
    expect(a).toContain('Always answer briefly.');
    expect(a).toContain('Release notes are concise');
    // Our own block in CLAUDE.md is not copied in twice.
    expect(a.split(START)).toHaveLength(2);
    expect(a.split('Release notes are concise')).toHaveLength(2);
    writeFileSync(join(claude, 'CLAUDE.md'), readFileSync(join(claude, 'CLAUDE.md'), 'utf8').replace('Always answer briefly.', 'Always answer in one line.'));
    const second = applyChanges(await plan(store, own)).applyId;
    a = readFileSync(join(oc, 'AGENTS.md'), 'utf8');
    expect(a).toContain('Always answer in one line.');
    expect(a).not.toContain('Always answer briefly.');
    // Undo puts back what was there before: the latest apply restores the first copy; the first apply's file is new.
    undo(second);
    expect(readFileSync(join(oc, 'AGENTS.md'), 'utf8')).toContain('Always answer briefly.');
    expect(applyId).toBeTruthy();
    // The user's CLAUDE.md is theirs throughout.
    expect(readFileSync(join(claude, 'CLAUDE.md'), 'utf8')).toContain('Always answer in one line.');
  });

  it('undoing the apply that created its own file removes it', async () => {
    const { applyId } = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, opencodeFallback: 'own' }));
    expect(existsSync(join(oc, 'AGENTS.md'))).toBe(true);
    undo(applyId);
    expect(existsSync(join(oc, 'AGENTS.md'))).toBe(false);
  });

  it('back to "keep": an AGENTS.md holding only our block is taken away', async () => {
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, opencodeFallback: 'own' }));
    expect(existsSync(join(oc, 'AGENTS.md'))).toBe(true);
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false, opencodeFallback: 'keep' }));
    expect(existsSync(join(oc, 'AGENTS.md'))).toBe(false);
  });

  it('an AGENTS.md that already exists is written like any agent file: our block only', async () => {
    writeFileSync(join(oc, 'AGENTS.md'), 'my opencode notes\n');
    writeFileSync(join(claude, 'CLAUDE.md'), 'Always answer briefly.\n');
    applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const a = readFileSync(join(oc, 'AGENTS.md'), 'utf8');
    expect(a.startsWith('my opencode notes\n')).toBe(true);
    expect(a).toContain('Release notes are concise');
    expect(a).not.toContain('Always answer briefly.');
  });

  it('the choice is a setting on the OpenCode agent', () => {
    expect(defaultConfig().agents.opencode).toMatchObject({ learn: true, rules: true });
    expect(mergeConfig(defaultConfig(), { agents: { opencode: { claudeFallback: 'own' } } }).agents.opencode).toMatchObject({ rules: true, claudeFallback: 'own' });
    expect(() => mergeConfig(defaultConfig(), { agents: { opencode: { claudeFallback: 'nope' } } })).toThrow();
  });
});
