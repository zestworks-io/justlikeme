import { describe, it, expect, beforeEach } from 'vitest';
import { openDb, type Db } from '../src/db.js';
import { batches } from '../src/distill/batch.js';
import { buildExtractionPrompt } from '../src/distill/prompt.js';
import { playbookDefs } from '../src/playbooks/registry.js';
import { extract, listCandidates } from '../src/distill/extract.js';
import { score } from '../src/distill/score.js';
import type { RunRequest, RunResult } from '../src/runner/run.js';
import type { Evidence } from '../src/types.js';

let db: Db;

function addEvidence(id: string, text: string, opts: Partial<{ project: string; ts: string; context: string; kind: string }> = {}) {
  db.prepare(
    `INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(id, opts.kind ?? 'prompt', text, opts.project ?? '/p/a', opts.ts ?? '2026-11-20T00:00:00Z', `f#${id}`, 's1', opts.context ?? null, 'now');
}

function fakeAgent(output: object | string, seen: RunRequest[] = []) {
  return async (req: RunRequest): Promise<RunResult> => {
    seen.push(req);
    return { ok: true, text: typeof output === 'string' ? output : JSON.stringify(output), usage: {} };
  };
}

beforeEach(() => {
  db = openDb(':memory:');
});

describe('batches', () => {
  it('never exceeds maxChars and never splits an item', () => {
    for (let i = 0; i < 10; i++) addEvidence(`e${i}`, `${i} `.padEnd(300, 'x'), { context: 'y'.repeat(100) });
    const bs = batches(db, { since: '2026-01-01', maxChars: 1000 });
    expect(bs.flatMap((b) => b.evidence.map((e) => e.id)).sort()).toEqual(Array.from({ length: 10 }, (_, i) => `e${i}`).sort());
    for (const b of bs) {
      const size = b.evidence.reduce((n, e) => n + e.text.length + (b.context[e.id]?.length ?? 0), 0);
      expect(size).toBeLessThanOrEqual(1000);
    }
    expect(bs[0].context.e0).toBeUndefined(); // a 300-character message says what it means on its own
  });

  it('skips evidence older than since, trivial prompts, and already-distilled evidence', () => {
    addEvidence('old', 'keep release notes concise', { ts: '2025-01-01T00:00:00Z' });
    addEvidence('ok', 'ok');
    addEvidence('new', 'always test on a real android phone');
    db.prepare("UPDATE evidence SET distilled_at = 'x' WHERE id = 'new'").run();
    addEvidence('fresh', 'clean up test data after testing');
    expect(batches(db, { since: '2026-01-01', maxChars: 60000 }).flatMap((b) => b.evidence.map((e) => e.id))).toEqual(['fresh']);
  });
});

describe('what goes with each message (token budget)', () => {
  it('sends context only with short or reacting replies, and only the end of the agent message', async () => {
    const { contextFor, CONTEXT_SEND } = await import('../src/distill/batch.js');
    const end = '…' + 'a'.repeat(800) + ' Should I use the native picker?';
    expect(contextFor('native', end)!.endsWith('Should I use the native picker?')).toBe(true);
    expect(contextFor('native', end)!.length).toBe(CONTEXT_SEND + 1);
    expect(contextFor('audit the whole codebase for prod readiness and fix every issue you find', end)).toBeUndefined();
    expect(contextFor('no, that is wrong: keep the old layout and only change the spacing please', end)).toBeDefined();
    expect(contextFor('不对，还是用原来的布局，只改一下间距，其他的都不要动，然后重新截图给我看一下效果', end)).toBeDefined();
    expect(contextFor('x'.repeat(200), end)).toBeUndefined();
    // Older contexts hold the start of the agent message: cut from the start.
    expect(contextFor('ok', 'b'.repeat(900))).toBe('b'.repeat(CONTEXT_SEND) + '…');
  });

  it('numbers items and names projects in the prompt, and maps the answer back', async () => {
    addEvidence('long-id-1', 'use build-ipa.sh for iOS builds', { project: '/p/a' });
    addEvidence('long-id-2', 'keep release notes short', { project: '/p/b' });
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    expect(buildExtractionPrompt(b, playbookDefs(db))).not.toContain('long-id-1');
    const out = { candidates: [{ domain: 'release', type: 'environment', scope: 'project:P1', text: 'iOS builds use build-ipa.sh', evidenceIds: ['1'] }] };
    await extract(db, b, 'claude', fakeAgent(out));
    const [c] = listCandidates(db, 'pending');
    expect(c.evidenceIds).toEqual(['long-id-1']);
    expect(c.scope).toBe('project:/p/a');
  });

  it('sends a repeated message once and cites every time it was said', async () => {
    for (const id of ['r1', 'r2', 'r3']) addEvidence(id, 'commit all and push to origin without pr');
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    expect(b.dupOf).toEqual({ r2: 'r1', r3: 'r1' });
    expect(buildExtractionPrompt(b, playbookDefs(db)).match(/commit all and push/g)).toHaveLength(1);
    const out = { candidates: [{ domain: 'workstyle', type: 'rule', scope: 'global', text: 'Push without a PR', evidenceIds: ['r1'] }] };
    await extract(db, b, 'claude', fakeAgent(out));
    expect(listCandidates(db, 'pending')[0].evidenceIds.sort()).toEqual(['r1', 'r2', 'r3']);
  });
});

describe('buildExtractionPrompt', () => {
  it('lists evidence ids and the domains, and asks for JSON candidates', () => {
    addEvidence('e1', '不要删照片', { context: 'I will clean the gallery' });
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const p = buildExtractionPrompt(b, playbookDefs(db).filter((p) => ['testing-mobile', 'release'].includes(p.id)));
    expect(p).toContain('"id":"1","project":"P1"');
    expect(p).toContain('P1 = /p/a');
    expect(p).toContain('不要删照片');
    expect(p).toContain('testing-mobile');
    expect(p).toContain('release');
    expect(p).toContain('redline');
    expect(p).toContain('evidenceIds');
  });
});

describe('extract', () => {
  beforeEach(() => {
    addEvidence('e1', '不要删照片，测试完清理测试数据');
    addEvidence('e2', 'release note 要简洁，不暴露细节，带感谢语');
  });

  it('persists valid pending candidates with a confidence score', async () => {
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const seen: RunRequest[] = [];
    const out = await extract(db, b, 'claude', fakeAgent({
      candidates: [
        { domain: 'testing-mobile', type: 'redline', scope: 'global', text: '测试时不要删除设备上的照片', evidenceIds: ['e1'] },
        { domain: 'release', type: 'rule', scope: 'global', text: 'release note 要简洁、不暴露内部细节、带感谢语', evidenceIds: ['e2'] },
      ],
    }, seen));
    expect(out.dropped).toBe(0);
    expect(out.candidates).toHaveLength(2);
    expect(seen[0].jsonSchema).toBeDefined();
    const stored = listCandidates(db, 'pending');
    expect(stored.map((c) => c.domain).sort()).toEqual(['release', 'testing-mobile']);
    expect(stored.every((c) => c.confidence > 0 && c.confidence <= 1)).toBe(true);
    expect(db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE distilled_at IS NULL').get()).toEqual({ n: 0 });
  });

  it('drops candidates citing unknown evidence or containing secrets', async () => {
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const out = await extract(db, b, 'claude', fakeAgent({
      candidates: [
        { domain: 'release', type: 'rule', scope: 'global', text: 'made up', evidenceIds: ['ev-999'] },
        { domain: 'release', type: 'rule', scope: 'global', text: 'use token ghp_a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', evidenceIds: ['e2'] },
        { domain: 'release', type: 'rule', scope: 'global', text: 'keep it short', evidenceIds: ['e2'] },
      ],
    }));
    expect(out.dropped).toBe(2);
    expect(listCandidates(db, 'pending').map((c) => c.text)).toEqual(['keep it short']);
  });

  it('drops candidates with an invalid domain, type or scope instead of failing the batch', async () => {
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const out = await extract(db, b, 'claude', fakeAgent({
      candidates: [
        { domain: 'cooking', type: 'rule', scope: 'global', text: 'a', evidenceIds: ['e1'] },
        { domain: 'release', type: 'vibe', scope: 'global', text: 'b', evidenceIds: ['e1'] },
        { domain: 'release', type: 'rule', scope: 'planet:mars', text: 'c', evidenceIds: ['e1'] },
        { domain: 'release', type: 'rule', scope: 'project:/p/a', text: 'd', evidenceIds: ['e1'] },
      ],
    }));
    expect(out.dropped).toBe(3);
    expect(listCandidates(db, 'pending').map((c) => c.text)).toEqual(['d']);
  });

  it('surfaces agent errors and malformed output without storing anything or marking evidence', async () => {
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const bad = await extract(db, b, 'claude', fakeAgent('this is not json'), { retryDelayMs: 0 });
    expect(bad.error?.error).toBe('bad-output');
    const quota = await extract(db, b, 'claude', async () => ({ ok: false, error: 'quota', message: 'limit' }));
    expect(quota.error?.error).toBe('quota');
    expect(listCandidates(db, 'pending')).toHaveLength(0);
    expect(db.prepare('SELECT COUNT(*) AS n FROM evidence WHERE distilled_at IS NULL').get()).toEqual({ n: 2 });
  });

  it('accepts JSON wrapped in a markdown code fence', async () => {
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const fenced = '```json\n' + JSON.stringify({ candidates: [{ domain: 'release', type: 'rule', scope: 'global', text: 'x', evidenceIds: ['e2'] }] }) + '\n```';
    expect((await extract(db, b, 'claude', fakeAgent(fenced))).candidates).toHaveLength(1);
  });
});

describe('score', () => {
  const ev = (ts: string, text = 'keep it short', project = '/p/a'): Evidence => ({ id: ts + text, kind: 'prompt', text, project, ts, ref: '' });
  const now = new Date('2026-11-22T00:00:00Z');

  it('prefers recent evidence', () => {
    expect(score([ev('2026-11-12T00:00:00Z')], now)).toBeGreaterThan(score([ev('2026-05-06T00:00:00Z')], now));
  });
  it('grows with count and distinct projects', () => {
    const one = score([ev('2026-11-20T00:00:00Z')], now);
    const three = score([ev('2026-11-20T00:00:00Z'), ev('2026-11-19T00:00:00Z'), ev('2026-11-18T00:00:00Z')], now);
    const spread = score([ev('2026-11-20T00:00:00Z', 'a', '/p/a'), ev('2026-11-19T00:00:00Z', 'a', '/p/b'), ev('2026-11-18T00:00:00Z', 'a', '/p/c')], now);
    expect(three).toBeGreaterThan(one);
    expect(spread).toBeGreaterThan(three);
  });
  it('weights explicit corrections higher', () => {
    expect(score([ev('2026-11-20T00:00:00Z', "don't delete photos")], now)).toBeGreaterThan(score([ev('2026-11-20T00:00:00Z', 'photos are in the gallery')], now));
  });
  it('stays within (0, 1]', () => {
    const many = Array.from({ length: 50 }, (_, i) => ev(`2026-11-${String((i % 20) + 1).padStart(2, '0')}T00:00:00Z`, 'always do x', `/p/${i}`));
    const s = score(many, now);
    expect(s).toBeGreaterThan(0);
    expect(s).toBeLessThanOrEqual(1);
  });
});

describe('review fixes: model-chosen project scopes', () => {
  it('only allows project scopes for projects in the cited evidence', async () => {
    addEvidence('e9', 'use build-ipa.sh for ios', { project: '/p/a' });
    const [b] = batches(db, { since: '2026-01-01', maxChars: 60000 });
    const out = await extract(db, b, 'claude', fakeAgent({
      candidates: [
        { domain: 'release', type: 'environment', scope: 'project:/etc', text: 'x', evidenceIds: ['e9'] },
        { domain: 'release', type: 'environment', scope: 'project:/p/a', text: 'y', evidenceIds: ['e9'] },
      ],
    }));
    expect(out.dropped).toBe(1);
    expect(listCandidates(db, 'pending').map((c) => c.scope)).toEqual(['project:/p/a']);
  });
});
