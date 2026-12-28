import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ZodError } from 'zod';
import { defaultConfig, loadConfig, mergeConfig, readConfig, resolveSince, saveConfig } from '../src/config.js';

describe('config', () => {
  it('I10: rejects a since value that is not "<n>d" or a date', () => {
    expect(() => mergeConfig(defaultConfig(), { scan: { since: 'last month' } })).toThrow();
    expect(mergeConfig(defaultConfig(), { scan: { since: '30d' } }).scan.since).toBe('30d');
    // An emptied model is sent as null and goes back to the agent's default.
    const withModel = mergeConfig(defaultConfig(), { model: 'sonnet' });
    expect(withModel.model).toBe('sonnet');
    expect(mergeConfig(withModel, { model: null }).model).toBeUndefined();
    expect(mergeConfig(withModel, {}).model).toBe('sonnet');
    // Each agent is learned from and given rules by default; turning one switch keeps the other.
    expect(defaultConfig().agents.gemini).toEqual({ learn: true, rules: true });
    const off = mergeConfig(defaultConfig(), { agents: { gemini: { rules: false } } });
    expect(off.agents.gemini).toEqual({ learn: true, rules: false });
    expect(off.agents.claude).toEqual({ learn: true, rules: true });
    // Settings it does not know are dropped.
    expect(mergeConfig(defaultConfig(), { nope: { enabled: true } })).not.toHaveProperty('nope');
    expect(mergeConfig(defaultConfig(), { scan: { since: '2026-01-01' } }).scan.since).toBe('2026-01-01');
  });
});


describe('review fixes: config is never silently lost, since is bounded', () => {
  let home: string;
  const saved = { ...process.env };
  beforeEach(() => {
    home = mkdtempSync(join(tmpdir(), 'jlm-cfg-'));
    process.env.JLM_HOME = home;
  });
  afterEach(() => {
    process.env = { ...saved };
    vi.restoreAllMocks();
  });

  it('a config that is not JSON is kept as config.json.bad-<ts> before falling back to defaults', () => {
    const bad = '{ "agent": "claude", ';
    writeFileSync(join(home, 'config.json'), bad);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(readConfig()).toEqual({ config: defaultConfig(), problem: ['config.json'] });
    const copies = readdirSync(home).filter((f) => f.startsWith('config.json.bad-'));
    expect(copies).toHaveLength(1);
    expect(readFileSync(join(home, copies[0]), 'utf8')).toBe(bad);
    expect(warn).toHaveBeenCalled();
  });

  it('one invalid setting goes back to its default alone, is named, and the file is kept', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const file = { agent: 'codex', inboxExpiryDays: 9999, monthlyBudgetUsd: 5, agents: { codex: { learn: 'no', rules: false }, gemini: 3 }, agentWritten: { skip: false, markers: ['ok', 7] } };
    writeFileSync(join(home, 'config.json'), JSON.stringify(file));
    const { config, problem } = readConfig();
    expect(problem.sort()).toEqual(['agentWritten.markers', 'agents.codex.learn', 'agents.gemini', 'inboxExpiryDays']);
    expect(config).toMatchObject({ agent: 'codex', inboxExpiryDays: 30, monthlyBudgetUsd: 5 });
    // Codex still gets no rules: only what could not be read is a default.
    expect(config.agents.codex).toEqual({ learn: true, rules: false });
    expect(config.agents.gemini).toEqual({ learn: true, rules: true });
    expect(config.agentWritten).toEqual({ ...defaultConfig().agentWritten, skip: false });
    expect(readdirSync(home).filter((f) => f.startsWith('config.json.bad-'))).toHaveLength(1);
    expect(warn).toHaveBeenCalledOnce();
    writeFileSync(join(home, 'config.json'), '[]');
    expect(readConfig()).toEqual({ config: defaultConfig(), problem: ['config.json'] });
  });

  it('an old daily limit of learning runs becomes the most frequent schedule within it, and is dropped', () => {
    const load = (cfg: object) => (writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: 'claude', ...cfg })), loadConfig());
    expect(load({ dailyRunCap: 20 }).learnEveryHours).toBe(2);
    expect(load({ dailyRunCap: 6 }).learnEveryHours).toBe(4);
    expect(load({ dailyRunCap: 30 }).learnEveryHours).toBe(1);
    expect(load({ dailyRunCap: 1 }).learnEveryHours).toBe(24);
    // A schedule already chosen wins; no old limit is the default.
    expect(load({ dailyRunCap: 20, learnEveryHours: 12 }).learnEveryHours).toBe(12);
    expect(load({}).learnEveryHours).toBe(4);
    expect('dailyRunCap' in load({ dailyRunCap: 20 })).toBe(false);
  });

  it('a theme or language from a newer version reads as system, keeping every other setting', () => {
    writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: 'claude', minConfidence: 0.7, ui: { theme: 'neon', language: 'fr' } }));
    const c = loadConfig();
    expect(c.ui).toEqual({ theme: 'system', language: 'system' });
    expect(c.minConfidence).toBe(0.7);
  });

  it('a prompt edit that cannot be read is dropped alone: the other edits are kept', () => {
    const mine = { text: '- Mine', base: '- Default' };
    writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: 'claude', prompts: { 'reading.learn': mine, 'reading.skip': { text: 3 }, 'later.part': mine } }));
    expect(loadConfig().prompts).toEqual({ 'reading.learn': mine, 'later.part': mine });
    writeFileSync(join(home, 'config.json'), JSON.stringify({ agent: 'claude', prompts: 'nonsense' }));
    expect(loadConfig().prompts).toEqual({});
  });

  it('saveConfig replaces the file atomically (temp file + rename) and round-trips', () => {
    const c = mergeConfig(defaultConfig(), { minConfidence: 0.7 });
    saveConfig(c);
    expect(loadConfig()).toEqual(c);
    expect(readdirSync(home).filter((f) => f !== '.justlikeme')).toEqual(['config.json']); // .justlikeme: the folder's marker
  });

  it('rejects an absurd day count and resolveSince never throws', () => {
    expect(() => mergeConfig(defaultConfig(), { scan: { since: '999999999d' } })).toThrow(ZodError);
    expect(mergeConfig(defaultConfig(), { scan: { since: '3650d' } }).scan.since).toBe('3650d');
    const now = new Date('2026-11-24T00:00:00Z');
    expect(() => resolveSince('999999999d', now)).not.toThrow();
    expect(() => resolveSince('not a date', now)).not.toThrow();
    expect(resolveSince('90d', now)).toBe('2026-08-26T00:00:00.000Z');
  });
});

describe('ui.theme', () => {
  it('defaults to system, saves on its own without touching other settings, and refuses unknown themes', () => {
    const cur = { ...defaultConfig(), learnEveryHours: 12 };
    expect(cur.ui.theme).toBe('system');
    const next = mergeConfig(cur, { ui: { theme: 'dark' } });
    expect(next.ui.theme).toBe('dark');
    expect(next.learnEveryHours).toBe(12);
    expect(() => mergeConfig(cur, { ui: { theme: 'neon' } })).toThrow();
    // Theme and language save separately; one never resets the other.
    const both = mergeConfig(next, { ui: { language: 'zh' } });
    expect(both.ui).toEqual({ theme: 'dark', language: 'zh' });
    expect(defaultConfig().ui.language).toBe('system');
  });
});
