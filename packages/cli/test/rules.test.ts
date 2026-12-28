import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, mkdtempSync, mkdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { openDb, PlaybookStore, type Rule } from '@justlikeme/core';
import { addRule, browseRules } from '../src/rules.js';
import type { Config, HeldRule, Service } from '../src/service.js';
import { editSettings, parseValue, SETTINGS } from '../src/settings.js';
import { script } from './script.js';

const rule = (id: string, o: Partial<HeldRule> = {}): HeldRule => ({ id, domain: 'workstyle', type: 'rule', scope: 'global', text: `text ${id}`, evidenceIds: [], confidence: 1, updatedAt: 'x', ...o });

/** A service in memory that records every change. */
/** A repo's folder, written as this platform writes it (repoAt compares folders by its separator). */
const SHOP = join(sep, 'code', 'shop');

function memoryService(rules: HeldRule[], repos = [{ root: SHOP, name: 'shop' }]) {
  const calls: unknown[][] = [];
  let config = { minQuotes: 4, review: 'manual', model: 'opus', agents: { claude: { learn: true, rules: true } } } as unknown as Config;
  const svc: Partial<Service> = {
    playbooks: async () => [{ id: 'workstyle', title: 'Work style', rules }],
    status: async () => ({ playbooks: [{ id: 'workstyle', title: 'Work style' }, { id: 'release', title: 'Release' }], onboarded: true, counts: { rules: 0, pending: 0, evidence: 0 } }),
    repos: async () => repos,
    editRule: async (id, patch) => void calls.push(['edit', id, patch]),
    holdRule: async (id, held) => void calls.push(['hold', id, held]),
    deleteRule: async (id) => void calls.push(['delete', id]),
    addRule: async (r) => (calls.push(['add', r]), { ...rule('new'), ...r } as Rule),
    config: async () => config,
    putConfig: async (patch) => {
      calls.push(['config', patch]);
      const p = patch as Record<string, unknown>;
      config = { ...config, ...p } as Config;
      if ('model' in p && p.model === null) delete (config as Record<string, unknown>).model;
      return config;
    },
  };
  return { svc: svc as Service, calls };
}

describe('jlm rules, in a terminal', () => {
  it('opens a rule and edits, holds, rescopes and deletes it; Back and q change nothing', async () => {
    const { svc, calls } = memoryService([rule('a'), rule('b', { held: true })]);
    const io = script(['y'], ['new words'], ['a', 'edit', 'b', 'send', 'a', 'scope', `project:${SHOP}`, 'a', 'back', 'a', 'delete', null]);
    await browseRules(svc, io);
    expect(calls).toEqual([
      ['edit', 'a', { text: 'new words' }],
      ['hold', 'b', false],
      ['edit', 'a', { scope: `project:${SHOP}` }],
      ['delete', 'a'],
    ]);
    expect(io.menus[0]).toBe('Your rules (2)');
  });

  it('--here lists only the rules that reach this folder', async () => {
    const { svc } = memoryService([rule('a'), rule('b', { scope: 'project:/elsewhere/app' })]);
    const io = script([], [], [null]);
    await browseRules(svc, io, '/tmp');
    expect(io.menus).toEqual(['Rules for this folder (1)']);
  });
});

describe('jlm add', () => {
  it('asks for what is missing: the words, the playbook, the type, and where it applies inside a known project', async () => {
    const { svc, calls } = memoryService([]);
    const io = script([], ['Keep pull requests small'], ['release', 'redline', `project:${SHOP}`]);
    const r = await addRule(svc, io, { here: false, cwd: join(SHOP, 'src') });
    expect(io.menus).toEqual(['Playbook', 'Type', 'Applies to']);
    expect(calls).toEqual([['add', { domain: 'release', type: 'redline', text: 'Keep pull requests small', scope: `project:${SHOP}` }]]);
    expect(r?.playbook).toBe('Release');
  });

  it('given up in a menu or with no words, adds nothing and is no mistake', async () => {
    const { svc, calls } = memoryService([]);
    expect(await addRule(svc, script([], ['']), { here: false, cwd: '/' })).toBeNull();
    expect(await addRule(svc, script([], ['Ship it'], [null]), { here: false, cwd: '/' })).toBeNull();
    expect(await addRule(svc, script([], ['Ship it'], ['release', 'rule', null]), { here: false, cwd: SHOP })).toBeNull();
    expect(calls).toEqual([]);
  });

  it('asks nothing given everything; from a script the playbook is needed, and the rest defaults', async () => {
    const { svc, calls } = memoryService([]);
    const io = script([], [], []);
    await addRule(svc, io, { text: 'Ship it', playbook: 'Work', type: 'setup', here: true, cwd: SHOP });
    expect(calls.at(-1)).toEqual(['add', { domain: 'workstyle', type: 'environment', text: 'Ship it', scope: `project:${SHOP}` }]);
    await addRule(svc, null, { text: 'Ship it', playbook: 'release', here: false, cwd: SHOP });
    expect(calls.at(-1)).toEqual(['add', { domain: 'release', type: 'rule', text: 'Ship it', scope: 'global' }]);
    await expect(addRule(svc, null, { text: 'Ship it', here: false, cwd: '/' })).rejects.toThrow('add needs --playbook: workstyle (Work style), release (Release)');
    await expect(addRule(svc, null, { text: 'Ship it', playbook: 'release', type: 'law', here: false, cwd: '/' })).rejects.toThrow('use rule, procedure, setup or redline');
    await expect(addRule(svc, null, { text: 'Ship it', playbook: 'release', here: true, cwd: '/tmp' })).rejects.toThrow('--here: JustLikeMe has seen no session');
  });
});

