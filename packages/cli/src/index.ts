import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  Core, LEARNERS, PlaybookStore, detectAgents, installQuitHandlers, loadConfig, openDb, readDaemonInfo, runningDaemon, startDaemon, uninstall,
  type ApplyChange, type RunRecord, type UninstallResult,
  jlmHome,
} from '@justlikeme/core';

const USAGE = `Usage: jlm <command> [options]

Commands:
  ui                  Start the background service if needed and open the app in your browser
  daemon              Run the background service in the foreground
  status              Show what was learned and whether the background service is running
  doctor              Check your agents (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity) and the GitHub CLI
  learn               Read new sessions and learn from them now (uses your agent, like Run now in the app)
  apply [--dry-run]   Write accepted rules into CLAUDE.md / AGENTS.md / skills
  undo <applyId>      Revert an apply
  uninstall [--keep-data]
                      Remove everything JustLikeMe wrote for your agents, stop it opening at login, and delete its
                      data (~/.justlikeme) unless --keep-data

Options:
  --json              Machine-readable output
  -h, --help          Show this help
`;

function print(v: unknown, json: boolean): void {
  process.stdout.write(json ? JSON.stringify(v, null, 2) + '\n' : (typeof v === 'string' ? v : JSON.stringify(v, null, 2)) + '\n');
}

/** Why learning would not run, in words (the scheduler's refusal codes). */
function refusal(reason: string): string {
  const words: Record<string, string> = {
    running: 'learning is already running',
    paused: 'learning is paused (Settings → Learning)',
  };
  return words[reason] ?? reason;
}

/** A failed learning run in words, with what to do: its error is "<code>: <message>". */
function learnFailure(error: string): string {
  const m = /^([a-z-]+): ([\s\S]*)$/.exec(error);
  const [code, message] = m ? [m[1], m[2]] : ['', error];
  const next: Record<string, string> = {
    'not-installed': 'Install it (jlm doctor shows how), or choose another agent in Settings → Learning (jlm ui).',
    'not-logged-in': 'Sign in to it (jlm doctor shows how), then run jlm learn again.',
    quota: 'Your agent hit its usage limit. Try again once it resets.',
    unavailable: 'Your agent could not be reached. Try again later.',
    budget: "This month's learning budget is used up: raise it in Settings → Learning (jlm ui), or wait for next month.",
  };
  return `learning failed: ${message}${next[code] ? `\n${next[code]}` : ''}`;
}

/**
 * Calls the running service and waits for its answer however long it takes: a learning run can outlast fetch's
 * five-minute header timeout, which would report a failure while learning goes on.
 */
function callAndWait(daemon: { port: number; token: string }, path: string, method: 'GET' | 'POST' = 'POST', json?: unknown): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const payload = json === undefined ? undefined : JSON.stringify(json);
    const headers: Record<string, string> = { 'x-jlm-token': daemon.token };
    if (payload !== undefined) Object.assign(headers, { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(payload)) });
    const req = request({ host: '127.0.0.1', port: daemon.port, path, method, headers }, (res) => {
      let text = '';
      res.setEncoding('utf8').on('data', (c: string) => (text += c)).on('end', () => {
        let body: unknown = {};
        try {
          body = JSON.parse(text);
        } catch {
          /* not JSON: the status says enough */
        }
        resolve({ status: res.statusCode ?? 0, body });
      });
    });
    req.on('error', reject).end(payload);
  });
}

/** The service's answer, or its error as an exception. */
async function viaDaemon<T>(daemon: { port: number; token: string }, path: string, method: 'GET' | 'POST' = 'POST', json?: unknown): Promise<T> {
  const r = await callAndWait(daemon, path, method, json);
  if (r.status !== 200) throw new Error((r.body as { error?: string }).error ?? `HTTP ${r.status}`);
  return r.body as T;
}

function describeUninstall(r: UninstallResult): string {
  const out: string[] = [];
  out.push(r.removed.length ? `Removed:\n${r.removed.map((x) => `  ${x.target} (${x.what})`).join('\n')}` : 'Nothing written for your agents was left to remove.');
  if (r.autostart.removed) out.push(`Turned off opening at login: removed ${r.autostart.removed}`);
  if (r.autostart.instructions) out.push(`Opening at login: ${r.autostart.instructions}`);
  if (r.data.deleted) out.push(`Deleted ${r.data.path}`);
  const left = [...r.left, { target: 'The JustLikeMe app, if installed', reason: 'move it to the Trash yourself' }];
  out.push(`Left behind:\n${left.map((x) => `  ${x.target}: ${x.reason}`).join('\n')}`);
  return out.join('\n\n');
}

