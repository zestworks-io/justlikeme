import { beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defaultConfig, loadConfig, mergeConfig } from '../src/config.js';
import { Core } from '../src/core.js';
import { getSetting, setSetting } from '../src/db.js';
import { defaultSay, MAX_SECTION_CHARS, sayWith } from '../src/distill/prompts.js';
import { listCandidates } from '../src/distill/extract.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { listRuns } from '../src/runs.js';
import { redact } from '../src/redact.js';
import { openDb, type Db } from '../src/db.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { dedupe } from '../src/distill/dedupe.js';
import { suggestPlaybooks } from '../src/distill/suggest.js';
import { suggestStronger } from '../src/health.js';
import type { Runner } from '../src/runner/ask.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-prompts-');
let db: Db;
let sent: string[];
const answer = (text: string): Runner => async (req) => (sent.push(req.prompt), { ok: true, text, usage: {} });
const rule = (id: string, text: string, domain = 'workstyle'): Rule => ({ id, domain, type: 'rule', scope: 'global', text, evidenceIds: ['e1'], confidence: 0.9, updatedAt: '2026-12-01' });
const pending = (id: string, text: string, domain = 'workstyle') =>
  db.prepare(`INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, 'rule', 'global', ?, '["e1"]', 0.9, 'pending', 'x', 'x')`).run(id, domain, text);

beforeEach(() => {
  db = openDb(':memory:');
  sent = [];
});

const reading = () =>
  buildExtractionPrompt(
    { evidence: [{ id: 'm1', kind: 'prompt', text: 'Keep release notes short', project: '/w/shop', ts: '2026-12-01', ref: 'x' }], context: { m1: 'Here are the notes.' } },
    [{ id: 'release', title: 'Release', covers: 'versions and notes' }],
    [{ id: 'r1', text: 'Plan first', kind: 'rule' }],
    ['Use tabs'],
  );

describe('the prompts sent when nothing was edited', () => {
  it('reading history', async () => {
    await expect(reading()).toMatchFileSnapshot('fixtures/prompts/reading.txt');
  });

  it('combining rules, in an area and across areas', async () => {
    pending('a', 'Keep commits small');
    pending('b', 'Small commits only');
    pending('c', 'Release notes are concise', 'release');
    await dedupe(db, 'claude', answer('{"clusters":[],"related":[],"conflicts":[],"product":[]}'));
    expect(sent).toHaveLength(2);
    await expect(sent.join('\n=====\n')).toMatchFileSnapshot('fixtures/prompts/combining.txt');
  });

  it('suggesting playbooks, first look and later ones', async () => {
    const rules = [1, 2, 3, 4].map((n) => rule(`r${n}`, `Desktop rule ${n}`));
    await suggestPlaybooks(db, 'claude', answer('{"suggestions":[]}'), { rules });
    const more = [...rules, ...[5, 6, 7].map((n) => rule(`r${n}`, `Desktop rule ${n}`))];
    await suggestPlaybooks(db, 'claude', answer('{"suggestions":[]}'), { rules: more });
    expect(sent).toHaveLength(2);
    await expect(sent.join('\n=====\n')).toMatchFileSnapshot('fixtures/prompts/playbooks.txt');
  });

  it('firmer wording', async () => {
    await suggestStronger(db, 'claude', answer('{"rules":[]}'), [rule('r1', 'Run the tests')], [{ ruleId: 'r1', evidenceIds: ['e1'] } as never], () => ['run the tests first!']);
    await expect(sent[0]).toMatchFileSnapshot('fixtures/prompts/wording.txt');
  });
});

const edit = (prompts: Record<string, unknown>) => sayWith(mergeConfig(defaultConfig(), { prompts }).prompts);

