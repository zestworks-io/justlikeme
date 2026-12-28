import { describe, it, expect } from 'vitest';
import { openDb } from '../src/db.js';
import { listSessions, sessionsByAgent } from '../src/sessions.js';

describe('sessions: filter by several agents', () => {
  it('takes a comma-separated list of agents', () => {
    const db = openDb(':memory:');
    const add = (id: string, agent: string) => db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, agent, `/f/${id}`, '/p', '2026-11-20', '2026-11-20');
    add('a', 'claude-code');
    add('b', 'copilot');
    add('c', 'codex');
    const ids = (agent?: string) => listSessions(db, { agent }).sessions.map((s) => s.id).sort();
    expect(ids('claude-code,copilot')).toEqual(['a', 'b']);
    expect(ids('codex')).toEqual(['c']);
    expect(ids('')).toEqual(['a', 'b', 'c']);
  });
});

describe('sessions: filter by several projects', () => {
  it('takes a list of projects (paths may hold commas)', () => {
    const db = openDb(':memory:');
    const add = (id: string, project: string) => db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'codex', `/f/${id}`, project, '2026-11-20', '2026-11-20');
    add('a', '/w/app');
    add('b', '/w/a,b');
    add('c', '/w/site');
    const ids = (project?: string | string[]) => listSessions(db, { project }).sessions.map((s) => s.id).sort();
    expect(ids(['/w/app', '/w/a,b'])).toEqual(['a', 'b']);
    expect(ids('/w/site')).toEqual(['c']);
    expect(ids([])).toEqual(['a', 'b', 'c']);
  });
});

describe('sessions: projects grouped by repository', () => {
  it('a subfolder joins its repo, a moved (gone) folder joins the project of the same name, others stay apart', async () => {
    const { mkdtempSync, mkdirSync, realpathSync, rmSync } = await import('node:fs');
    const { tmpdir } = await import('node:os');
    const { basename, join } = await import('node:path');
    const { execFileSync } = await import('node:child_process');
    const { clearProjectCache } = await import('../src/projects.js');
    clearProjectCache();
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-groups-'))); // long names on Windows, as git gives
    const keepic = join(root, 'work', 'keepic');
    mkdirSync(join(keepic, 'docs'), { recursive: true });
    execFileSync('git', ['init', '-q'], { cwd: keepic });
    const other = join(root, 'other', 'api');
    mkdirSync(other, { recursive: true });
    const db = openDb(':memory:');
    let n = 0;
    const add = (project: string, at: string) => db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(`s${n++}`, 'codex', `/f/${n}`, project, at, at);
    add(keepic, '2026-11-20');
    add(join(keepic, 'docs'), '2026-11-19');
    add(join(root, 'Keepic'), '2026-10-01'); // moved away, now gone
    add(join(root, 'old', 'keepic', 'keepic'), '2026-09-01'); // gone too
    add(other, '2026-11-18');
    add(join(root, 'gone', 'littlecircle'), '2026-08-01');
    add(join(root, 'littlecircle'), '2026-08-02');
    const page = listSessions(db);
    const byName = new Map(page.projects.map((p) => [basename(p.project), p]));
    expect(page.projects).toHaveLength(3);
    expect(byName.get('keepic')).toMatchObject({ project: keepic, sessions: 4 });
    expect(byName.get('keepic')!.paths.sort()).toEqual([join(root, 'Keepic'), join(root, 'old', 'keepic', 'keepic'), keepic, join(keepic, 'docs')].sort());
    expect(byName.get('api')).toMatchObject({ sessions: 1, paths: [other] });
    // Two gone folders of one name: one entry, shown at the newer one.
    expect(byName.get('littlecircle')).toMatchObject({ project: join(root, 'littlecircle'), sessions: 2 });
    rmSync(root, { recursive: true, force: true });
  });
});

describe('sessions: nothing to show', () => {
  it('a session with no words saved and outside the learning window is not listed, nor its project or agent', () => {
    const db = openDb(':memory:');
    const add = (id: string, project: string, agent: string, at: string) => db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at) VALUES (?, ?, ?, ?, ?, ?)').run(id, agent, `/f/${id}`, project, at, at);
    add('old-empty', '/w/ancient', 'gemini', '2025-01-01T00:00:00Z');
    add('old-words', '/w/kept', 'codex', '2025-01-01T00:00:00Z');
    db.prepare("INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, created_at) VALUES ('e1', 'prompt', 'keep notes short', '/w/kept', '2025-01-01', 'r', 'old-words', 'x')").run();
    add('recent-empty', '/w/new', 'claude-code', '2026-11-28T00:00:00Z');
    const page = listSessions(db, { since: '2026-10-30T00:00:00Z' });
    expect(page.sessions.map((s) => s.id).sort()).toEqual(['old-words', 'recent-empty']);
    expect(page.total).toBe(2);
    expect(page.projects.map((p) => p.project).sort()).toEqual(['/w/kept', '/w/new']);
    expect(page.agents).toEqual(['claude-code', 'codex']);
    // The Agents page counts the same ones.
    const byAgent = sessionsByAgent(db, '2026-10-30T00:00:00Z');
    expect(byAgent.map((a) => [a.agent, a.n]).sort()).toEqual([['claude-code', 1], ['codex', 1]]);
    // Without a window, everything read is listed (as before).
    expect(listSessions(db).total).toBe(3);
  });
});
