// End to end: the built `jlm` in a fresh home with made-up rules, the way someone uses it. Apply, a partial undo
// (a later apply wrote the same file), the full undo once that is undone, the same through the running service, learn
// with no agent, and uninstall keeping your own text. No agent CLI or gh is on PATH: nothing leaves the machine.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { openDb, PlaybookStore } from '@justlikeme/core';

const CLI = join(__dirname, '..', 'dist', 'jlm.mjs');
const MINE = 'My own notes.\n';

let root: string;
let home: string;
let project: string;
let env: Record<string, string>;
let daemon: ChildProcess | undefined;

function jlm(...args: string[]) {
  const r = spawnSync(process.execPath, [CLI, ...args], { env, encoding: 'utf8' });
  return { code: r.status, out: r.stdout, err: r.stderr, all: r.stdout + r.stderr };
}
const json = <T>(s: string): T => JSON.parse(s) as T;
const claudeMd = () => join(env.CLAUDE_CONFIG_DIR, 'CLAUDE.md');
const localMd = () => join(project, 'CLAUDE.local.md');
const read = (p: string) => (existsSync(p) ? readFileSync(p, 'utf8') : null);

/** Writes made-up data into the scratch JLM_HOME, as learning and the Inbox would have. */
function seed(fill: (db: ReturnType<typeof openDb>, store: PlaybookStore, now: string) => void) {
  const prev = process.env.JLM_HOME;
  process.env.JLM_HOME = env.JLM_HOME;
  try {
    const db = openDb(join(env.JLM_HOME, 'jlm.db'));
    fill(db, new PlaybookStore(db, join(env.JLM_HOME, 'playbooks')), new Date().toISOString());
    db.close();
  } finally {
    if (prev === undefined) delete process.env.JLM_HOME;
    else process.env.JLM_HOME = prev;
  }
}

