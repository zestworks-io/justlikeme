import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig, type Config } from '../src/config.js';
import { listApplies } from '../src/apply/apply.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-auto-apply-');
let db: Db;
let core: Core;
const rule: Rule = { id: 'r1', domain: 'workstyle', type: 'rule', scope: 'global', text: 'Run the tests first', evidenceIds: [], confidence: 0.9, updatedAt: 'x' };
const file = () => join(home.root(), 'claude', 'CLAUDE.md');
const written = () => (existsSync(file()) ? readFileSync(file(), 'utf8') : '');
const applies = () => listApplies().length;

/** A service that has started ticking, with one accepted rule waiting. */
async function serve(over: Partial<Config> = {}) {
  const store = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
  store.upsert(rule);
  core = new Core({ db, store, config: { ...defaultConfig(), learn: false, github: { enabled: false, limit: 0 }, autoApply: true, ...over } });
  core.setSetting('onboarded', '1');
}
/** Lets the wait pass, and whatever it started end. */
const wait = async (ms: number) => {
  await vi.advanceTimersByTimeAsync(ms);
  await core.settled(5000);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  db = openDb(':memory:');
  mkdirSync(join(home.root(), 'claude'), { recursive: true });
});
afterEach(() => {
  core.shutdown();
  vi.useRealTimers();
});

describe('applying accepted rules by itself', () => {
  it('is off by default: nothing is written', async () => {
    expect(defaultConfig().autoApply).toBe(false);
    await serve({ autoApply: false });
    await core.tick();
    expect((await core.status()).applySoon).toBe(false);
    await wait(120_000);
    expect(applies()).toBe(0);
  });

  it('writes what waits 30 seconds after the last change, in one apply, and then stops', async () => {
    await serve();
    await core.tick();
    expect((await core.status()).applySoon).toBe(true);
    await wait(20_000);
    core.editRule('r1', { text: 'Run every test first' });
    await wait(20_000);
    expect(applies()).toBe(0);
    await wait(10_000);
    expect(written()).toContain('Run every test first');
    await wait(300_000);
    expect(applies()).toBe(1);
    expect((await core.status()).applySoon).toBe(false);
  });

  it('what the user undoes stays undone', async () => {
    await serve();
    await core.tick();
    await wait(30_000);
    await core.undoApply(listApplies()[0]!.applyId);
    await wait(120_000);
    expect(written()).not.toContain('Run the tests first');
    expect(applies()).toBe(1);
  });

  it('only the running service does it, and turning it on or off counts at once', async () => {
    await serve({ autoApply: false });
    core.putConfig({ autoApply: true }); // a command of the CLI: it ends, and applies nothing
    await wait(60_000);
    expect(applies()).toBe(0);
    await core.tick();
    core.putConfig({ autoApply: false });
    await wait(60_000);
    expect(applies()).toBe(0);
    core.putConfig({ autoApply: true });
    await wait(30_000);
    expect(applies()).toBe(1);
  });
});