describe('edited sections', () => {
  it('replace the default in the prompt, redacted; an emptied one leaves no line', () => {
    const b = { evidence: [], context: {} };
    const p = buildExtractionPrompt(b, [], [], [], edit({ 'reading.learn': '- Only testing habits.\r\n- key sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789', 'reading.skip': '  ' }));
    expect(p).toContain('Instructions:\n- Only testing habits.\n- key ');
    expect(p).not.toContain('sk-ant-api03');
    expect(p).not.toContain('Skip product decisions');
    expect(p).toContain('Only a "never / don\'t / 不要" about that kind of irreversible harm is redline');
  });

  it('the defaults pass through redaction unchanged', () => {
    for (const p of new Core({ db, store: new PlaybookStore(db, join(home.root(), 'pb')), config: defaultConfig(), run: answer('{}') }).prompts())
      for (const s of p.sections) expect(redact(s.default).text).toBe(s.default);
  });

  it('extra instructions are added to each prompt, before its answer format, and can be cleared again', async () => {
    const own = { 'reading.extra': 'EXTRA one', 'combining.extra': 'EXTRA one', 'playbooks.extra': 'EXTRA one', 'wording.extra': 'EXTRA one' };
    const saved = mergeConfig(defaultConfig(), { prompts: own });
    const say = sayWith(saved.prompts);
    sent.push(buildExtractionPrompt({ evidence: [], context: {} }, [], [], [], say));
    pending('a', 'Keep commits small');
    pending('b', 'Small commits only');
    await dedupe(db, 'claude', answer('{"clusters":[]}'), { say });
    await suggestPlaybooks(db, 'claude', answer('{"suggestions":[]}'), { rules: [1, 2, 3, 4].map((n) => rule(`r${n}`, `Rule ${n}`)), say });
    await suggestStronger(db, 'claude', answer('{"rules":[]}'), [rule('r1', 'Run the tests')], [{ ruleId: 'r1', evidenceIds: [] } as never], () => [], undefined, say);
    expect(sent).toHaveLength(4);
    for (const p of sent) {
      expect(p).toContain('stay as described: EXTRA one\n');
      expect(p.indexOf('EXTRA one')).toBeLessThan(p.indexOf('Return only JSON'));
    }
    expect(mergeConfig(saved, { prompts: Object.fromEntries(Object.keys(own).map((k) => [k, ''])) }).prompts).toEqual({});
  });

  it('a check turned off finds nothing, whatever the model answers', async () => {
    pending('a', 'Offer a free trial');
    pending('b', 'Keep commits small');
    pending('c', 'Commit in small steps');
    const all = answer('{"clusters":[],"related":[{"ids":["p2","p3"],"text":"Commit small","type":"rule"}],"conflicts":[{"ids":["p1","p2"]}],"product":["p1"]}');
    const say = edit({ 'combining.related': '', 'combining.conflicts': '', 'combining.product': '' });
    expect(await dedupe(db, 'claude', all, { say })).toMatchObject({ combined: 0, related: 0, conflicts: 0, products: 0, errors: [] });
    expect(sent[0]).not.toContain('- "related": ');
    expect(sent[0]).not.toContain('- "product": ');
    expect(listCandidates(db, 'pending')).toHaveLength(3);
  });

  it('reach the playbook and firmer-wording prompts', async () => {
    const say = edit({ 'playbooks.worth': '- only for mobile work.', 'wording.how': 'Make each rude.' });
    await suggestPlaybooks(db, 'claude', answer('{"suggestions":[]}'), { rules: [1, 2, 3, 4].map((n) => rule(`r${n}`, `Rule ${n}`)), say });
    await suggestStronger(db, 'claude', answer('{"rules":[]}'), [rule('r1', 'Run the tests')], [{ ruleId: 'r1', evidenceIds: [] } as never], () => [], undefined, say);
    expect(sent[0]).toContain('- only for mobile work.\nAt most');
    expect(sent[1]).toContain('did not follow it.\nMake each rude.\n\nReturn only JSON');
  });
});

