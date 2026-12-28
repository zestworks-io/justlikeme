import { describe, it, expect, beforeEach } from 'vitest';
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { addPlaybook, playbookDefs, playbookIds, updatePlaybook } from '../src/playbooks/registry.js';
import { listCandidates } from '../src/distill/extract.js';
import { suggestPlaybooks, suggestions, MIN_THEME } from '../src/distill/suggest.js';
import { plan } from '../src/apply/apply.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-playbooks-');
const NOW = new Date('2026-11-27T12:00:00Z');
let db: Db;
let store: PlaybookStore;
let core: Core;
let calls: RunRequest[];
let answer: unknown;
let n = 0;

const fake = async (req: RunRequest): Promise<RunResult> => {
  calls.push(req);
  return { ok: true, text: JSON.stringify(answer), usage: {} };
};
const rule = (id: string, domain: string, text: string): Rule => ({ id, domain, type: 'rule', scope: 'global', text, evidenceIds: [], confidence: 0.9, updatedAt: 'x' });
function cand(text: string, domain: string, o: { relatedTo?: string } = {}) {
  const id = `c${++n}`;
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at, related_to) VALUES (?, ?, 'rule', 'global', ?, '["e1","e2"]', 0.5, 'pending', 'x', 'x', ?)`,
  ).run(id, domain, text, o.relatedTo ?? null);
  return id;
}

beforeEach(() => {
  db = openDb(':memory:');
  store = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
  core = new Core({ db, store, config: defaultConfig(), run: fake, clock: () => NOW });
  calls = [];
  answer = { suggestions: [] };
  n = 0;
});

describe('playbook registry', () => {
  it('starts with the built-ins; adds, renames and deletes the user\'s own', () => {
    expect(playbookIds(db)).toContain('design');
    const p = core.addPlaybook({ title: 'Desktop apps', covers: 'packaging and running desktop apps', when: 'building desktop apps' });
    expect(p).toMatchObject({ id: 'desktop-apps', core: false, builtin: false });
    expect(() => core.addPlaybook({ title: 'desktop APPS' })).toThrow(/already/);
    // A name with no Latin letters still gets a usable file name.
    expect(core.addPlaybook({ title: '隐私' }).id).toMatch(/^playbook-[0-9a-f]{6}$/);

    store.upsert(rule('r1', 'desktop-apps', 'Never ask for folder access on every launch'));
    expect(readFileSync(store.file('desktop-apps'), 'utf8')).toContain('# Desktop apps');
    core.updatePlaybook('desktop-apps', { title: 'Mac apps' });
    const md = readFileSync(store.file('desktop-apps'), 'utf8');
    expect(md).toContain('# Mac apps');
    expect(md).toContain('Never ask for folder access');
    expect(readdirSync(store.dir).some((f) => f.includes('.bak-'))).toBe(false);
  });

  it('a built-in can be renamed and set back; all but Work style can be deleted', () => {
    expect(updatePlaybook(db, 'design', { title: 'UX' })).toMatchObject({ title: 'UX', ownTitle: true });
    expect(updatePlaybook(db, 'design', { title: 'Design & UX' })).toMatchObject({ ownTitle: false });
    expect(() => core.deletePlaybook('workstyle')).toThrow(/always kept/);
    expect(core.deletePlaybook('release', 'review')).toEqual({ movedTo: 'review' });
    expect(() => core.deletePlaybook('design', 'design')).toThrow(/another/);
  });

  it('deleting moves its rules and suggestions, keeps the file aside, and the skill goes', async () => {
    store.upsert(rule('d1', 'design', 'Keep sibling screens consistent'));
    const c = cand('Show each status once', 'design');
    await core.deletePlaybook('design', 'review');
    expect(playbookIds(db)).not.toContain('design');
    expect(store.list('review').map((r) => r.id)).toEqual(['d1']);
    expect(listCandidates(db, 'pending').find((x) => x.id === c)?.domain).toBe('review');
    expect(existsSync(store.file('design'))).toBe(false);
    expect(readdirSync(store.dir).some((f) => f.startsWith('design.md.deleted-'))).toBe(true);
    const changes = await plan(store, { minConfidence: 0, writeTrackedFiles: false, projects: [] });
    expect(changes.some((ch) => ch.target.includes('jlm-design'))).toBe(false);
  });

  it('learning files suggestions under the user\'s own playbook, and its skill loads by its "when"', async () => {
    core.addPlaybook({ title: 'Desktop apps', covers: 'packaging and running desktop apps', when: 'building or packaging desktop apps' });
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e1', 'prompt', 'sign the app so folder access sticks', '/p/a', '2026-11-26T00:00:00Z', 'r', 'x')`).run();
    const { extract } = await import('../src/distill/extract.js');
    const { buildExtractionPrompt } = await import('../src/distill/prompt.js');
    const batch = { evidence: [{ id: 'e1', kind: 'prompt' as const, text: 'sign the app so folder access sticks', project: '/p/a', ts: 'x', ref: 'r' }], context: {} };
    expect(buildExtractionPrompt(batch, playbookDefs(db))).toContain('- desktop-apps: packaging and running desktop apps');
    answer = { candidates: [
      { domain: 'desktop-apps', type: 'rule', scope: 'global', text: 'Sign desktop builds so folder access sticks', evidenceIds: ['1'] },
      { domain: 'made-up', type: 'rule', scope: 'global', text: 'Something', evidenceIds: ['1'] },
    ] };
    const r = await extract(db, batch, 'claude', fake);
    expect(r.candidates.map((c) => c.domain)).toEqual(['desktop-apps']);
    expect(r.dropped).toBe(1);

    store.upsert(rule('r1', 'desktop-apps', 'Sign desktop builds so folder access sticks'));
    const changes = await plan(store, { minConfidence: 0, writeTrackedFiles: false, projects: [] });
    const skill = changes.find((ch) => ch.target.endsWith(join('jlm-desktop-apps', 'SKILL.md')));
    expect(skill?.after).toContain('Use when building or packaging desktop apps.');
    expect(skill?.after).toContain('# Desktop apps — how this user works');
  });
});

