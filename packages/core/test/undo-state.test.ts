import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { applyChanges, listApplies, managedTargets, plan, replacements, undo } from '../src/apply/apply.js';
import type { Rule } from '../src/types.js';

const saved = { ...process.env };
let root: string;
let store: PlaybookStore;
const rule = (id: string, text: string, o: Partial<Rule> = {}): Rule => ({ id, domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.8, updatedAt: 'x', ...o });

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

describe('undo when something is in the way of one file', () => {
  const opts = (...projects: string[]) => ({ minConfidence: 0.5, writeTrackedFiles: false, projects });
  /** A project with a rule of its own and a path-limited one; Cursor is installed, so all kinds of project files are written. */
  const project = (name: string) => {
    mkdirSync(join(root, 'home', '.cursor'), { recursive: true });
    const p = join(root, name);
    mkdirSync(p);
    store.upsert(rule(`${name}-1`, `Rule of ${name}`, { scope: `project:${p}` }));
    store.upsert(rule(`${name}-2`, `Paths of ${name}`, { scope: `project:${p}`, paths: ['src/**'] }));
    return p;
  };
  const claude = () => join(root, 'claude', 'CLAUDE.md');
  const noModes = process.platform === 'win32' || process.getuid?.() === 0;

  it('a project deleted since is done with: not made again, and the rest goes back', async () => {
    const a = project('a');
    const b = project('b');
    applyChanges(await plan(store, opts(a, b)));
    const was = readFileSync(claude(), 'utf8');
    store.upsert(rule('r1', 'Reworded'));
    for (const n of ['a', 'b']) for (const i of [1, 2]) store.upsert(rule(`${n}-${i}`, `New ${n}${i}`, { scope: `project:${join(root, n)}`, ...(i === 2 ? { paths: ['src/**'] } : {}) }));
    const { applyId, failed } = applyChanges(await plan(store, opts(a, b)));
    expect(failed).toEqual([]);
    rmSync(b, { recursive: true });
    expect(undo(applyId)).toEqual({ skipped: [] });
    expect(readFileSync(claude(), 'utf8')).toBe(was);
    expect(readFileSync(join(a, 'CLAUDE.local.md'), 'utf8')).toContain('Rule of a');
    expect(existsSync(b)).toBe(false);
    expect(listApplies()[0].undoneAt).toBeDefined();
  });

  it('a file the user deleted since stays deleted', async () => {
    const a = project('a');
    writeFileSync(claude(), '# Mine\n');
    const { applyId } = applyChanges(await plan(store, opts(a)));
    const files = [claude(), join(a, 'CLAUDE.local.md'), join(a, '.cursor', 'rules', 'justlikeme.mdc'), join(a, '.claude', 'rules', 'jlm-release.md')];
    for (const f of files) rmSync(f);
    expect(undo(applyId)).toEqual({ skipped: [] });
    expect(files.filter((f) => existsSync(f))).toEqual([]);
  });

  it.skipIf(noModes)('one that cannot be written is reported, the others go back, and trying again finishes', async () => {
    const a = project('a');
    writeFileSync(claude(), '# Mine\n');
    const { applyId } = applyChanges(await plan(store, opts(a)));
    chmodSync(a, 0o500);
    expect(undo(applyId).skipped).toEqual([join(a, 'CLAUDE.local.md')]);
    chmodSync(a, 0o700);
    expect(readFileSync(claude(), 'utf8')).toBe('# Mine\n');
    expect(listApplies()[0].undoneAt).toBeUndefined();
    expect(undo(applyId)).toEqual({ skipped: [] });
    expect(existsSync(join(a, 'CLAUDE.local.md'))).toBe(false);
    expect(readFileSync(claude(), 'utf8')).toBe('# Mine\n');
  });

  it('trying again leaves a skill that is back already, and does not count it as skipped', async () => {
    const dest = join(root, 'claude', 'skills', 'jlm-release');
    mkdirSync(dest, { recursive: true });
    writeFileSync(join(dest, 'SKILL.md'), 'mine');
    const { applyId } = applyChanges(replacements(await plan(store, opts()), [dest]));
    const src = join(root, 'jlm', 'skills', 'jlm-release', 'SKILL.md');
    const ours = readFileSync(src);
    writeFileSync(src, Buffer.from([0xff, 0xfe]));
    expect(undo(applyId).skipped).toEqual([src]);
    expect(readFileSync(join(dest, 'SKILL.md'), 'utf8')).toBe('mine');
    writeFileSync(src, ours);
    expect(undo(applyId)).toEqual({ skipped: [] });
    expect(readFileSync(join(dest, 'SKILL.md'), 'utf8')).toBe('mine');
  });

  it("keeps the blank lines the user's file starts with when they edited it since", async () => {
    writeFileSync(claude(), '\n\n# Mine\n');
    const { applyId } = applyChanges(await plan(store, opts()));
    writeFileSync(claude(), `${readFileSync(claude(), 'utf8')}more\n`);
    expect(undo(applyId)).toEqual({ skipped: [] });
    expect(readFileSync(claude(), 'utf8')).toBe('\n\n# Mine\nmore\n');
  });
});
