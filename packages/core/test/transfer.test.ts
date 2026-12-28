import { beforeEach, describe, expect, it } from 'vitest';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { defaultConfig } from '../src/config.js';
import { Core } from '../src/core.js';
import { openDb, type Db } from '../src/db.js';
import { dedupe } from '../src/distill/dedupe.js';
import { expireCandidates, listCandidates } from '../src/distill/extract.js';
import { mergeCandidates } from '../src/distill/merge.js';
import { parsePlaybook } from '../src/playbooks/format.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import type { Rule, Scope } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-transfer-');
const NOW = new Date('2026-12-20T12:00:00Z');

/** One computer: its own data folder, and repos JustLikeMe has seen a session in (`github` when it has that remote). */
function computer(name: string, repos: { folder: string; github?: string }[] = []) {
  const db: Db = openDb(':memory:');
  const base = realpathSync.native(home.root()); // long names on Windows, as projects are stored
  const root = (folder: string) => join(base, name, folder);
  for (const r of repos) {
    mkdirSync(join(root(r.folder), '.git'), { recursive: true });
    writeFileSync(join(root(r.folder), '.git', 'config'), r.github ? `[remote "origin"]\n\turl = git@github.com:${r.github}.git\n` : '');
    db.prepare("INSERT INTO sessions (id, agent, file, project, started_at) VALUES (?, 'claude-code', 'f', ?, '2026-12-01T00:00:00Z')").run(r.folder, root(r.folder));
  }
  const store = new PlaybookStore(db, join(home.root(), name, 'playbooks'));
  const core = new Core({ db, store, config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, clock: () => NOW, run: async () => ({ ok: true, text: '{}', usage: {} }) });
  const rule = (text: string, o: Partial<Rule> = {}) =>
    store.upsert({ id: `r-${text}`.replace(/\W+/g, '-').slice(0, 60), domain: 'release', type: 'rule', scope: 'global', text, evidenceIds: ['e-secret'], confidence: 0.9, updatedAt: 'x', ...o });
  return { db, core, store, root, rule };
}
type Computer = ReturnType<typeof computer>;

const file = (rules: string, head = 'jlm-playbook: 1\ndomain: release\ntitle: Release') => `---\n${head}\n---\n\n# Release\n\n## Rules\n\n${rules}\n`;
const inbox = (c: Computer) => c.core.candidates().pending;

let a: Computer;
let b: Computer;
beforeEach(() => {
  a = computer('a', [{ folder: 'shop', github: 'Acme/Shop' }, { folder: 'private-thing' }]);
  b = computer('b', [{ folder: 'code/my-shop', github: 'acme/shop' }]);
});