describe('suggested playbooks', () => {
  const desktop = ['Sign desktop builds', 'Never re-ask for folder access', 'Quit kills the sidecar', 'Restart the app after a rebuild'];

  it('looks only once enough has piled up in the catch-all, and again only when enough is new', async () => {
    for (const t of desktop.slice(0, MIN_THEME - 1)) cand(t, 'workstyle');
    expect(await suggestPlaybooks(db, 'claude', fake)).toEqual({ suggested: 0 });
    expect(calls).toHaveLength(0);
    cand(desktop[3], 'workstyle');
    await suggestPlaybooks(db, 'claude', fake);
    expect(calls).toHaveLength(1);
    await suggestPlaybooks(db, 'claude', fake);
    expect(calls).toHaveLength(1);
  });

  it('rests after answers it cannot read, and looks again once there is something else to look at', async () => {
    for (const t of desktop) cand(t, 'workstyle');
    let asked = 0;
    const junk = async (): Promise<RunResult> => (asked++, { ok: true, text: 'no', usage: {} });
    for (let i = 0; i < 4; i++) await suggestPlaybooks(db, 'claude', junk);
    expect(asked).toBe(2);
    cand('Notarize every build', 'workstyle');
    await suggestPlaybooks(db, 'claude', junk);
    expect(asked).toBe(3);
  });

  it('a suggestion needs enough real items and a new name; accepting moves the rules in', async () => {
    const ids = desktop.map((t) => cand(t, 'workstyle'));
    const member = cand('Sign with the Apple identity', 'workstyle', { relatedTo: ids[0] });
    store.upsert(rule('w1', 'workstyle', 'Kill lingering jlm-core after quitting'));
    answer = {
      suggestions: [
        { title: 'Desktop apps', covers: 'building and running desktop apps', when: 'building or packaging desktop apps', items: ['i1', 'i2', 'i3', 'i4', 'i5', 'i99'] },
        { title: 'Work style', covers: 'x', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] },
        { title: 'Tiny', covers: 'x', when: 'y', items: ['i1', 'i2'] },
      ],
    };
    expect(await suggestPlaybooks(db, 'claude', fake, { rules: store.list() })).toEqual({ suggested: 1 });
    const [s] = core.playbookSuggestions();
    expect(s.title).toBe('Desktop apps');
    expect(s.items.map((i) => i.text)).toEqual([...desktop, 'Kill lingering jlm-core after quitting']);

    const { playbook } = core.decidePlaybookSuggestion(s.id, { kind: 'accept', title: 'Mac apps' });
    expect(playbook).toMatchObject({ id: 'mac-apps', title: 'Mac apps', when: 'building or packaging desktop apps' });
    const pending = listCandidates(db, 'pending');
    expect(pending.filter((c) => c.domain === 'mac-apps').map((c) => c.id).sort()).toEqual([...ids, member].sort());
    expect(store.list('mac-apps').map((r) => r.id)).toEqual(['w1']);
    expect(core.playbookSuggestions()).toEqual([]);
  });

  it('drops a suggestion whose title or description holds a secret', async () => {
    desktop.forEach((t) => cand(t, 'workstyle'));
    answer = { suggestions: [{ title: 'Desktop apps', covers: 'ask ops@example.com first', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] }] };
    expect(await suggestPlaybooks(db, 'claude', fake)).toEqual({ suggested: 0 });
  });

  it('a turned-down suggestion is never offered again', async () => {
    desktop.forEach((t) => cand(t, 'workstyle'));
    answer = { suggestions: [{ title: 'Desktop apps', covers: 'x', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] }] };
    await suggestPlaybooks(db, 'claude', fake);
    core.decidePlaybookSuggestion(core.playbookSuggestions()[0].id, { kind: 'reject' });
    ['A', 'B', 'C'].forEach((t) => cand(`Desktop habit ${t}`, 'workstyle'));
    await suggestPlaybooks(db, 'claude', fake);
    expect(calls[1].prompt).toContain('already turned these down');
    expect(calls[1].prompt).toContain('Desktop apps');
    expect(suggestions(db).filter((s) => s.status === 'pending')).toEqual([]);
  });

  it('a big playbook is looked at for a theme to split out', async () => {
    for (let i = 0; i < 20; i++) cand(`Design habit number ${i}`, 'design');
    await suggestPlaybooks(db, 'claude', fake);
    expect(calls).toHaveLength(1);
    expect(calls[0].prompt).toContain('[design] Design habit number 0');
  });

  it('the first look reads every rule and may suggest up to six; later looks only the catch-all and big playbooks', async () => {
    cand('Keep docs short', 'design');
    cand('Sign desktop builds', 'review');
    cand('Never re-ask for folder access', 'design');
    cand('Quit kills the sidecar', 'release');
    answer = { suggestions: Array.from({ length: 8 }, (_, k) => ({ title: `Theme ${k}`, covers: 'x', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] })) };
    expect(await suggestPlaybooks(db, 'claude', fake)).toEqual({ suggested: 6 });
    expect(calls[0].prompt).toContain('At most 6.');
    expect(calls[0].prompt).toContain('[design] Keep docs short');
    ['A', 'B', 'C'].forEach((t) => cand(`Docs habit ${t}`, 'design'));
    expect(await suggestPlaybooks(db, 'claude', fake)).toEqual({ suggested: 0 });
    expect(calls).toHaveLength(1);
  });

  it('the starting list counts what each playbook holds and which projects point to it', () => {
    cand('Sign desktop builds', 'workstyle');
    store.upsert(rule('d1', 'design', 'Keep sibling screens consistent'));
    const s = core.startingPlaybooks();
    const by = new Map(s.playbooks.map((p) => [p.id, p]));
    expect(by.get('design')).toMatchObject({ count: 1, core: false, projects: 0 });
    expect(by.get('workstyle')).toMatchObject({ count: 1, core: true, projects: null });
    expect(by.get('voice')).toMatchObject({ count: 0, core: false, projects: null });
    expect(s.playbooks.map((p) => p.id)).toEqual(['design', 'ai', 'testing-mobile', 'testing-web', 'testing-backend', 'voice', 'release', 'review', 'workstyle']);
    expect(s.suggestions).toEqual([]);
    expect(s.chosen).toBe(false);
    core.markPlaybooksChosen();
    expect(core.startingPlaybooks().chosen).toBe(true);
  });

  it('a user playbook appears in the Inbox list once accepted, and in status', async () => {
    addPlaybook(db, { title: 'Desktop apps' });
    const st = await core.status();
    expect(st.playbooks.find((p) => p.id === 'desktop-apps')).toEqual({ id: 'desktop-apps', title: 'Desktop apps', ownTitle: true });
  });
});

