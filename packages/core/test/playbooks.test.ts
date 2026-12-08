import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { parsePlaybook, renderPlaybook } from '../src/playbooks/format.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import type { Rule } from '../src/types.js';

const rule = (id: string, type: Rule['type'], text: string, scope: Rule['scope'] = 'global'): Rule => ({
  id, domain: 'release', type, scope, text, evidenceIds: ['e1'], confidence: 0.7, updatedAt: '2026-11-22T00:00:00Z',
});

const RULES: Rule[] = [
  rule('r1', 'rule', 'Release notes are concise, hide internals, and thank users'),
  rule('r2', 'procedure', 'Bump the version\nUpdate release notes\nBuild with the script', 'project:/Users/me/My App'),
  rule('r3', 'environment', 'iOS builds use build-ipa.sh', 'has:ios'),
  rule('r4', 'redline', 'Never delete photos on the test phone'),
];

describe('format', () => {
  it('round-trips render → parse', () => {
    const md = renderPlaybook('release', 'Release', RULES);
    const p = parsePlaybook(md);
    expect(p.domain).toBe('release');
    expect(p.rules.map(({ id, type, scope, text }) => ({ id, type, scope, text }))).toEqual(
      RULES.map(({ id, type, scope, text }) => ({ id, type, scope, text })),
    );
  });

  it('puts the id comment on the first line of multi-line procedures', () => {
    const md = renderPlaybook('release', 'Release', RULES);
    expect(md).toMatch(/1\. Bump the version <!-- jlm:r2 scope=project:\/Users\/me\/My App -->\n {3}Update release notes/);
  });

  it('parses CRLF files identically', () => {
    const md = renderPlaybook('release', 'Release', RULES);
    expect(parsePlaybook(md.replace(/\n/g, '\r\n')).rules).toEqual(parsePlaybook(md).rules);
  });

  it('treats a bare list item as a new global rule without id, and section decides type', () => {
    const md = renderPlaybook('release', 'Release', RULES).replace('## Red lines\n', '## Red lines\n\n- Never publish without asking\n');
    const added = parsePlaybook(md).rules.find((r) => r.text === 'Never publish without asking')!;
    expect(added).toMatchObject({ id: '', type: 'redline', scope: 'global' });
  });

  it('keeps unknown sections as passthrough and renders them back verbatim', () => {
    const extra = '## My notes\n\nfree text the user wrote\n- not a rule\n';
    const md = renderPlaybook('release', 'Release', RULES) + '\n' + extra;
    const p = parsePlaybook(md);
    expect(p.rules).toHaveLength(4);
    expect(renderPlaybook('release', 'Release', RULES, p.passthrough)).toContain(extra.trim());
  });
});

describe('PlaybookStore', () => {
  let db: Db;
  let dir: string;
  let store: PlaybookStore;
  beforeEach(() => {
    db = openDb(':memory:');
    dir = mkdtempSync(join(tmpdir(), 'jlm-pb-'));
    store = new PlaybookStore(db, dir);
    for (const r of RULES) store.upsert(r);
  });

  it('upserts into the domain file and lists rules with evidence and confidence', () => {
    expect(readFileSync(join(dir, 'release.md'), 'utf8')).toContain('<!-- jlm:r1 scope=global -->');
    const r1 = store.list('release').find((r) => r.id === 'r1')!;
    expect(r1).toMatchObject({ evidenceIds: ['e1'], confidence: 0.7 });
    store.upsert({ ...RULES[0], text: 'Release notes are short' });
    expect(store.list('release').find((r) => r.id === 'r1')!.text).toBe('Release notes are short');
    expect(store.list('release')).toHaveLength(4);
  });

  it('reads user edits back: changed text, moved section, new bare rule, deleted id comment', () => {
    const f = join(dir, 'release.md');
    let md = readFileSync(f, 'utf8');
    md = md.replace('Release notes are concise, hide internals, and thank users', 'Release notes are concise and friendly');
    md = md.replace(' <!-- jlm:r3 scope=has:ios -->', '');
    md = md.replace('## Red lines\n', '## Red lines\n\n- Never publish without asking\n');
    writeFileSync(f, md);
    const r = store.syncFromDisk();
    expect(r).toEqual({ added: 2, changed: 1, removed: 1 });
    const rules = store.list('release');
    expect(rules).toHaveLength(5);
    expect(rules.find((x) => x.text === 'Release notes are concise and friendly')!.id).toBe('r1');
    const env = rules.find((x) => x.text === 'iOS builds use build-ipa.sh')!;
    expect(env.id).not.toBe('r3');
    expect(env.scope).toBe('global');
    const orphan = db.prepare('SELECT orphan, evidence_ids FROM rules_meta WHERE id = ?').get('r3') as { orphan: number; evidence_ids: string };
    expect(orphan).toEqual({ orphan: 1, evidence_ids: '["e1"]' });
    expect(readFileSync(f, 'utf8')).toMatch(/Never publish without asking <!-- jlm:\S+ scope=global -->/);
    expect(store.syncFromDisk()).toEqual({ added: 0, changed: 0, removed: 0 });
  });

  it('addEvidence appends to a rule and remove deletes it', () => {
    store.addEvidence('r1', ['e2', 'e1']);
    expect(store.list('release').find((r) => r.id === 'r1')!.evidenceIds).toEqual(['e1', 'e2']);
    store.remove('r4');
    expect(store.list('release').some((r) => r.id === 'r4')).toBe(false);
    expect(readFileSync(join(dir, 'release.md'), 'utf8')).not.toContain('jlm:r4');
  });

  it('version changes when the file changes', () => {
    const v1 = store.version('release');
    store.upsert({ ...RULES[0], text: 'changed' });
    expect(store.version('release')).not.toBe(v1);
    expect(store.version('design')).toBe('none');
  });
});