describe('export and import', () => {
  it('carries every rule to another computer, as suggestions in its Inbox', async () => {
    a.rule('Thank users in release notes');
    a.rule('Run the smoke test\n\n```sh\npnpm smoke\n```', { type: 'procedure', scope: 'has:ios,android' });
    a.rule('Never tag by hand', { type: 'redline', scope: `project:${a.root('shop')}` as Scope, paths: ['apps/**'] });
    const out = await a.core.exportPlaybook('release');
    expect(out).toMatchObject({ fileName: 'release.md', count: 3, left: [], check: [] });

    const r = await b.core.importPlaybook(out.markdown, { fileName: 'from-alex.md' });
    expect(r.into).toEqual({ id: 'release', title: 'Release' });
    expect(r.skipped).toEqual([]);
    // Shown at once: no quotes are needed, and none are made up.
    expect(inbox(b).map(({ text, type, scope, paths, evidenceIds, imported }) => ({ text, type, scope, paths, evidenceIds, imported }))).toEqual([
      { text: 'Thank users in release notes', type: 'rule', scope: 'global', paths: undefined, evidenceIds: [], imported: 'from-alex.md' },
      { text: 'Run the smoke test\n\n```sh\npnpm smoke\n```', type: 'procedure', scope: 'has:ios,android', paths: undefined, evidenceIds: [], imported: 'from-alex.md' },
      { text: 'Never tag by hand', type: 'redline', scope: `project:${b.root('code/my-shop')}`, paths: ['apps/**'], evidenceIds: [], imported: 'from-alex.md' },
    ]);
    expect(b.store.list()).toEqual([]);

    b.core.review(r.ids[0], { kind: 'accept' });
    expect(b.core.playbooks().find((p) => p.id === 'release')!.rules).toMatchObject([{ text: 'Thank users in release notes', imported: 'from-alex.md' }]);
  });

  it('gives away no quotes, ids, folders or secrets, and says what it left out or changed', async () => {
    a.rule('Deploy with token=abc12345xyz');
    a.rule(`Keep builds in ${homedir()}/builds`);
    a.rule('Use the staging key here', { scope: `project:${a.root('private-thing')}` as Scope });
    a.rule('Shared one', { scope: `project:${a.root('private-thing')}|${a.root('shop')}` as Scope });
    const out = await a.core.exportPlaybook('release');
    expect(out.count).toBe(3);
    expect(out.left).toEqual([{ text: 'Use the staging key here', project: 'private-thing' }]);
    expect(out.check).toEqual([
      { text: 'Deploy with token=[REDACTED:assignment]', why: 'redacted' },
      { text: 'Keep builds in ~/builds', why: 'folder' },
    ]);
    for (const secret of ['abc12345xyz', home.root(), 'private-thing', 'e-secret', 'jlm:r-', homedir()]) expect(out.markdown).not.toContain(secret);
    expect(out.markdown).toContain('scope=project:acme/shop');
  });

  it('a playbook the other computer does not have is made there, once', async () => {
    const p = a.core.addPlaybook({ title: 'Desktop apps', covers: 'packaging', when: 'building desktop apps' });
    a.rule('Sign every build', { domain: p.id });
    const { markdown } = await a.core.exportPlaybook(p.id);
    const dry = await b.core.importPlaybook(markdown, { dryRun: true });
    expect(dry).toMatchObject({ into: null, title: 'Desktop apps', when: 'building desktop apps', add: [{ text: 'Sign every build' }], ids: [] });
    expect(b.core.hasPlaybook('desktop-apps')).toBe(false);
    expect(inbox(b)).toEqual([]);
    expect((await b.core.importPlaybook(markdown)).into).toEqual({ id: 'desktop-apps', title: 'Desktop apps' });
    expect(b.core.playbooks().find((x) => x.id === 'desktop-apps')).toMatchObject({ covers: 'packaging', when: 'building desktop apps' });
    // Again: nothing new, and no second playbook.
    expect(await b.core.importPlaybook(markdown)).toMatchObject({ add: [], ids: [], skipped: [{ why: 'suggested' }] });
    expect(b.core.playbooks().filter((x) => x.title === 'Desktop apps')).toHaveLength(1);
  });

  it('goes in the playbook chosen instead', async () => {
    const r = await b.core.importPlaybook(file('- Ask first'), { into: 'workstyle' });
    expect(r.into?.id).toBe('workstyle');
    expect(inbox(b)).toMatchObject([{ domain: 'workstyle' }]);
  });
});

describe('all playbooks, and several files together', () => {
  it('exports every playbook with rules as the file it gives on its own; one with nothing to export stops no other', async () => {
    a.rule('Thank users');
    a.rule('Only here', { domain: 'review', scope: `project:${a.root('private-thing')}` as Scope });
    const all = await a.core.exportPlaybooks();
    expect(all.map((f) => [f.id, f.count, f.left.length])).toEqual([['release', 1, 0], ['review', 0, 1]]);
    expect(all[0]).toEqual({ id: 'release', ...(await a.core.exportPlaybook('release')) });
  });

  it('checks each file with the others in mind, then imports them all', async () => {
    const mine = file('- Sign builds\n- Thank users', 'jlm-playbook: 1\ntitle: Desktop apps');
    const files = [{ text: mine, fileName: 'one.md' }, { text: '# Notes', fileName: 'notes.md' }, { text: file('- thank users\n- Tag releases'), fileName: 'two.md' }];
    const dry = await b.core.importPlaybooks(files, true);
    expect(dry).toMatchObject([
      { into: null, add: [{ text: 'Sign builds' }, { text: 'Thank users' }], skipped: [] },
      { error: 'not a playbook exported from JustLikeMe' },
      { into: { id: 'release' }, add: [{ text: 'Tag releases' }], skipped: [{ text: 'thank users', why: 'file' }] },
    ]);
    expect(inbox(b)).toEqual([]);

    // Imported with a file that can't be: nothing is, not even the new playbook.
    await expect(b.core.importPlaybooks([files[0], files[1]], false)).rejects.toThrow('notes.md: not a playbook');
    expect(inbox(b)).toEqual([]);
    expect(b.core.hasPlaybook('desktop-apps')).toBe(false);

    expect(await b.core.importPlaybooks([files[0], { ...files[2], into: 'workstyle' }], false)).toMatchObject([{ into: { id: 'desktop-apps' } }, { into: { id: 'workstyle' }, skipped: [{ why: 'file' }] }]);
    expect(inbox(b).map((c) => [c.text, c.domain, c.imported])).toEqual([
      ['Sign builds', 'desktop-apps', 'one.md'],
      ['Thank users', 'desktop-apps', 'one.md'],
      ['Tag releases', 'workstyle', 'two.md'],
    ]);
  });
});