/** Settings of the agents' and JustLikeMe's folders (paths.ts) that a running service does not take from this shell. */
const AGENT_ENV = ['JLM_HOME', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME'] as const;


function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function localCore(): Core {
  const db = openDb();
  return new Core({ db, store: new PlaybookStore(db), config: loadConfig() });
}

/** Minimal line diff: unchanged lines prefixed with a space, removed with -, added with +. */
function lineDiff(before: string | null, after: string): string {
  const a = (before ?? '').split('\n');
  const b = after.split('\n');
  const n = a.length;
  const m = b.length;
  const lcs: number[][] = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
  const out: string[] = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      out.push(' ' + a[i]);
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) out.push('-' + a[i++]);
    else out.push('+' + b[j++]);
  }
  while (i < n) out.push('-' + a[i++]);
  while (j < m) out.push('+' + b[j++]);
  return out.join('\n');
}

function describeChange(c: ApplyChange): string {
  const head = `=== ${c.target} (${c.kind})${c.error ? ` — SKIPPED: ${c.error}` : ''}`;
  if (c.error) return head;
  if (c.kind === 'skill-link' || c.kind === 'skill-copy') return `${head}\n  link → ${c.after}${c.before ? ` (replaces ${c.before.slice(0, 60)})` : ''}`;
  return `${head}\n--- before\n+++ after\n${lineDiff(c.before, c.after)}`;
}

function openUrl(url: string): void {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  spawn(cmd, args as string[], { detached: true, stdio: 'ignore' }).unref();
}

function uiDir(): string | undefined {
  const here = dirname(fileURLToPath(import.meta.url));
  for (const p of [join(here, 'ui'), join(here, '..', '..', 'ui', 'dist')]) if (existsSync(join(p, 'index.html'))) return p;
  return undefined;
}

async function ensureDaemon(): Promise<{ port: number; token: string }> {
  const running = await runningDaemon();
  if (running) return running;
  const child = spawn(process.execPath, [fileURLToPath(import.meta.url), 'daemon'], { detached: true, stdio: 'ignore', env: process.env });
  child.unref();
  for (let i = 0; i < 50; i++) {
    await new Promise((r) => setTimeout(r, 200));
    const info = await runningDaemon();
    if (info) return info;
  }
  throw new Error('the background service did not start; run `jlm daemon` to see why');
}