describe('jlm config', () => {
  it('reads what is typed as the setting needs it, and says what is allowed otherwise', () => {
    const s = (k: string) => SETTINGS.find((x) => x.key === k)!;
    expect(parseValue(s('catchUp'), 'off')).toBe(false);
    expect(parseValue(s('learnEveryHours'), '6')).toBe(6);
    expect(parseValue(s('monthlyBudgetUsd'), 'none')).toBe(null);
    expect(parseValue(s('agentWritten.markers'), '🤖, Generated with')).toEqual(['🤖', 'Generated with']);
    expect(() => parseValue(s('minQuotes'), '2.5')).toThrow('minQuotes: a whole number from 1 to 20');
    expect(() => parseValue(s('learnEveryHours'), '5')).toThrow('one of 1, 2, 4, 6, 12, 24');
    expect(parseValue(s('scan.since'), '30d')).toBe('30d');
    expect(() => parseValue(s('scan.since'), 'last week')).toThrow('a number of days up to 3650');
  });

  it('in a terminal: choices from a menu, numbers typed, an emptied optional one back to its default; a wrong value is said and nothing changes', async () => {
    const { svc, calls } = memoryService([]);
    const io = script([], ['3', '', '99'], ['review', 'auto', 'minQuotes', 'model', 'minQuotes', null]);
    await editSettings(svc, io);
    expect(calls).toEqual([['config', { review: 'auto' }], ['config', { minQuotes: 3 }], ['config', { model: null }]]);
    expect(io.text()).toContain('jlm: minQuotes: a whole number from 1 to 20');
    expect(io.text()).toContain('Decide for me is on: what waits in your Inbox is decided and applied now');
  });
});

describe('jlm rules, add and config from a script', { timeout: 30_000 }, () => {
  const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
  let env: Record<string, string>;
  let root: string;
  const jlm = (...args: string[]) => {
    const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8', cwd: root });
    return { code: r.status, out: r.stdout, err: r.stderr };
  };
  const ID = '10000000-0000-4000-8000-000000000000';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'jlm-rules-'));
    env = { PATH: '', HOME: root, JLM_HOME: join(root, 'jlm'), CLAUDE_CONFIG_DIR: join(root, 'claude'), CODEX_HOME: join(root, 'codex') };
    mkdirSync(env.JLM_HOME);
    const prev = process.env.JLM_HOME;
    process.env.JLM_HOME = env.JLM_HOME;
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')).upsert({ id: ID, domain: 'release', type: 'redline', scope: 'global', text: 'Never bump the version yourself', evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
    db.close();
    process.env.JLM_HOME = prev;
  });

  it('lists rules, holds one back, sends it again, and deletes it only with --yes', () => {
    expect(jlm('rules').out).toMatch(/Release\n {2}10000000 {2}Red line · All projects\n {2}Never bump the version yourself\n\n1 rule/);
    expect(jlm('rules', 'hold', '1000').out).toContain('Held back');
    expect(jlm('rules', 'list').out).toContain('Red line · All projects · held back');
    expect(JSON.parse(jlm('rules', '--json').out).playbooks[0].rules[0]).toMatchObject({ id: ID, held: true });
    expect(jlm('rules', 'send', ID).out).toContain('Sent');
    const refused = jlm('rules', 'delete', ID);
    expect(refused.code).toBe(2);
    expect(refused.err).toContain('add --yes');
    expect(jlm('rules', 'delete', ID, '--yes').out).toContain('Deleted');
    expect(jlm('rules').out).toContain('No rules yet');
  });

  it('adds a rule, unquoted words and all, and refuses the same one twice', () => {
    const r = jlm('add', 'Thank', 'users', 'in', 'release', 'notes', '--playbook', 'release');
    expect(r.out).toContain('Added to Release: Thank users in release notes (Rule, all projects)');
    expect(readFileSync(join(env.JLM_HOME, 'playbooks', 'release.md'), 'utf8')).toContain('Thank users in release notes');
    const again = jlm('add', 'thank users in release notes', '--playbook=release', '--json');
    expect(again.code).toBe(1);
    expect(JSON.parse(again.out).error).toBe('already a rule: Thank users in release notes');
    expect(jlm('add', 'x', '--playbook').err).toContain('--playbook needs a value');
  });

  it('a mistyped action is refused before any data is opened: no data folder is made', () => {
    env.JLM_HOME = join(root, 'never-made');
    for (const args of [['rules', 'frob', ID], ['review', 'approve', ID], ['config', 'put', 'x'], ['config', 'set', 'minQuotes'], ['rules', 'delete', ID]]) expect(jlm(...args).code, args.join(' ')).toBe(2);
    expect(existsSync(env.JLM_HOME)).toBe(false);
  });

  it('config lists, gets and sets, and saves where the app reads it', () => {
    expect(jlm('config').out).toMatch(/^minQuotes +4 +Suggest a rule after/m);
    expect(jlm('config', 'set', 'minQuotes', '3').out).toBe('minQuotes = 3\n');
    expect(jlm('config', 'get', 'minQuotes').out).toBe('3\n');
    expect(JSON.parse(readFileSync(join(env.JLM_HOME, 'config.json'), 'utf8')).minQuotes).toBe(3);
    expect(jlm('config', 'set', 'model', 'claude-sonnet-5-5').out).toBe('model = claude-sonnet-5-5\n');
    expect(jlm('config', 'set', 'model', 'none').out).toBe("model = none (the agent's default)\n");
    const bad = jlm('config', 'set', 'minQuotes', '30');
    expect([bad.code, bad.err]).toEqual([1, 'jlm: minQuotes: a whole number from 1 to 20\n']);
    expect(jlm('config', 'get', 'minquote').err).toContain('no setting minquote');
  });
});