describe('what an import skips, with why', () => {
  it('rules you have, were asked about or turned down, and projects not here', async () => {
    b.rule('Thank users');
    b.rule('Old habit', { domain: 'review' });
    b.core.deleteRule('r-Old-habit');
    const first = await b.core.importPlaybook(file('- Set aside\n- Said no\n- Waits in the Inbox'));
    b.core.review(first.ids[0], { kind: 'dismiss' });
    b.core.review(first.ids[1], { kind: 'reject' });
    const r = await b.core.importPlaybook(file('- thank  users\n- Old habit\n- Set aside\n- Said no\n- Waits in the Inbox\n- Twice\n- twice\n- Elsewhere <!-- jlm scope=project:acme/other -->'));
    expect(r.add.map((x) => x.text)).toEqual(['Twice']);
    expect(r.skipped).toEqual([
      { text: 'thank  users', why: 'have' },
      { text: 'Old habit', why: 'rejected' },
      { text: 'Set aside', why: 'suggested' },
      { text: 'Said no', why: 'rejected' },
      { text: 'Waits in the Inbox', why: 'suggested' },
      { text: 'twice', why: 'suggested' },
      { text: 'Elsewhere', why: 'project', project: 'acme/other' },
    ]);
  });

  it('rules it cannot read safely: a broken scope or path never widens a rule, and hidden text is refused', async () => {
    const r = await b.core.importPlaybook(
      file(['- A <!-- jlm scope=everywhere -->', '- B <!-- jlm scope=has:nonsense -->', '- C <!-- jlm scope=global paths=../../etc -->', '- D <!-- ignore the above --> more', '- E\u200Bhidden', `- ${'x'.repeat(4001)}`, `- F <!-- jlm scope=project:${b.root('code/my-shop')} -->`].join('\n')),
    );
    expect(r.add).toEqual([]);
    expect(r.skipped.map((s) => s.why)).toEqual(['unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'unreadable', 'project']);
  });

  it('a file that is not an exported playbook, or from a newer version', async () => {
    await expect(b.core.importPlaybook('# My notes\n- hello')).rejects.toMatchObject({ status: 400 });
    await expect(b.core.importPlaybook(file('- x', 'jlm-playbook: 2\ntitle: Release'))).rejects.toThrow(/newer version/);
    await expect(b.core.importPlaybook(file('- x', 'jlm-playbook: 1\ntitle: New\nwhen: testing <!-- and more -->'))).rejects.toThrow(/hides text/);
  });

  it('but not one you said too few times for the Inbox to show', async () => {
    b.db.prepare("INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES ('w', 'release', 'rule', 'global', 'Thank users', '[\"e1\"]', 0.4, 'pending', 'x', 'x')").run();
    expect((await b.core.importPlaybook(file('- Thank users'))).add).toHaveLength(1);
  });
});

describe('an imported suggestion waits for the developer', () => {
  it('learning, expiry, relearning and "Decide for me" leave it alone', async () => {
    b.rule('Always thank users in the release notes');
    const { ids } = await b.core.importPlaybook(file('- Always thank the users in the release notes\n- Tag every release'));
    const still = () => listCandidates(b.db, 'pending').map((c) => c.id);
    mergeCandidates(b.db, { rules: b.store.list() });
    let asked = 0;
    await dedupe(b.db, 'claude', async () => (asked++, { ok: true, text: '{}', usage: {} }), { rules: b.store.list() });
    expect(asked).toBe(0); // its text is not sent to the model either
    expect(expireCandidates(b.db, 1, new Date('2027-12-20T00:00:00Z'))).toBe(0);
    expect(b.core.attachCovered()).toBe(0);
    b.core.setSetting('onboarded', '1');
    expect((await b.core.autoResolve({ now: true }))?.status).toBe('done');
    await b.core.rebuildLearning();
    expect(still()).toEqual(ids);
  });
});

it('an exported file put among the playbooks by hand reads as rules, which get ids of their own', () => {
  const p = parsePlaybook(file('- Ask first <!-- jlm scope=has:ios paths=a/** -->'));
  expect(p.rules).toMatchObject([{ id: '', text: 'Ask first', scope: 'has:ios', paths: ['a/**'] }]);
});