async function main(argv: string[]): Promise<number> {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    strict: false,
    options: {
      json: { type: 'boolean' }, 'dry-run': { type: 'boolean' }, 'keep-data': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  const json = !!values.json;
  const cmd = positionals[0];

  if (!cmd || values.help) {
    process.stdout.write(USAGE);
    return cmd || values.help ? 0 : 2;
  }

  switch (cmd) {
    case 'daemon': {
      const d = await startDaemon({ uiDir: uiDir() });
      process.stderr.write(`JustLikeMe service on http://127.0.0.1:${d.port}\n`);
      // Ctrl-C stops gracefully; a second Ctrl-C exits at once.
      installQuitHandlers(d);
      await new Promise(() => {});
      return 0;
    }
    case 'ui': {
      const info = await ensureDaemon();
      const url = `http://127.0.0.1:${info.port}/#token=${info.token}`;
      openUrl(url);
      print(json ? { url } : `Opened ${url}`, json);
      return 0;
    }
    case 'doctor': {
      const d = await detectAgents();
      if (json) print(d, true);
      else
        for (const [name, s] of Object.entries(d)) {
          print(`${s.installed && !s.noCli && s.loggedIn !== false ? '✓' : '✗'} ${name}${s.version ? ' ' + s.version : ''}${s.hint ? `  →  ${s.hint}` : ''}`, false);
          for (const w of s.warnings ?? []) print(`  ! ${w.message}\n    →  ${w.hint}`, false);
        }
      // Fine when learning can run: one of the agents that learn is installed and signed in.
      return LEARNERS.some((k) => d[k].installed && !d[k].noCli && d[k].loggedIn !== false) ? 0 : 1;
    }
    case 'status': {
      const core = localCore();
      const s = await core.status();
      const daemon = readDaemonInfo();
      print(json ? { ...s, daemon } : `evidence ${s.counts.evidence} · pending ${s.counts.pending} · rules ${s.counts.rules}\nservice: ${daemon ? `port ${daemon.port}` : 'not running'}`, json);
      return 0;
    }
    case 'learn': {
      // The running service owns learning (one run at a time): hand it over; otherwise run the same job here.
      const daemon = await runningDaemon();
      let run: RunRecord;
      if (daemon) {
        const r = await callAndWait(daemon, '/api/jobs/learn/run');
        if (r.status !== 200) throw new Error(refusal((r.body as { error?: string }).error ?? `HTTP ${r.status}`));
        run = r.body as RunRecord;
      } else {
        const r = await localCore().scheduler.runNow('learn');
        if (!r.ok) throw new Error(refusal(r.reason));
        run = r.run;
      }
      print(json ? run : run.error ? learnFailure(run.error) : (run.output ?? '').trim(), json);
      return run.status === 'failed' ? 1 : 0;
    }
    case 'apply': {
      // While the service runs it does the apply (one at a time, its database); otherwise it is done here.
      const daemon = await runningDaemon();
      const envSet = daemon ? AGENT_ENV.filter((k) => process.env[k]) : [];
      if (envSet.length)
        process.stderr.write(`jlm: applying through the running JustLikeMe service, which uses its own settings: ${envSet.join(', ')} set here are not used\n`);
      if (values['dry-run']) {
        const changes = daemon ? await viaDaemon<ApplyChange[]>(daemon, '/api/apply/plan', 'GET') : await localCore().applyPlan();
        print(json ? changes : changes.length ? changes.map(describeChange).join('\n\n') : 'Nothing to apply.', json);
        return 0;
      }
      type Applied = { applyId: string; failed: { target: string; reason: string }[]; changed: number };
      // Both also record what reached the agents (rule health).
      const r = daemon ? await viaDaemon<Applied>(daemon, '/api/apply', 'POST', {}) : await localCore().apply();
      const skipped = r.failed.length ? `Skipped:\n${r.failed.map((f) => `  ${f.target}: ${f.reason}`).join('\n')}` : '';
      // No apply made (only changes that cannot be written, or none): nothing to undo, and nothing failed now.
      if (!r.applyId) {
        if (json) print(r, true);
        else {
          print('Nothing to apply.', false);
          if (skipped) process.stderr.write(`jlm: warning: ${skipped}\n`);
        }
        return 0;
      }
      // Changes that could not be written count as skipped, not applied (the service counts every chosen change).
      const applied = Math.max(0, r.changed - r.failed.length);
      print(json ? r : `Applied ${applied} change(s) as ${r.applyId}${skipped ? `\n${skipped}` : ''}\nUndo with: jlm undo ${r.applyId}`, json);
      return r.failed.length ? 1 : 0;
    }
    case 'undo': {
      const id = positionals[1];
      if (!id) {
        process.stderr.write('Usage: jlm undo <applyId>\n');
        return 2;
      }
      const daemon = await runningDaemon();
      const { skipped = [] } = daemon
        ? await viaDaemon<{ skipped?: string[] }>(daemon, `/api/apply/${encodeURIComponent(id)}/undo`)
        : await localCore().undoApply(id);
      // Files a later apply wrote again, or that were edited since, stay as they are: undo the later apply first.
      print(
        json
          ? { ok: true, skipped }
          : skipped.length
            ? `Reverted ${id}, except ${skipped.length} file(s) changed since (undo any later apply first):\n${skipped.map((f) => `  ${f}`).join('\n')}`
            : `Reverted ${id}`,
        json,
      );
      return skipped.length ? 1 : 0;
    }
    case 'uninstall': {
      // A running service would apply again (and keeps its data folder open): it must be quit first. One too busy to
      // answer in time still has its process.
      const daemon = (await runningDaemon()) ?? readDaemonInfo();
      if (daemon && alive(daemon.pid))
        throw new Error(
          `JustLikeMe is running (pid ${daemon.pid}, port ${daemon.port}): quit the app or stop \`jlm daemon\` first, then run \`jlm uninstall\` again` +
            ` (if it is not running, delete ${join(jlmHome(), 'daemon.json')})`,
        );
      // The current plan finds targets of applies whose manifest is gone. Never made here: a database created now would
      // make a folder JLM_HOME points at look like JustLikeMe's.
      let planned: ApplyChange[] = [];
      if (existsSync(join(jlmHome(), 'jlm.db'))) {
        try {
          const db = openDb();
          try {
            planned = await new Core({ db, store: new PlaybookStore(db), config: loadConfig() }).applyPlan();
          } finally {
            db.close();
          }
        } catch (e) {
          process.stderr.write(`jlm: could not read the current rules (${(e as Error).message}); removing what the apply records list\n`);
        }
      }
      const r = uninstall({ planned, keepData: !!values['keep-data'] });
      print(json ? r : describeUninstall(r), json);
      return 0;
    }
    default:
      process.stderr.write(`Unknown command: ${cmd}\n\n${USAGE}`);
      return 2;
  }
}

main(process.argv.slice(2)).then(
  (code) => {
    if (code !== 0 || !['daemon'].includes(process.argv[2] ?? '')) process.exitCode = code;
  },
  (e) => {
    process.stderr.write(`jlm: ${(e as Error).message}\n`);
    process.exitCode = 1;
  },
);
