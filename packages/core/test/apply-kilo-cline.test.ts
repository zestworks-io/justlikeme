import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { agentOf, applyChanges, plan, undo } from '../src/apply/apply.js';
import type { Rule } from '../src/types.js';

const saved = { ...process.env };
const r = (id: string, text: string): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x' });
let tmp: string;
let claude: string;
let kilo: string;
let cline: string;
let store: PlaybookStore;
beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'jlm-kc-'));
  claude = join(tmp, 'claude');
  kilo = join(tmp, 'xdg', 'kilo');
  cline = join(tmp, 'home', '.cline');
  mkdirSync(claude);
  Object.assign(process.env, {
    CLAUDE_CONFIG_DIR: claude, XDG_CONFIG_HOME: join(tmp, 'xdg'), XDG_DATA_HOME: join(tmp, 'data'), CODEX_HOME: join(tmp, 'no-codex'),
    JLM_HOME: join(tmp, 'jlm'), GEMINI_CLI_HOME: join(tmp, 'g'), HOME: join(tmp, 'home'), COPILOT_HOME: join(tmp, 'no-copilot'),
  });
  delete process.env.KILO_CONFIG_DIR;
  delete process.env.CLINE_DIR;
  store = new PlaybookStore(openDb(':memory:'), join(tmp, 'jlm', 'playbooks'));
  store.upsert(r('g1', 'Release notes are concise'));
});
afterEach(() => {
  process.env = { ...saved };
  rmSync(tmp, { recursive: true, force: true });
});
const opts = { minConfidence: 0.5, writeTrackedFiles: false };

describe('apply for Kilo Code', () => {
  beforeEach(() => mkdirSync(kilo, { recursive: true }));

  it("without an AGENTS.md of its own it reads CLAUDE.md: that block stays written for it, and nothing else is made", async () => {
    // Even when OpenCode is set to get its own file: that choice is OpenCode's.
    applyChanges(await plan(store, { ...opts, agents: { claude: false }, opencodeFallback: 'own' }));
    expect(readFileSync(join(claude, 'CLAUDE.md'), 'utf8')).toContain('Release notes are concise');
    expect(existsSync(join(kilo, 'AGENTS.md'))).toBe(false);
  });

  it('an AGENTS.md of its own gets our block, beside what the user wrote', async () => {
    writeFileSync(join(kilo, 'AGENTS.md'), 'my kilo notes\n');
    applyChanges(await plan(store, { ...opts, agents: { claude: false } }));
    const a = readFileSync(join(kilo, 'AGENTS.md'), 'utf8');
    expect(a.startsWith('my kilo notes\n')).toBe(true);
    expect(a).toContain('Release notes are concise');
    expect(existsSync(join(claude, 'CLAUDE.md'))).toBe(false);
  });
});

describe('apply for Cline', () => {
  beforeEach(() => mkdirSync(cline, { recursive: true }));

  it('writes a file of its own in ~/.cline/rules, which is its, and undo removes it', async () => {
    const changes = await plan(store, { ...opts, agents: { claude: false } });
    const target = join(cline, 'rules', 'justlikeme.md');
    expect(changes.find((c) => c.target === target)?.agent).toBe('cline');
    expect(agentOf(target)).toBe('cline');
    const { applyId } = applyChanges(changes);
    expect(readFileSync(target, 'utf8')).toContain('Release notes are concise');
    undo(applyId);
    expect(existsSync(target)).toBe(false);
  });

  it('nothing is written for it when its folder is missing', async () => {
    rmSync(cline, { recursive: true });
    const changes = await plan(store, { ...opts, agents: { claude: false } });
    expect(changes.some((c) => c.target.startsWith(cline))).toBe(false);
  });
});
