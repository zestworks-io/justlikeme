import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, listApplies, managedTargets, plan, undo } from '../src/apply/apply.js';
import type { Rule } from '../src/types.js';

const saved = { ...process.env };
let root: string;
let store: PlaybookStore;
const rule = (id: string, text: string): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x' });

beforeEach(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-undo-')));
  Object.assign(process.env, { JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex'), GEMINI_CLI_HOME: join(root, 'gemini'), HOME: join(root, 'home') });
  mkdirSync(join(root, 'claude'));
  store = new PlaybookStore(openDb(':memory:'), join(root, 'jlm', 'playbooks'));
  store.upsert(rule('r1', 'Release notes are concise'));
});
afterEach(() => {
  process.env = { ...saved };
});

describe('an undone apply', () => {
  it('is listed as undone, no longer counts as written, and cannot be undone twice', async () => {
    const { applyId } = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false }));
    const file = join(root, 'claude', 'CLAUDE.md');
    expect(readFileSync(file, 'utf8')).toContain('Release notes are concise');
    expect(managedTargets().map((m) => m.target)).toContain(file);
    expect(undo(applyId).skipped).toEqual([]);
    expect(listApplies()[0]).toMatchObject({ applyId, undoneAt: expect.any(String) });
    expect(managedTargets().map((m) => m.target)).not.toContain(file);
    expect(() => undo(applyId)).toThrow(expect.objectContaining({ status: 409, message: expect.stringMatching(/already undone/) }));
    expect(() => undo('nope')).toThrow(expect.objectContaining({ status: 404 }));
    // Applying again writes the rules afresh, as for a first apply.
    expect((await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).some((c) => c.target === file)).toBe(true);
  });

  it('a file a later apply wrote again is left, reported, and the apply stays undoable once the later one is undone', async () => {
    const first = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).applyId;
    store.upsert(rule('r2', 'Tag every release'));
    const second = applyChanges(await plan(store, { minConfidence: 0.5, writeTrackedFiles: false })).applyId;
    const file = join(root, 'claude', 'CLAUDE.md');
    expect(undo(first).skipped).toContain(file);
    expect(listApplies().find((a) => a.applyId === first)?.undoneAt).toBeUndefined();
    expect(undo(second).skipped).toEqual([]);
    expect(undo(first).skipped).toEqual([]);
    // The first apply created the file: undoing both takes it away.
    expect(existsSync(file)).toBe(false);
  });
});