describe('saving edits', () => {
  it('keeps the default an edit started from; the default text or null removes it', () => {
    const a = mergeConfig(defaultConfig(), { prompts: { 'reading.learn': '- Mine' } });
    expect(a.prompts).toEqual({ 'reading.learn': { text: '- Mine', base: defaultSay('reading.learn') } });
    const b = mergeConfig(a, { prompts: { 'reading.skip': '' } });
    expect(Object.keys(b.prompts)).toEqual(['reading.learn', 'reading.skip']);
    expect(mergeConfig(b, { prompts: { 'reading.learn': null, 'reading.skip': `${defaultSay('reading.skip')}\n` } }).prompts).toEqual({});
    expect(mergeConfig(a, { minQuotes: 2 }).prompts).toEqual(a.prompts);
  });

  it('refuses unknown sections, text too long, and emptying a part that needs text', () => {
    for (const prompts of [{ 'reading.format': 'x' }, { toString: 'x' }, { 'reading.learn': ' ' }, { 'wording.how': '' }, { 'reading.learn': 'x'.repeat(MAX_SECTION_CHARS + 1) }, { 'reading.learn': 3 }, []])
      expect(() => mergeConfig(defaultConfig(), { prompts })).toThrow();
  });

  it('a config from another version or edited by hand keeps its other settings', () => {
    const dir = process.env.JLM_HOME!;
    mkdirSync(dir, { recursive: true });
    const write = (prompts: unknown) => writeFileSync(join(dir, 'config.json'), JSON.stringify({ ...defaultConfig(), minQuotes: 7, prompts }));
    write({ 'future.section': { text: 'x', base: 'y' }, 'reading.learn': { text: '', base: 'y' } });
    expect(loadConfig().minQuotes).toBe(7);
    expect(sayWith(loadConfig().prompts)('reading.learn')).toBe(defaultSay('reading.learn'));
    write('nonsense');
    expect(loadConfig()).toMatchObject({ minQuotes: 7, prompts: {} });
  });
});

