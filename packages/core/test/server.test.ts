import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { PlaybookStore } from '../src/playbooks/store.js';
import { Core } from '../src/core.js';
import { startServer } from '../src/server.js';
import { NEXT_STEP } from '../src/runner/problem.js';
import { defaultConfig } from '../src/config.js';
import { finishRun, startRun } from '../src/runs.js';
import { resetExec, setExec } from '../src/exec.js';

const saved = { ...process.env };
let srv: Awaited<ReturnType<typeof startServer>>;
let core: Core;
let base: string;
let root: string;

const api = (path: string, init: RequestInit = {}, token: string | null = srv.token) =>
  fetch(base + path, { ...init, headers: { 'content-type': 'application/json', ...(token ? { 'x-jlm-token': token } : {}), ...init.headers } });

beforeEach(async () => {
  root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-srv-')));
  process.env.JLM_HOME = join(root, 'jlm');
  process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
  process.env.CODEX_HOME = join(root, 'codex');
  // Every other agent's sessions are found from these: without them "Run now" would read this machine's real ones
  // (slow enough to pass the 5 s timeout when every package tests at once).
  Object.assign(process.env, {
    GEMINI_CLI_HOME: join(root, 'gemini'), COPILOT_HOME: join(root, 'copilot'), XDG_CONFIG_HOME: join(root, 'xdg'),
    XDG_DATA_HOME: join(root, 'data'), HOME: join(root, 'home'),
  });
  // No real CLIs either (agent detection, gh): each test's detection kept running behind the next ones, and on a
  // slow machine (Windows CI) they crowded out "Run now"'s own `gh` call.
  setExec(async (cmd) => ({ code: 1, stdout: '', stderr: `${cmd}: not installed` }));
  const db = openDb(':memory:');
  core = new Core({ db, store: new PlaybookStore(db, join(root, 'jlm', 'playbooks')), config: defaultConfig(), run: async () => ({ ok: true, text: '{"candidates":[]}', usage: {} }) });
  srv = await startServer(core, { port: 0 });
  base = `http://127.0.0.1:${srv.port}`;
  db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e1', 'prompt', 'keep release notes short', '/p', '2026-11-20', 'r', 'x')`).run();
  db.prepare(`INSERT INTO evidence (id, kind, text, project, ts, ref, created_at) VALUES ('e2', 'prompt', 'the release notes are too long again, make them concise and thank the users', '/p', '2026-11-21', 'r', 'x')`).run();
  db.prepare(
    `INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at)
     VALUES ('c1', 'release', 'rule', 'global', 'Keep release notes short', '["e1","e2","e3","e4"]', 0.6, 'pending', 'x', 'x')`,
  ).run();
});

afterEach(async () => {
  await srv.close();
  resetExec();
  process.env = { ...saved };
});

