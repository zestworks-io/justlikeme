import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { join } from 'node:path';
import { openDb, type Db } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { defaultConfig } from '../src/config.js';
import { startServer } from '../src/server.js';
import type { Rule } from '../src/types.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-health-core-');
let db: Db;
let store: PlaybookStore;
let core: Core;

const rule: Rule = { id: 'r1', domain: 'testing-mobile', type: 'rule', scope: 'global', text: 'Test in the simulator first', evidenceIds: ['e1', 'e2'], confidence: 0.9, updatedAt: '2026-11-01T00:00:00Z' };
function said(id: string, session: string, at: string) {
  db.prepare("INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, 'claude-code', ?, '/p', ?, ?)").run(session, `/f/${session}`, at, at);
  db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES (?, 'prompt', 'test in the simulator first!', '/p', ?, 'r', ?, 'x')").run(id, at, session);
}

beforeEach(() => {
  db = openDb(':memory:');
  store = new PlaybookStore(db, join(home.root(), 'jlm', 'playbooks'));
  core = new Core({ db, store, config: { ...defaultConfig(), github: { enabled: false, limit: 0 } }, clock: () => new Date('2026-11-22T12:00:00Z') });
  said('e1', 's1', '2026-11-23T09:00:00Z');
  said('e2', 's2', '2026-11-24T09:00:00Z');
  store.upsert(rule);
});

describe('rule health in core', () => {
  it('a rule is not followed only once it was applied; making it a red line starts the count over', async () => {
    expect(core.ruleHealth().notFollowed).toEqual([]);
    const { applyId } = await core.apply();
    expect(core.ruleHealth().notFollowed).toMatchObject([{ ruleId: 'r1', sessions: 2 }]);
    expect((await core.status()).counts.notFollowed).toBe(1);
    core.editRule('r1', { type: 'redline' });
    expect(store.list().find((r) => r.id === 'r1')?.type).toBe('redline');
    expect(core.ruleHealth().notFollowed).toEqual([]);
    // Applied again as a red line, then undone: not applied in that form any more.
    const again = await core.apply();
    expect(again.applyId).not.toBe(applyId);
    await core.undoApply(again.applyId);
    expect(core.ruleHealth().notFollowed).toEqual([]);
  });

  it('a restatement waiting for more quotes still counts as saying the rule again, whatever the quote bar', async () => {
    store.upsert({ ...rule, evidenceIds: ['e1'] });
    // e2 backs only a one-quote suggestion that restates the rule: below the quote bar, so it waits.
    db.prepare(
      `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, similar_to, created_at, updated_at)
       VALUES ('c1', 'testing-mobile', 'rule', 'global', 'Test in the simulator first', '["e2"]', 0.5, 'pending', 'r1', 'x', 'x')`,
    ).run();
    await core.apply();
    expect(core.candidates().waiting.map((c) => c.id)).toEqual(['c1']);
    expect(core.ruleHealth().notFollowed).toMatchObject([{ ruleId: 'r1', sessions: 2 }]);
    core.putConfig({ minQuotes: 1 });
    expect(core.ruleHealth().notFollowed).toMatchObject([{ ruleId: 'r1', sessions: 2 }]);
  });

  it('keep watching and delete clear the flag; unknown rules are 404', async () => {
    await core.apply();
    core.keepWatching('r1');
    // The clock is before the sessions, so they still count; a later "keep watching" would not.
    expect(core.ruleHealth().notFollowed).toHaveLength(1);
    expect(() => core.keepWatching('nope')).toThrow(/unknown rule/);
    expect(() => core.keepRule('nope')).toThrow(/unknown rule/);
    core.deleteRule('r1');
    expect(core.ruleHealth().notFollowed).toEqual([]);
  });

  it('serves rule health and takes the answers over HTTP', async () => {
    await core.apply();
    const srv = await startServer(core, { port: 0 });
    const api = (path: string, init: RequestInit = {}) => fetch(`http://127.0.0.1:${srv.port}${path}`, { ...init, headers: { 'content-type': 'application/json', 'x-jlm-token': srv.token } });
    try {
      expect(await (await api('/api/rule-health')).json()).toMatchObject({ notFollowed: [{ ruleId: 'r1' }], stale: [], rules: [{ id: 'r1', text: 'Test in the simulator first' }] });
      expect((await api('/api/rules/r1', { method: 'PUT', body: JSON.stringify({ type: 'banana' }) })).status).toBe(400);
      expect((await (await api('/api/rules/r1', { method: 'PUT', body: JSON.stringify({ type: 'redline' }) })).json()).type).toBe('redline');
      expect((await api('/api/rules/r1/keep', { method: 'POST' })).status).toBe(200);
      expect((await api('/api/rules/nope/keep-watching', { method: 'POST' })).status).toBe(404);
    } finally {
      await srv.close();
    }
  });
});

afterEach(() => core.shutdown());