function quote(db: ReturnType<typeof openDb>, id: string, text: string, now: string, distilled = true) {
  db.prepare('INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, distilled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'prompt', text, project, now, `demo:${id}`, 's1', null, now, distilled ? now : null);
  return id;
}

/** Set up and onboarded: a session in the project (so rules may be written there), a global and a project rule. */
function seedRules() {
  seed((db, store, now) => {
    db.prepare('INSERT INTO sessions (id, agent, file, project, started_at, ended_at, title) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run('s1', 'claude-code', join(root, 's1.jsonl'), project, now, now, 'Orders');
    store.upsert({ id: 'r1', domain: 'workstyle', type: 'rule', scope: 'global', text: 'Ask before deleting files you did not create.', evidenceIds: [quote(db, 'e1', 'ask before you delete things', now)], confidence: 0.9, updatedAt: now });
    store.upsert({ id: 'r2', domain: 'testing-backend', type: 'environment', scope: `project:${project}`, text: 'Integration tests use the docker compose Postgres.', evidenceIds: [quote(db, 'e2', 'use the compose postgres', now)], confidence: 0.8, updatedAt: now });
    db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('onboarded', '1')").run();
  });
}

const addRule3 = () =>
  seed((db, store, now) => {
    store.upsert({ id: 'r3', domain: 'release', type: 'rule', scope: 'global', text: 'Release notes thank whoever reported the problem.', evidenceIds: [quote(db, 'e3', 'thank the reporter', now)], confidence: 0.8, updatedAt: now });
  });

async function startDaemon() {
  daemon = spawn(process.execPath, [CLI, 'daemon'], { env, stdio: 'ignore' });
  const info = join(env.JLM_HOME, 'daemon.json');
  for (let i = 0; i < 150 && !existsSync(info); i++) await new Promise((r) => setTimeout(r, 100));
  expect(existsSync(info)).toBe(true);
}

/** Async, so the test process keeps serving nothing while the CLI talks to the daemon it spawned. */
function jlmAsync(...args: string[]): Promise<{ code: number | null; out: string; err: string; all: string }> {
  return new Promise((resolve) => {
    const c = spawn(process.execPath, [CLI, ...args], { env });
    let out = '';
    let err = '';
    c.stdout.on('data', (b) => (out += b));
    c.stderr.on('data', (b) => (err += b));
    c.on('close', (code) => resolve({ code, out, err, all: out + err }));
  });
}

beforeEach(() => {
  // Long paths, as agents record them (Windows temp is an 8.3 short name).
  root = realpathSync.native(mkdtempSync(join(tmpdir(), 'jlm-e2e-')));
  home = join(root, 'home');
  project = join(home, 'code', 'orders-api');
  mkdirSync(project, { recursive: true });
  mkdirSync(join(home, '.claude'));
  expect(spawnSync('git', ['init', '-q'], { cwd: project }).status).toBe(0);
  const bin = join(root, 'bin'); // empty: no agent, no gh
  mkdirSync(bin);
  env = {
    PATH: bin,
    HOME: home,
    USERPROFILE: home,
    APPDATA: join(home, 'AppData', 'Roaming'),
    LOCALAPPDATA: join(home, 'AppData', 'Local'),
    JLM_HOME: join(root, 'jlm'),
    CLAUDE_CONFIG_DIR: join(home, '.claude'),
    CODEX_HOME: join(home, '.codex'),
    GEMINI_CLI_HOME: join(root, 'gemini'),
    COPILOT_HOME: join(root, 'copilot'),
    XDG_CONFIG_HOME: join(root, 'xdg'),
    XDG_DATA_HOME: join(root, 'data'),
    ...(process.env.SystemRoot ? { SystemRoot: process.env.SystemRoot } : {}),
  };
  writeFileSync(claudeMd(), MINE);
});

afterEach(async () => {
  if (daemon && daemon.exitCode === null && daemon.signalCode === null) {
    const gone = new Promise((r) => daemon!.once('exit', r));
    daemon.kill();
    await gone;
  }
  daemon = undefined;
  rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

describe('jlm end to end', () => {
  it('apply, a partial undo while a later apply holds the file, then a full undo back to your own text', { timeout: 60_000 }, () => {
    seedRules();
    expect(jlm('status').out).toMatch(/Rules +2 \(\d+ not applied yet: jlm apply\)/);

    const dry = jlm('apply', '--dry-run');
    expect(dry.code).toBe(0);
    expect(dry.out).toContain('Ask before deleting files you did not create.');
    expect(dry.out).toContain('Integration tests use the docker compose Postgres.');
    expect(read(claudeMd())).toBe(MINE);
    expect(existsSync(localMd())).toBe(false);

    const a1 = jlm('apply', '--json');
    expect(a1.code).toBe(0);
    const id1 = json<{ applyId: string; failed: unknown[] }>(a1.out).applyId;
    expect(id1).toBeTruthy();
    expect(read(claudeMd())).toContain(MINE);
    expect(read(claudeMd())).toContain('<!-- justlikeme:start -->');
    expect(read(localMd())).toContain('docker compose Postgres');
    expect(read(join(project, '.git', 'info', 'exclude'))).toContain('CLAUDE.local.md');

    addRule3();
    const id2 = json<{ applyId: string }>(jlm('apply', '--json').out).applyId;
    expect(read(claudeMd())).toContain('thank whoever reported');

    // Apply 2 rewrote CLAUDE.md: undoing 1 leaves it, says so, and exits 1. The project file is undone.
    const partial = jlm('undo', id1);
    expect(partial.code).toBe(1);
    expect(partial.out).toMatch(/except 1 file changed since, or that cannot be read or written now \(undo any later apply first/);
    expect(partial.out).toContain('CLAUDE.md');
    expect(read(claudeMd())).toContain('thank whoever reported');
    expect(existsSync(localMd())).toBe(false);

    const u2 = jlm('undo', id2, '--json');
    expect(u2.code).toBe(0);
    expect(json(u2.out)).toEqual({ ok: true, skipped: [], held: 0 });
    expect(read(claudeMd())).not.toContain('thank whoever reported');

    // Now nothing later holds CLAUDE.md: undo 1 finishes, back to exactly what was there.
    expect(jlm('undo', id1).code).toBe(0);
    expect(read(claudeMd())).toBe(MINE);

    const again = jlm('undo', id1);
    expect(again.code).toBe(1);
    expect(again.err).toMatch(/already undone/);
    const unknown = jlm('undo', 'no-such-apply');
    expect(unknown.code).toBe(1);
    expect(unknown.err).toMatch(/unknown apply no-such-apply/);
  });

  it('status counts what is not applied with a project in a folder macOS guards, too', { timeout: 60_000 }, () => {
    project = join(home, 'Desktop', 'orders-api');
    mkdirSync(project, { recursive: true });
    expect(spawnSync('git', ['init', '-q'], { cwd: project }).status).toBe(0);
    seedRules();
    expect(jlm('status').out).toMatch(/Rules +2 \(\d+ not applied yet: jlm apply\)/);
  });

  it('apply and undo through the running service answer the same way', { timeout: 60_000 }, async () => {
    seedRules();
    await startDaemon();
    expect((await jlmAsync('status')).out).toMatch(/Service +running on port \d+/);

    const a = await jlmAsync('apply', '--json');
    expect(a.code).toBe(0);
    const id = json<{ applyId: string }>(a.out).applyId; // the notice about this shell's settings is on stderr
    expect(read(claudeMd())).toContain('Ask before deleting files');

    expect((await jlmAsync('undo', id)).code).toBe(0);
    expect(read(claudeMd())).toBe(MINE);
    const again = await jlmAsync('undo', id);
    expect(again.code).toBe(1);
    expect(again.all).toMatch(/already undone/);
    const unknown = await jlmAsync('undo', 'no-such-apply');
    expect(unknown.code).toBe(1);
    expect(unknown.all).toMatch(/unknown apply/);
  });

  it('learn says what to do: before setup, without gh, and without an agent', { timeout: 60_000 }, () => {
    const early = jlm('learn');
    expect(early.code).toBe(0);
    expect(early.out).toBe('Read 0 new sessions\nNothing was learned yet: finish setup in the app first (jlm ui)\n');

    seedRules(); // onboarded, nothing new to learn: no agent needed
    const quiet = jlm('learn');
    expect(quiet.code).toBe(0);
    expect(quiet.out).toMatch(/GitHub CLI not installed, so review comments were not read/);
    expect(quiet.all).not.toMatch(/ENOENT/);

    seed((db, _s, now) => void quote(db, 'e9', 'run the tests before you say done', now, false));
    const failed = jlm('learn');
    expect(failed.code).toBe(1);
    expect(failed.out).toBe('');
    expect(failed.err).toMatch(/^jlm: learning failed: claude is not installed\n.*jlm doctor shows how/);
    expect(failed.all).not.toMatch(/not-installed:/);
  });

  it('a mistyped option or argument stops the command before it does anything', { timeout: 60_000 }, () => {
    seedRules();
    const typo = jlm('apply', '--dryrun');
    expect(typo.code).toBe(2);
    expect(typo.err).toContain('apply has no option --dryrun (did you mean --dry-run?)');
    expect(read(claudeMd())).toBe(MINE);
    expect(jlm('apply').code).toBe(0);
    expect(jlm('uninstall', '--keepdata').err).toContain('did you mean --keep-data?');
    expect(existsSync(join(env.JLM_HOME, 'jlm.db'))).toBe(true);
    expect(read(claudeMd())).toContain('justlikeme:start');
    // Nobody to ask here: it needs --yes.
    const bare = jlm('uninstall');
    expect(bare.code).toBe(2);
    expect(bare.err).toContain('add --yes');
    expect(existsSync(join(env.JLM_HOME, 'jlm.db'))).toBe(true);
    expect(jlm('undo', 'a', 'b').code).toBe(2);
    expect(jlm('status', '--json=1').code).toBe(2);
    expect(jlm('statsu').err).toContain('did you mean status?');
  });

  it('with --json a failure is JSON too', { timeout: 60_000 }, () => {
    const unknown = jlm('undo', 'nope', '--json');
    expect(unknown.code).toBe(1);
    expect(json(unknown.out)).toEqual({ error: 'unknown apply nope' });
    expect(unknown.err).toBe('');
    const typo = jlm('apply', '--dryrun', '--json');
    expect(typo.code).toBe(2);
    expect(json<{ error: string }>(typo.out).error).toContain('--dry-run');
  });

  it('undo without an id lists the applies there are', { timeout: 60_000 }, () => {
    expect(jlm('undo').err).toContain('nothing was applied yet');
    seedRules();
    const { applyId } = json<{ applyId: string }>(jlm('apply', '--json').out);
    const r = jlm('undo');
    expect(r.code).toBe(2);
    expect(r.err).toContain(applyId);
    expect(read(claudeMd())).toContain('justlikeme:start');
  });

  it('the dry run shows each change with a few lines around it, and says how to write it', { timeout: 60_000 }, () => {
    writeFileSync(claudeMd(), Array.from({ length: 40 }, (_, i) => `Note ${i + 1}`).join('\n') + '\n');
    seedRules();
    const { out } = jlm('apply', '--dry-run');
    expect(out).toContain('CLAUDE.md (rules section) +');
    expect(out).toContain('… 37 unchanged lines');
    expect(out).not.toContain('Note 37\n');
    expect(out).toMatch(/\d+ files would change\. Nothing was written: run jlm apply to write them\.\n$/);
    expect(out).not.toContain('\x1b['); // no colors outside a terminal
  });

  it('status says a killed service is not running, and never prints its token', { timeout: 60_000 }, async () => {
    seedRules();
    await startDaemon();
    const { token } = json<{ token: string }>(read(join(env.JLM_HOME, 'daemon.json'))!);
    const s = await jlmAsync('status', '--json');
    expect(json<{ daemon: object }>(s.out).daemon).toEqual({ pid: daemon!.pid, port: expect.any(Number) });
    expect(s.all).not.toContain(token);
    expect((await jlmAsync('daemon')).err).toMatch(/already running on port \d+/);
    // Alive but stuck: neither running nor gone.
    if (process.platform !== 'win32') {
      daemon!.kill('SIGSTOP');
      expect(jlm('status').out).toContain(`not answering (pid ${daemon!.pid})`);
    }
    const gone = new Promise((r) => daemon!.once('exit', r));
    daemon!.kill('SIGKILL');
    await gone;
    expect(jlm('status').out).toMatch(/Service +not running/);
  });

  it.skipIf(process.platform === 'win32')('learn through an agent says what it found', { timeout: 60_000 }, () => {
    seedRules();
    seed((db, _s, now) => void quote(db, 'e9', 'never push to main without asking me first', now, false));
    const answer = JSON.stringify({ structured_output: { candidates: [{ domain: 'workstyle', type: 'redline', scope: 'global', text: 'Never push to main without asking first.', evidenceIds: ['e9'] }] } });
    writeFileSync(join(env.PATH, 'claude'), `#!/bin/sh\ncase "$1" in --version) echo "2.1.330 (Claude Code)";; auth) echo '{"loggedIn":true}';; *) /bin/cat >/dev/null; echo '${answer}';; esac\n`, { mode: 0o755 });
    const r = jlm('learn');
    expect(r.all).toContain('1 new suggestion\n');
    expect(r.code).toBe(0);
    expect(r.out).toContain('waiting for you: jlm review');
    expect(r.out).not.toMatch(/distill|candidates/);
    expect(jlm('status').out).toMatch(/Inbox +1 suggestion to review/);
  });

  it('uninstall takes out what apply wrote and keeps your own text, before and after its section', { timeout: 60_000 }, () => {
    seedRules();
    expect(jlm('apply').code).toBe(0);
    writeFileSync(claudeMd(), `${read(claudeMd())}\nMine, added later.\n`);

    const keep = jlm('uninstall', '--yes', '--keep-data');
    expect(keep.code).toBe(0);
    const left = read(claudeMd())!;
    expect(left).not.toContain('justlikeme:start');
    expect(left).toContain('My own notes.');
    expect(left).toContain('Mine, added later.');
    expect(existsSync(localMd())).toBe(false);
    expect(read(join(project, '.git', 'info', 'exclude')) ?? '').not.toContain('CLAUDE.local.md');
    expect(existsSync(env.JLM_HOME)).toBe(true);

    expect(jlm('uninstall', '--yes').code).toBe(0);
    expect(existsSync(env.JLM_HOME)).toBe(false);
  });
});