describe('Settings: the prompts', () => {
  let core: Core;
  let run: Runner;
  const message = (id: string, text: string, done = false) =>
    db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, created_at, distilled_at) VALUES (?, 'prompt', ?, '/w/shop', ?, 'x', 'x', ?)").run(id, text, `2026-11-${id.slice(1).padStart(2, '0')}T00:00:00Z`, done ? 'x' : null);
  beforeEach(() => {
    run = answer('{"candidates":[]}');
    core = new Core({ db, store: new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks')), config: { ...defaultConfig(), scan: { since: '2026-01-01' } }, run: (r) => run(r), clock: () => new Date('2026-12-01T12:00:00Z') });
    setSetting(db, 'onboarded', '1');
  });

  it('are listed whole: fixed text with each section in its place', () => {
    const ps = core.prompts();
    expect(ps.map((p) => [p.id, p.sections.length])).toEqual([['reading', 4], ['combining', 5], ['comparing', 3], ['playbooks', 2], ['wording', 2]]);
    for (const p of ps) expect(p.parts.filter((x) => 'section' in x).map((x) => (x as { section: string }).section)).toEqual(p.sections.map((s) => s.id));
    expect(JSON.stringify(ps[0].parts)).toContain('[your messages]');
  });

  it('say when a default changed since the edit; keeping the edit settles it', () => {
    core.config.prompts = { 'reading.learn': { text: '- Mine', base: '- An older default' } };
    const learn = () => core.prompts()[0].sections[0];
    expect(learn()).toMatchObject({ text: '- Mine', edited: true, changedFrom: '- An older default' });
    core.putConfig({ prompts: { 'reading.learn': { keep: true } } });
    expect(learn()).toMatchObject({ text: '- Mine', edited: true });
    expect(learn().changedFrom).toBeUndefined();
  });

  it('look again clears only its own marks and calls no model', () => {
    setSetting(db, 'dedupe:v4:all', '["a"]');
    setSetting(db, 'playbook-suggest:seen', '["a"]');
    setSetting(db, 'rules:stronger:v2', '{"r1":{"forText":"a","text":"b"}}');
    expect(core.lookAgain('combining')).toEqual({ ok: true });
    expect([getSetting(db, 'dedupe:v4:all'), getSetting(db, 'playbook-suggest:seen')]).toEqual([undefined, '["a"]']);
    core.lookAgain('playbooks');
    expect(getSetting(db, 'playbook-suggest:seen')).toBe('[]'); // still a later look, not the first
    core.lookAgain('wording');
    expect(JSON.parse(getSetting(db, 'rules:stronger:v2')!)).toEqual({ r1: { forText: 'a', text: 'b', again: true } });
    expect(() => core.lookAgain('reading')).toThrow('unknown prompt');
    expect(() => core.lookAgain('constructor')).toThrow('unknown prompt');
    expect(sent).toEqual([]);
  });

  it('firmer wording asked for again: the old offer stands until a better one comes', async () => {
    const r = rule('r1', 'Run the tests');
    const ask = (text: string) => suggestStronger(db, 'claude', answer(text), [r], [{ ruleId: 'r1', evidenceIds: [] } as never], () => []);
    await ask('{"rules":[{"id":"r1","text":"Run every test first"}]}');
    expect(await ask('{"rules":[]}')).toEqual({ suggested: 0 });
    expect(sent).toHaveLength(1);
    core.lookAgain('wording');
    await ask('{"rules":[]}');
    expect(sent).toHaveLength(2);
    expect(JSON.parse(getSetting(db, 'rules:stronger:v2')!)).toEqual({ r1: { forText: 'Run the tests', text: 'Run every test first' } });
  });

  it('Try reads the newest messages once, with the unsaved text, and saves no suggestion', async () => {
    for (let i = 1; i <= 25; i++) message(`m${i}`, `Please keep the release notes short, number ${i}`, i % 2 === 0);
    run = async (req) => (sent.push(req.prompt), { ok: true, text: '{"candidates":[{"domain":"release","type":"rule","scope":"global","text":"Keep release notes short","evidenceIds":["25"]}]}', usage: { costUsd: 0.02 } });
    const r = await core.tryReading({ 'reading.learn': '- Draft text' });
    expect(r).toMatchObject({ ok: true, messages: 25, rules: [{ text: 'Keep release notes short', domain: 'release', quoteCount: 1, quotes: ['Please keep the release notes short, number 25'] }], usage: { calls: 1, costUsd: 0.02 } });
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('- Draft text');
    expect(core.config.prompts).toEqual({});
    expect(listCandidates(db, 'pending')).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE distilled_at IS NULL').get()).toEqual({ n: 13 });
    expect(listRuns(db)[0]).toMatchObject({ task: 'try-prompt', status: 'done', manual: true });
    expect(core.spending().usd).toBeCloseTo(0.02);
  });

  it('Try keeps to 40 messages and 15,000 characters, the newest', async () => {
    for (let i = 1; i <= 30; i++) message(`m${i}`, `${i} `.padEnd(3000, 'word '));
    expect(await core.tryReading({})).toMatchObject({ ok: true, messages: 5 });
    expect(sent[0]).toContain('"said":"30 word');
    expect(sent[0]).not.toContain('"said":"25 word');
  });

  it('Try refuses over budget, with nothing to read, a bad draft, or while something runs; a bad answer is recorded', async () => {
    expect(await core.tryReading({})).toEqual({ ok: false, reason: 'empty' });
    message('m1', 'Please keep the release notes short');
    await expect(core.tryReading({ 'combining.same': 'x' })).rejects.toThrow('not a section');
    await expect(core.tryReading({ 'reading.learn': '' })).rejects.toThrow('needs text');
    run = async () => ({ ok: true, text: 'sorry', usage: { costUsd: 0.5 } });
    expect(await core.tryReading({})).toMatchObject({ ok: false, reason: 'failed' });
    expect(listRuns(db)[0]).toMatchObject({ status: 'failed', modelUsage: { costUsd: 0.5 } });
    core.putConfig({ monthlyBudgetUsd: 0.4 });
    expect(await core.tryReading({})).toEqual({ ok: false, reason: 'budget' });
    core.putConfig({ monthlyBudgetUsd: null });
    run = (req) => new Promise((done) => req.signal!.addEventListener('abort', () => done({ ok: false, error: 'cancelled', message: 'Cancelled' })));
    const going = core.tryReading({});
    expect(await core.tryReading({})).toEqual({ ok: false, reason: 'running' });
    await new Promise((r) => setTimeout(r, 20));
    core.cancelTry();
    expect(await going).toEqual({ ok: false, reason: 'cancelled' });
    expect(listRuns(db)[0]).toMatchObject({ task: 'try-prompt', status: 'done', output: 'cancelled\n' });
    expect(listRuns(db)[0].error).toBeUndefined();
  });
});