describe('server', () => {
  it('exports a playbook, and imports a file into the Inbox only when it is not a dry run', async () => {
    const post = (b: object) => api('/api/playbooks/import', { method: 'POST', body: JSON.stringify(b) });
    const text = readFileSync(new URL('./fixtures/release-from-alex.md', import.meta.url), 'utf8');
    const pending = async () => (await (await api('/api/candidates')).json()).pending.filter((c: { imported?: string }) => c.imported === 'alex.md').length;
    const dry = await (await post({ text, fileName: 'alex.md', dryRun: true })).json();
    expect(dry).toMatchObject({ into: { id: 'release' }, ids: [], skipped: [{ why: 'project', project: 'acme/shop' }] });
    expect(dry.add).toHaveLength(3);
    expect(await pending()).toBe(0);
    expect((await (await post({ text, fileName: 'alex.md' })).json()).ids).toHaveLength(3);
    expect(await pending()).toBe(3);
    expect((await post({ text: '# Just notes' })).status).toBe(400);
    expect((await post({ text, into: 'nope' })).status).toBe(404);
    await api('/api/rules', { method: 'POST', body: JSON.stringify({ domain: 'release', text: 'Tag every release' }) });
    expect(await (await api('/api/playbooks/release/export')).json()).toMatchObject({ fileName: 'release.md', count: 1, left: [] });
    expect(await (await api('/api/playbooks/export')).json()).toMatchObject([{ id: 'release', fileName: 'release.md', count: 1 }]);
    const both = await (await post({ files: [{ text, fileName: 'again.md' }, { text: '# Just notes', fileName: 'notes.md' }], dryRun: true })).json();
    expect(both).toMatchObject([{ add: [] }, { error: expect.stringContaining('not a playbook') }]);
    expect((await post({ files: [{ text, into: 'nope' }] })).status).toBe(404);
  });

  it('a rule added or reworded is stored with one kind of line break, and refused past 4000 characters', async () => {
    const add = (b: object) => api('/api/rules', { method: 'POST', body: JSON.stringify(b) });
    const r = await (await add({ domain: 'release', text: '  Run the tests\r\nbefore saying done\r' })).json();
    expect(r.text).toBe('Run the tests\nbefore saying done');
    expect((await add({ domain: 'release', text: 'x'.repeat(4001) })).status).toBe(400);
    expect((await add({ domain: 'release', text: '  ' })).status).toBe(400);
    const put = (b: object) => api(`/api/rules/${r.id}`, { method: 'PUT', body: JSON.stringify(b) });
    expect((await (await put({ text: 'One\r\nTwo' })).json()).text).toBe('One\nTwo');
    expect((await put({ text: 'x'.repeat(4001) })).status).toBe(400);
  });

  it('path limits: set on a suggestion, carried into the rule, edited, cleared, and refused when invalid', async () => {
    const bad = await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'scope', scope: 'global', paths: ['/abs'] }) });
    expect(bad.status).toBe(400);
    expect((await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'scope', scope: 'global', paths: ['packages/ui/**'] }) })).status).toBe(200);
    const { rule } = await (await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'accept' }) })).json();
    expect(rule.paths).toEqual(['packages/ui/**']);
    expect((await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ paths: ['../x'] }) })).status).toBe(400);
    const edited = await (await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ paths: ['apps/**'] }) })).json();
    expect(edited.paths).toEqual(['apps/**']);
    const cleared = await (await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ paths: null }) })).json();
    expect(cleared.paths).toBeUndefined();
    // Hold back and send again: its own change, never mixed with an edit.
    expect((await (await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ held: true }) })).json()).held).toBe(true);
    expect((await (await api('/api/apply/rules')).json()).held.map((r: { id: string }) => r.id)).toEqual([rule.id]);
    expect((await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ held: 'yes' }) })).status).toBe(400);
    expect((await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ held: false, text: 'x' }) })).status).toBe(400);
    expect((await (await api(`/api/rules/${rule.id}`, { method: 'PUT', body: JSON.stringify({ held: false }) })).json()).held).toBeUndefined();
    const saved = await (await api('/api/playbooks/release/sections/rule', { method: 'PUT', body: JSON.stringify({ rules: [{ id: rule.id, text: 'Keep release notes short', scope: 'global', paths: ['docs/**'] }] }) })).json();
    expect(saved[0].paths).toEqual(['docs/**']);
    expect((await api('/api/playbooks/release/sections/rule', { method: 'PUT', body: JSON.stringify({ rules: [{ text: 'x', scope: 'global', paths: ['a b'] }] }) })).status).toBe(400);
  });

  it('requires the token', async () => {
    expect((await api('/api/status', {}, null)).status).toBe(401);
    expect((await api('/api/status', {}, 'wrong')).status).toBe(401);
    expect((await api('/api/status')).status).toBe(200);
  });

  it('binds to 127.0.0.1 only', () => {
    expect(srv.address).toBe('127.0.0.1');
  });

  it('answers CORS preflight without a token', async () => {
    const r = await fetch(base + '/api/status', { method: 'OPTIONS' });
    expect(r.status).toBe(204);
    expect(r.headers.get('access-control-allow-headers')).toContain('x-jlm-token');
  });

  it('"Not now" sets a suggestion aside, lists it as dismissed, and restores it', async () => {
    expect((await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'dismiss' }) })).status).toBe(200);
    let list = await (await api('/api/candidates')).json();
    expect(list.pending).toEqual([]);
    expect(list.dismissed).toMatchObject([{ id: 'c1', status: 'dismissed', evidenceCount: 4 }]);
    expect(list.dismissed[0].dismissedAt).toBeTruthy();
    expect((await api('/api/candidates/c1/restore', { method: 'POST' })).status).toBe(200);
    list = await (await api('/api/candidates')).json();
    expect(list.pending.map((c: { id: string }) => c.id)).toEqual(['c1']);
    expect(list.dismissed).toEqual([]);
    expect((await api('/api/candidates/c1/restore', { method: 'POST' })).status).toBe(404);
  });

  it('reviews a candidate through the API and the rule lands in the playbook', async () => {
    const list = await (await api('/api/candidates')).json();
    expect(list.pending.map((c: { id: string }) => c.id)).toEqual(['c1']);
    // Each suggestion carries one quote to show on its card: the one closest in words to the rule.
    expect(list.pending[0].quote).toBe('keep release notes short');
    // The list says how many quotes; a card asks for their ids.
    expect(list.pending[0]).toMatchObject({ evidenceCount: 4 });
    expect(list.pending[0]).not.toHaveProperty('evidenceIds');
    expect(await (await api('/api/candidates/c1/evidence-ids')).json()).toEqual({ ids: ['e1', 'e2', 'e3', 'e4'] });
    expect((await api('/api/candidates/nope/evidence-ids')).status).toBe(404);
    const r = await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'accept' }) });
    expect(r.status).toBe(200);
    const pbs = await (await api('/api/playbooks')).json();
    const release = pbs.find((p: { domain: string }) => p.domain === 'release');
    expect(release.rules.map((x: { text: string }) => x.text)).toEqual(['Keep release notes short']);
    expect((await (await api('/api/candidates')).json()).pending).toEqual([]);
  });

  it('reflects a hand-edited playbook PUT back on GET', async () => {
    await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'accept' }) });
    const pbs = await (await api('/api/playbooks')).json();
    const md: string = pbs.find((p: { domain: string }) => p.domain === 'release').markdown;
    const edited = md.replace('Keep release notes short', 'Keep release notes short and thank users') + '\n## Red lines\n\n- Never publish without asking\n';
    expect((await api('/api/playbooks/release', { method: 'PUT', body: JSON.stringify({ markdown: edited }) })).status).toBe(200);
    const after = (await (await api('/api/playbooks')).json()).find((p: { domain: string }) => p.domain === 'release');
    expect(after.rules.map((x: { text: string }) => x.text).sort()).toEqual(['Keep release notes short and thank users', 'Never publish without asking']);
  });

  it('POST /api/playbooks/starting saves the onboarding choice (not taken as a playbook id)', async () => {
    const r = await api('/api/playbooks/starting', { method: 'POST', body: '{}' });
    expect(r.status).toBe(200);
    expect((await (await api('/api/playbooks/starting')).json()).chosen).toBe(true);
  });

  it('saves a section: unknown section 404, bad rows 400', async () => {
    const put = (type: string, body: unknown) => api(`/api/playbooks/release/sections/${type}`, { method: 'PUT', body: JSON.stringify(body) });
    expect((await put('rule', { rules: [{ text: 'Keep notes short', scope: 'global' }, { text: '  ', scope: 'global' }] })).status).toBe(200);
    expect((await (await api('/api/playbooks')).json()).find((p: { domain: string }) => p.domain === 'release').rules.map((r: { text: string }) => r.text)).toEqual(['Keep notes short']);
    expect((await put('chapter', { rules: [] })).status).toBe(404);
    expect((await put('rule', { rules: [{ text: 'x' }] })).status).toBe(400);
    expect((await put('rule', { rules: [{ text: 'x', scope: 'has:nothing-real' }] })).status).toBe(400);
    expect((await put('rule', { rules: 'nope' })).status).toBe(400);
  });

  it('rejects an unknown domain and a bad review action', async () => {
    expect((await api('/api/playbooks/cooking', { method: 'PUT', body: JSON.stringify({ markdown: '' }) })).status).toBe(404);
    expect((await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'explode' }) })).status).toBe(400);
  });

  it('serves evidence, config and runs', async () => {
    expect((await (await api('/api/evidence/e1')).json()).text).toBe('keep release notes short');
    const cfg = await (await api('/api/config')).json();
    expect(cfg.scan.since).toBe('90d');
    const put = await api('/api/config', { method: 'PUT', body: JSON.stringify({ learnEveryHours: 2 }) });
    expect((await put.json()).learnEveryHours).toBe(2);
    expect((await api('/api/config', { method: 'PUT', body: JSON.stringify({ learnEveryHours: 5 }) })).status).toBe(400);
    expect(await (await api('/api/runs')).json()).toEqual([]);
  });

  it('filters runs by task (exact or prefix*) with a bounded limit', async () => {
    for (const t of ['apply', 'scan', 'scan-x', 'learn']) finishRun(core.db, startRun(core.db, t).id, { status: 'done' });
    const tasks = async (q: string) => ((await (await api(`/api/runs${q}`)).json()) as { task: string }[]).map((r) => r.task).sort();
    expect(await tasks('')).toEqual(['apply', 'learn', 'scan', 'scan-x']);
    expect(await tasks('?task=apply')).toEqual(['apply']);
    expect(await tasks('?task=scan*')).toEqual(['scan', 'scan-x']);
    expect(await tasks('?task=sca')).toEqual([]);
    expect((await tasks('?limit=2')).length).toBe(2);
    expect((await api('/api/runs?limit=0')).status).toBe(400);
    expect((await api('/api/runs?limit=x')).status).toBe(400);
    expect((await api('/api/runs?task=a%25b')).status).toBe(400);
  });

  it('/api/runs takes before, failed and quiet; /api/activity sums the last days', async () => {
    const put = core.db.prepare('INSERT INTO runs (id, task, started_at, status, record) VALUES (?, ?, ?, ?, ?)');
    const at = new Date(Date.now() - 3600000).toISOString();
    put.run('r-quiet', 'learn', at, 'done', JSON.stringify({ id: 'r-quiet', task: 'learn', startedAt: at, status: 'done' }));
    put.run('r-fail', 'learn', at, 'failed', JSON.stringify({ id: 'r-fail', task: 'learn', startedAt: at, status: 'failed' }));
    const ids = async (q: string) => ((await (await api(`/api/runs${q}`)).json()) as { id: string }[]).map((r) => r.id);
    expect(await ids('?quiet=0')).not.toContain('r-quiet');
    expect(await ids('?failed=1')).toEqual(['r-fail']);
    expect(await ids(`?before=${encodeURIComponent(at)}`)).not.toContain('r-fail');
    expect((await api('/api/runs?before=nope')).status).toBe(400);
    expect(await (await api('/api/activity?days=7')).json()).toMatchObject({ runs: 2, failed: 1, quiet: 1 });
    expect((await api('/api/activity?days=x')).status).toBe(400);
  });

  it('/api/sessions takes search, filters and paging from the query string', async () => {
    core.db.prepare("INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES ('q-s1', 'codex', '/x', '/w/a', '2026-11-20T10:00:00Z', '')").run();
    core.db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES ('q-e1', 'prompt', 'fix the build', '/w/a', '2026-11-20T10:00:00Z', 'r', 'q-s1', 'x')").run();
    const page = (await (await api('/api/sessions?q=build&agent=codex&project=%2Fw%2Fa&status=learning&offset=0&limit=10')).json()) as { total: number; sessions: { hit: string }[] };
    expect(page.total).toBe(1);
    expect(page.sessions[0].hit).toBe('fix the build');
    expect((await (await api('/api/sessions?q=nothing')).json()).total).toBe(0);
    expect((await api('/api/sessions?status=gone')).status).toBe(400);
  });

  it('replacing a skill takes a list of paths, and only ones the plan skipped', async () => {
    const post = (body: unknown) => api('/api/apply/replace', { method: 'POST', body: JSON.stringify(body) });
    expect((await post({})).status).toBe(400);
    expect((await post({ targets: [1] })).status).toBe(400);
    expect((await post({ targets: [join(root, 'claude', 'CLAUDE.md')] })).status).toBe(409);
  });

  it('a malformed %-escape in a route param or static path is a 400/404, never a 500', async () => {
    expect((await api('/api/evidence/%E0%A4%A')).status).toBe(400);
    expect((await api('/api/runs/%zz')).status).toBe(400);
    expect((await fetch(`${base}/%E0%A4%A`)).status).toBe(404);
  });

  it('serves one run', async () => {
    const learn = startRun(core.db, 'learn');
    finishRun(core.db, learn.id, { status: 'done', output: 'distill: 0 candidates' });
    expect((await (await api(`/api/runs/${learn.id}`)).json()).task).toBe('learn');
    expect((await api('/api/runs/nope')).status).toBe(404);
  });

  it('lists every agent with what was read from it, where its rules go, and the switches', async () => {
    const agents = (await (await api('/api/agents')).json()) as { key: string; runsLearning: boolean; sessions: number; readsFrom: string; learn: boolean; rules: boolean }[];
    expect(agents.map((a) => a.key)).toEqual(['claude', 'codex', 'gemini', 'cursor', 'copilot', 'opencode', 'kilo', 'cline', 'antigravity']);
    expect(agents.map((a) => a.runsLearning)).toEqual([true, true, true, false, false, false, false, false, false]);
    expect(agents.find((a) => a.key === 'gemini')).toMatchObject({ sessions: 0, learn: true, rules: true });
  });

  it('agent fix and preview routes check what they are given', async () => {
    expect((await api('/api/agents/nope/fix', { method: 'POST', body: JSON.stringify({ problem: 'x', fix: 'y' }) })).status).toBe(404);
    expect((await api('/api/agents/claude/fix', { method: 'POST', body: '{}' })).status).toBe(400);
    expect((await api('/api/agents/claude/fix', { method: 'POST', body: JSON.stringify({ problem: 'skills-twice', fix: 'claude-only' }) })).status).toBe(409);
    expect((await api('/api/agents/claude/preview')).status).toBe(400);
    expect((await api(`/api/agents/claude/preview?path=${encodeURIComponent('/nowhere.md')}`)).status).toBe(404);
    expect((await api('/api/agents/nope/previews')).status).toBe(404);
  });

  it("previews every file an apply would change for an agent in one call, the same as one file's preview", async () => {
    mkdirSync(join(root, 'claude'), { recursive: true }); // Claude Code is installed
    await api('/api/candidates/c1', { method: 'POST', body: JSON.stringify({ kind: 'accept' }) });
    const all = (await (await api('/api/agents/claude/previews')).json()) as Record<string, { before: string | null; after: string }>;
    const paths = Object.keys(all);
    expect(paths.length).toBeGreaterThan(0);
    expect(Object.values(all).some((p) => p.after.includes('Keep release notes short'))).toBe(true);
    for (const p of paths) expect(await (await api(`/api/agents/claude/preview?path=${encodeURIComponent(p)}`)).json()).toEqual(all[p]);
  });

  it('path matches: counts and suggestions from the edited files of the quotes; bad input is refused', async () => {
    core.db.prepare(`UPDATE evidence SET files = '["packages/ui/src/App.tsx","packages/ui/src/theme.tsx"]' WHERE id = 'e1'`).run();
    const r = await (await api('/api/paths?scope=global&paths=packages%2Fui%2F**&evidence=e1,e2')).json();
    // A pattern already chosen is not suggested again.
    expect(r).toMatchObject({ files: 0, projects: [], suggestions: ['**/*.tsx'] });
    expect((await (await api('/api/paths?scope=global&evidence=e1')).json()).suggestions).toEqual(['packages/ui/**', '**/*.tsx']);
    expect((await api('/api/paths?scope=nope')).status).toBe(400);
    expect((await api('/api/paths?scope=global&paths=..%2Fx')).status).toBe(400);
  });

  it('learning that failed says what to do, whichever way it was started', async () => {
    core.setSetting('onboarded', '1');
    (core as unknown as { run: unknown }).run = async () => ({ ok: false, error: 'not-logged-in', message: 'login expired' });
    core.db.prepare('UPDATE evidence SET distilled_at = NULL').run();
    const problem = { kind: 'not-logged-in', message: 'login expired', next: NEXT_STEP['not-logged-in'] };
    const post = async (p: string) => (await api(p, { method: 'POST' })).json();
    expect(await post('/api/distill')).toMatchObject({ problem });
    expect(await post('/api/jobs/learn/run')).toMatchObject({ status: 'failed', problem });
    expect(await post('/api/learn/rebuild')).toMatchObject({ ok: true, run: { problem } });
  });

  it('an unknown route is 404', async () => {
    for (const [m, p] of [['GET', '/api/nope'], ['POST', '/api/nope/run']] as const)
      expect((await api(p, { method: m, ...(m === 'GET' ? {} : { body: '{}' }) })).status).toBe(404);
  });

  it('runs a scheduled job now by name (Activity "Run now")', async () => {
    const r = await api('/api/jobs/learn/run', { method: 'POST' });
    expect(r.status).toBe(200);
    expect((await r.json()).task).toBeDefined();
    const u = await api('/api/jobs/nope/run', { method: 'POST' });
    expect(u.status).toBe(404);
    await api('/api/jobs/learn/pause', { method: 'POST' });
    const p = await api('/api/jobs/learn/run', { method: 'POST' });
    expect(p.status).toBe(409);
    expect((await p.json()).error).toBe('paused');
    // Paused by the user is the setting, and Resume turns it on again.
    expect((await (await api('/api/config')).json()).learn).toBe(false);
    const jobs = (await (await api('/api/jobs/learn/resume', { method: 'POST' })).json()) as { name: string; paused: boolean }[];
    expect(jobs.find((j) => j.name === 'learn')!.paused).toBe(false);
    expect((await (await api('/api/config')).json()).learn).toBe(true);
  });

  it('a request that cannot be read is answered 400, and the next one is served', async () => {
    const raw = (line: string) =>
      new Promise<string>((resolve, reject) => {
        const c = connect(srv.port, '127.0.0.1', () => c.write(`${line} HTTP/1.1\r\nhost: x\r\nconnection: close\r\n\r\n`));
        let out = '';
        c.on('data', (d) => (out += d)).on('end', () => resolve(out)).on('error', reject);
      });
    expect(await raw('GET //')).toMatch(/^HTTP\/1\.1 400 /);
    expect((await api('/api/config')).status).toBe(200);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('a page file that cannot be read is an error for that request alone', async () => {
    const ui = join(root, 'ui');
    mkdirSync(ui);
    writeFileSync(join(ui, 'index.html'), '<p>hi</p>');
    writeFileSync(join(ui, 'app.js'), '1');
    chmodSync(join(ui, 'app.js'), 0o000);
    const s = await startServer(core, { port: 0, uiDir: ui });
    expect((await fetch(`http://127.0.0.1:${s.port}/app.js`)).status).toBe(500);
    const page = await fetch(`http://127.0.0.1:${s.port}/`);
    expect([page.status, page.headers.get('content-type'), await page.text()]).toEqual([200, 'text/html; charset=utf-8', '<p>hi</p>']);
    await s.close();
  });

  it('an editor sends what it opened with, and is told when that changed', async () => {
    const put = (path: string, b: object) => api(path, { method: 'PUT', body: JSON.stringify(b) });
    const section = '/api/playbooks/release/sections/rule';
    core.addRule({ domain: 'release', type: 'rule', text: 'Tag every release', scope: 'global' });
    const { id } = core.store.list('release')[0]!;
    core.addRule({ domain: 'release', type: 'rule', text: 'Added meanwhile', scope: 'global' });
    const rules = [{ id, text: 'Tag each release', scope: 'global' }];
    expect((await put(section, { rules, seen: [id], was: { [id]: 'Something else' } })).status).toBe(409);
    expect((await put(section, { rules, seen: [id], was: { [id]: 'Tag every release' } })).status).toBe(200);
    expect(core.store.list('release').map((r) => r.text).sort()).toEqual(['Added meanwhile', 'Tag each release']);
    expect((await put(section, { rules, seen: 'x' })).status).toBe(400);
    expect((await put(section, { rules, was: [] })).status).toBe(400);
    const r = await put('/api/playbooks/release', { markdown: '# x\n', was: 'not what is there' });
    expect([r.status, (await r.json()).error]).toEqual([409, expect.stringContaining('changed since you opened it')]);
    expect(core.store.list('release')).toHaveLength(2);
  });

  it('a suggestion decided elsewhere is 409, and an undo says how many rules it held back', async () => {
    const decide = () => api('/api/candidates/c1', { method: 'POST', body: '{"kind":"accept"}' });
    expect((await decide()).status).toBe(200);
    const again = await decide();
    expect([again.status, (await again.json()).error]).toEqual([409, 'already decided']);
    mkdirSync(join(root, 'claude'), { recursive: true });
    const { applyId } = await (await api('/api/apply', { method: 'POST', body: '{}' })).json();
    expect(await (await api(`/api/apply/${applyId}/undo`, { method: 'POST' })).json()).toEqual({ ok: true, skipped: [], held: 0 });
  });
});