describe('playbook edge cases', () => {
  it('a deleted playbook\'s id is never reused', () => {
    core.addPlaybook({ title: 'Desktop apps' });
    store.upsert(rule('r1', 'desktop-apps', 'Sign desktop builds'));
    core.deletePlaybook('desktop-apps', 'review');
    expect(store.list('review').map((r) => r.id)).toEqual(['r1']);
    expect(core.addPlaybook({ title: 'Desktop apps' }).id).toBe('desktop-apps-2');
    expect(store.list('desktop-apps-2')).toEqual([]);
  });

  it('deleting keeps the notes in the set-aside file and moves every rule in one pass', () => {
    store.upsert(rule('d1', 'design', 'Keep sibling screens consistent'));
    store.upsert(rule('d2', 'design', 'Same font sizes across screens'));
    const f = store.file('design');
    writeFileSync(f, readFileSync(f, 'utf8').replace('## Rules', 'My own design notes\n\n## Rules'));
    core.deletePlaybook('design');
    expect(store.list('workstyle').map((r) => r.id).sort()).toEqual(['d1', 'd2']);
    const aside = readdirSync(store.dir).find((x) => x.startsWith('design.md.deleted-'))!;
    expect(readFileSync(join(store.dir, aside), 'utf8')).toContain('My own design notes');
    expect(readFileSync(store.file('workstyle'), 'utf8')).not.toContain('My own design notes');
  });

  it('accepting a suggestion moves a rule accepted from one of its candidates since', async () => {
    const ids = ['Sign desktop builds', 'Never re-ask for folder access', 'Quit kills the sidecar', 'Restart after a rebuild'].map((t) => cand(t, 'workstyle'));
    answer = { suggestions: [{ title: 'Desktop apps', covers: 'x', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] }] };
    await suggestPlaybooks(db, 'claude', fake);
    core.review(ids[0], { kind: 'accept' });
    const [s] = core.playbookSuggestions();
    expect(s.items).toHaveLength(4);
    core.decidePlaybookSuggestion(s.id, { kind: 'accept' });
    expect(store.list('desktop-apps').map((r) => r.id)).toEqual([ids[0]]);
    expect(store.list('workstyle')).toEqual([]);
  });

  it('a suggestion decided while the next look is running stays decided', async () => {
    ['Sign desktop builds', 'Never re-ask for folder access', 'Quit kills the sidecar', 'Restart after a rebuild'].forEach((t) => cand(t, 'workstyle'));
    answer = { suggestions: [{ title: 'Desktop apps', covers: 'x', when: 'y', items: ['i1', 'i2', 'i3', 'i4'] }] };
    await suggestPlaybooks(db, 'claude', fake);
    const first = core.playbookSuggestions()[0].id;
    ['A', 'B', 'C'].forEach((t) => cand(`Desktop habit ${t}`, 'workstyle'));
    const slow = async (req: RunRequest): Promise<RunResult> => {
      core.decidePlaybookSuggestion(first, { kind: 'reject' }); // the user answers while the model is thinking
      return fake(req);
    };
    await suggestPlaybooks(db, 'claude', slow);
    expect(suggestions(db).find((s) => s.id === first)?.status).toBe('rejected');
    // And the model suggesting the turned-down name again is ignored.
    expect(suggestions(db).filter((s) => s.status === 'pending')).toEqual([]);
  });

  it('a suggestion filed under a playbook deleted since becomes a rule in the catch-all', () => {
    core.addPlaybook({ title: 'Desktop apps' });
    const c = cand('Sign desktop builds', 'desktop-apps');
    // As if learning wrote it after the delete.
    core.deletePlaybook('desktop-apps');
    db.prepare('UPDATE candidates SET domain = ? WHERE id = ?').run('desktop-apps', c);
    expect(core.review(c, { kind: 'accept' })?.domain).toBe('workstyle');
    expect(store.list('workstyle').map((r) => r.id)).toEqual([c]);
  });

  it('a playbook deleted while learning runs takes no new suggestions', async () => {
    core.addPlaybook({ title: 'Desktop apps' });
    const { extract } = await import('../src/distill/extract.js');
    db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e1', 'prompt', 'sign the app', '/p/a', '2026-11-26T00:00:00Z', 'r', 'x')`).run();
    const batch = { evidence: [{ id: 'e1', kind: 'prompt' as const, text: 'sign the app', project: '/p/a', ts: 'x', ref: 'r' }], context: {} };
    answer = { candidates: [{ domain: 'desktop-apps', type: 'rule', scope: 'global', text: 'Sign desktop builds', evidenceIds: ['1'] }] };
    const r = await extract(db, batch, 'claude', async (req) => (core.deletePlaybook('desktop-apps'), fake(req)));
    expect(r.candidates).toEqual([]);
    expect(r.dropped).toBe(1);
  });

  it('renaming a hand-written file without frontmatter keeps its rules and does not repeat its heading', () => {
    writeFileSync(store.file('design'), '# Design & UX\n\nWhat I keep in mind.\n\n## Rules\n\n- Keep the README short\n');
    store.syncFromDisk();
    core.updatePlaybook('design', { title: 'Documentation' });
    const md = readFileSync(store.file('design'), 'utf8');
    expect(md).toContain('# Documentation');
    expect(md).not.toMatch(/^# Design & UX$/m);
    expect(md).toContain('What I keep in mind.');
    expect(md).toContain('Keep the README short');
  });
});