describe('review fixes: playbook content is never lost or corrupted', () => {
  let db: Db;
  let dir: string;
  let store: PlaybookStore;
  beforeEach(() => {
    db = openDb(':memory:');
    dir = mkdtempSync(join(tmpdir(), 'jlm-pb2-'));
    store = new PlaybookStore(db, dir);
    store.upsert(rule('r1', 'rule', 'Release notes are concise'));
  });

  it('C2: a hand-added rule gets a real id when another rule is upserted', () => {
    const f = join(dir, 'release.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace('## Rules\n\n', '## Rules\n\n- Keep README short\n'));
    store.upsert(rule('r2', 'rule', 'Thank users'));
    const md = readFileSync(f, 'utf8');
    expect(md).not.toContain('jlm: scope');
    const texts = store.list('release').map((r) => r.text);
    expect(texts).toContain('Keep README short');
    expect(store.list('release').every((r) => r.id)).toBe(true);
  });

  it('C2: render refuses an empty id', () => {
    expect(() => renderPlaybook('release', 'Release', [{ ...rule('', 'rule', 'x') }])).toThrow(/id/);
  });

  it('C3: keeps intro text, plain sentences, code fences, second paragraphs and the preamble', () => {
    const f = join(dir, 'release.md');
    let md = readFileSync(f, 'utf8');
    md = md.replace('# Release\n', '# Release\n\nMy own notes about releasing.\n');
    md = md.replace('## Rules\n\n', '## Rules\n\nThese are the rules I care about.\n\n');
    md = md.replace(/(- Release notes are concise <!-- jlm:r1 scope=global -->)\n/, '$1\n\n  second paragraph of the rule\n\nA plain sentence rule.\n\n```sh\n./build.sh\n```\n');
    writeFileSync(f, md);
    store.upsert(rule('r2', 'rule', 'Thank users'));
    const out = readFileSync(f, 'utf8');
    for (const s of ['My own notes about releasing.', 'These are the rules I care about.', 'second paragraph of the rule', 'A plain sentence rule.', '```sh', './build.sh']) expect(out).toContain(s);
  });

  it('C3: an unclosed frontmatter does not wipe the file', () => {
    const f = join(dir, 'release.md');
    writeFileSync(f, readFileSync(f, 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '---\ndomain: release\n'));
    store.upsert(rule('r2', 'rule', 'Thank users'));
    const texts = store.list('release').map((r) => r.text);
    expect(texts).toContain('Release notes are concise');
    expect(texts).toContain('Thank users');
  });
});

describe('review fixes: rules containing code fences', () => {
  const FENCED: Rule[] = [
    rule('f1', 'rule', 'Build with:\n```sh\n## not a heading\n- not an item\n\n\n  ./build.sh --release\n```\nthen upload'),
    rule('f3', 'rule', 'A rule after the fenced one'),
    rule('f2', 'procedure', 'Run the checks\n```\npnpm test\n```', 'has:ios'),
  ];

  it('round-trips render → parse for a rule with a fenced code block', () => {
    const p = parsePlaybook(renderPlaybook('release', 'Release', FENCED));
    expect(p.rules.map(({ id, type, scope, text }) => ({ id, type, scope, text }))).toEqual(
      FENCED.map(({ id, type, scope, text }) => ({ id, type, scope, text })),
    );
    expect(p.notes).toEqual({});
  });

  it('the store does not record a fenced rule as edited on re-read', () => {
    const db = openDb(':memory:');
    const dir = mkdtempSync(join(tmpdir(), 'jlm-pb3-'));
    const store = new PlaybookStore(db, dir);
    for (const r of FENCED) store.upsert(r);
    expect(store.list('release').find((r) => r.id === 'f1')!.text).toBe(FENCED[0].text);
  });
});

describe('saving one section from the section editor', () => {
  let db: Db;
  let store: PlaybookStore;
  beforeEach(() => {
    db = openDb(':memory:');
    store = new PlaybookStore(db, mkdtempSync(join(tmpdir(), 'jlm-section-')));
    for (const r of [rule('a', 'rule', 'Notes are concise'), rule('b', 'rule', 'Thank users'), rule('x', 'redline', 'Never push without asking')]) store.upsert(r);
    // A note the user wrote in the Rules section, and their own text at the top.
    const f = store.file('release');
    writeFileSync(f, readFileSync(f, 'utf8').replace('# Release\n', '# Release\n\nMy release notes.\n').replace('## Rules\n', '## Rules\n\nShort and kind.\n'));
  });

  it('keeps the history of edited rules, adds new ones, drops removed ones, in the given order', () => {
    const out = store.setSection('release', 'rule', [
      { text: 'Write a new first rule', scope: 'global' },
      { id: 'a', text: 'Notes are short', scope: 'has:ios' },
    ]);
    expect(out.map((r) => r.text)).toEqual(['Write a new first rule', 'Notes are short']);
    const a = out.find((r) => r.text === 'Notes are short')!;
    expect(a).toMatchObject({ id: 'a', scope: 'has:ios', evidenceIds: ['e1'], confidence: 0.7 });
    expect(out[0].id).not.toBe('a');
    expect(store.list('release').map((r) => r.text)).not.toContain('Thank users');
    const md = readFileSync(store.file('release'), 'utf8');
    expect(md).toContain('My release notes.');
    expect(md).toContain('Short and kind.');
    expect(store.list('release').find((r) => r.id === 'x')!.text).toBe('Never push without asking');
  });

  it('an id sent twice keeps its history once; the copy is a new rule', () => {
    const out = store.setSection('release', 'rule', [
      { id: 'a', text: 'Notes are concise', scope: 'global' },
      { id: 'a', text: 'Notes are concise (copy)', scope: 'global' },
    ]);
    expect(out.map((r) => r.text)).toEqual(['Notes are concise', 'Notes are concise (copy)']);
    expect(out[0].id).toBe('a');
    expect(out[1].id).not.toBe('a');
    expect(new Set(store.list('release').map((r) => r.id)).size).toBe(store.list('release').length);
  });

  it('a rule saved unchanged keeps when it last changed', () => {
    const before = store.list('release').find((r) => r.id === 'b')!.updatedAt;
    const out = store.setSection('release', 'rule', [{ id: 'a', text: 'Notes are concise!', scope: 'global' }, { id: 'b', text: 'Thank users', scope: 'global' }], new Date('2030-01-01T00:00:00Z'));
    expect(out.find((r) => r.id === 'b')!.updatedAt).toBe(before);
    expect(out.find((r) => r.id === 'a')!.updatedAt).toBe('2030-01-01T00:00:00.000Z');
  });

  it('an id from another section is not taken over: the item is a new rule and the other stays', () => {
    const out = store.setSection('release', 'rule', [{ id: 'x', text: 'Hijack', scope: 'global' }]);
    expect(out[0].id).not.toBe('x');
    expect(store.list('release').find((r) => r.id === 'x')).toMatchObject({ type: 'redline', text: 'Never push without asking' });
  });
});
