import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { request } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface, emitKeypressEvents } from 'node:readline';
import {
  AGENTS, Core, LEARNERS, PlaybookStore, alive, detectAgents, getSetting, installQuitHandlers, latestVersion, listApplies, loadConfig, openDb, readDaemonInfo, runningDaemon, startDaemon, uninstall,
  type ApplyChange, type RunRecord,
  jlmHome,
} from '@justlikeme/core';
import { parse, UsageError } from './args.js';
import { bold, describeChange, describeUninstall, dim, green, learnSummary, plural, reasonWords, red, yellow } from './format.js';
import { decideOne, decisions, describeList, interactive, VERBS, type Inbox, type Listing, type Prompt, type Suggestion, type Verb } from './review.js';
import { describePart, startBackground, upgrade } from './upgrade.js';

/** Set by build.mjs from package.json. */
declare const JLM_VERSION: string;

/** The running jlm.mjs, links resolved. */
const SELF = fileURLToPath(import.meta.url);

const USAGE = `Usage: jlm <command> [options]

Learn and apply:
  ui                  Open the app in your browser (starts the background service if needed)
  learn               Read new sessions and learn from them now, through your agent
  review              Go through the suggestions waiting for you: accept, edit, not now or reject,
                      one key each
  review list         List them, with their ids
  review accept|skip|reject <id>
                      Decide one (skip is "Not now": it comes back if you keep saying it)
  apply [--dry-run]   Write accepted rules for your agents; --dry-run only shows the changes
  undo <applyId>      Put back the files an apply changed (without an id: lists recent applies)

Check:
  status              What was learned, what waits for you, and whether the service runs
  doctor              Check your agents and the GitHub CLI, and how to fix what is missing

Manage:
  daemon              Run the background service in this terminal
  upgrade [--check]   Upgrade jlm and its web UI, and the desktop app if it is open, to the newest
                      version; --check only looks
  uninstall [--keep-data] [--yes]
                      Remove everything JustLikeMe wrote for your agents and delete its data
                      (--keep-data keeps it; --yes skips the question, and is needed in scripts)

Options:
  --json              Machine-readable output (every command but daemon)
  -h, --help          Show this help
  -v, --version       Show the version
`;

function print(v: unknown, json: boolean): void {
  process.stdout.write(`${json ? JSON.stringify(v, null, 2) : String(v)}\n`);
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

/** Settings of the agents' folders (paths.ts) that a running service does not take from this shell. JLM_HOME is how it was found. */
const AGENT_ENV = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME'] as const;

function localCore(): Core {
  const db = openDb();
  return new Core({ db, store: new PlaybookStore(db), config: loadConfig() });
}

/** The Inbox through the running service (it owns the database while it runs, and tells the app), or here. */
async function openInbox(): Promise<Inbox> {
  const daemon = await runningDaemon();
  if (daemon)
    return {
      list: () => viaDaemon<Listing>(daemon, '/api/candidates', 'GET'),
      context: async () => contextOf(await viaDaemon<StatusLike>(daemon, '/api/status', 'GET')),
      decide: async (id, action) => void (await viaDaemon(daemon, `/api/candidates/${encodeURIComponent(id)}`, 'POST', action)),
    };
  const core = localCore();
  const slim = ({ evidenceIds, ...c }: Omit<Suggestion, 'evidenceCount'> & { evidenceIds: string[] }): Suggestion => ({ ...c, evidenceCount: evidenceIds.length });
  return {
    list: async () => {
      const { pending, waiting, conflicts } = core.candidates({ quotes: true });
      return { pending: pending.map(slim), waiting: waiting.map(slim), conflicts: conflicts as [string, string][] };
    },
    context: async () => contextOf(await core.status()),
    decide: async (id, action) => void core.review(id, action as never),
  };
}

type StatusLike = { playbooks: { id: string; title: string }[]; counts: { covered?: number; waiting?: number; playbooks?: number; notFollowed?: number } };
const contextOf = (s: StatusLike) => ({
  titles: new Map(s.playbooks.map((p) => [p.id, p.title])),
  elsewhere: { covered: s.counts.covered ?? 0, waiting: s.counts.waiting ?? 0, playbooks: s.counts.playbooks ?? 0, notFollowed: s.counts.notFollowed ?? 0 },
});

/** The terminal for the interactive review: single keys in raw mode, and a line editor for edits. */
function terminalPrompt(): Prompt {
  const input = process.stdin;
  emitKeypressEvents(input);
  return {
    out: (text) => void process.stdout.write(`${text}\n`),
    key: (keys) =>
      new Promise((resolve) => {
        input.setRawMode(true);
        input.resume();
        const onKey = (str: string | undefined, k: { name?: string; ctrl?: boolean } | undefined) => {
          const quit = k?.name === 'escape' || (k?.ctrl && (k.name === 'c' || k.name === 'd'));
          const c = (str ?? '').toLowerCase();
          if (!quit && !(c.length === 1 && keys.includes(c))) return;
          input.off('keypress', onKey);
          input.setRawMode(false);
          input.pause();
          resolve(quit ? 'q' : c);
        };
        input.on('keypress', onKey);
      }),
    line: (question, initial) =>
      new Promise((resolve) => {
        const rl = createInterface({ input, output: process.stdout });
        let answer: string | null = null;
        rl.once('close', () => {
          input.pause();
          resolve(answer?.trim() ? answer.trim() : null);
        });
        // Without a listener, Ctrl-C would only pause the line and leave the review waiting.
        rl.once('SIGINT', () => rl.close());
        rl.question(question, (a) => {
          answer = a;
          rl.close();
        });
        rl.write(initial);
      }),
  };
}

/** Opens a link in the browser; false when there is nothing to open it with (a server, a container). */
function openUrl(url: string): Promise<boolean> {
  const [cmd, args] = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
  return new Promise((resolve) => {
    const child = spawn(cmd as string, args as string[], { detached: true, stdio: 'ignore' });
    child.once('error', () => resolve(false));
    child.once('spawn', () => resolve(true));
    child.unref();
  });
}

/** Asks in the terminal; anything but yes (Enter, Ctrl-C, Ctrl-D too) is no. */
function confirm(question: string): Promise<boolean> {
  const rl = createInterface({ input: process.stdin, output: process.stderr });
  return new Promise((resolve) => {
    rl.once('close', () => resolve(false));
    rl.question(`${question} [y/N] `, (a) => {
      resolve(/^y(es)?$/i.test(a.trim()));
      rl.close();
    });
  });
}

/** Whether setup was finished in the app. Never makes the data folder: before the first start there is none. */
function isSetUp(): boolean {
  if (!existsSync(join(jlmHome(), 'jlm.db'))) return false;
  const db = openDb();
  try {
    return getSetting(db, 'onboarded') === '1';
  } finally {
    db.close();
  }
}

/** Uninstalling under a running service would not last: it applies again, and keeps its data folder open. */
async function refuseWhileRunning(): Promise<void> {
  // One too busy to answer in time still has its process.
  const daemon = (await runningDaemon()) ?? readDaemonInfo();
  if (daemon && alive(daemon.pid))
    throw new Error(
      `JustLikeMe is running (pid ${daemon.pid}, port ${daemon.port}): quit the app or stop \`jlm daemon\` first, then run \`jlm uninstall\` again` +
        ` (if it is not running, delete ${join(jlmHome(), 'daemon.json')})`,
    );
}

/** Label and value lines, values aligned. */
const table = (rows: [string, string][]) => rows.map(([k, v]) => `${dim(k.padEnd(Math.max(...rows.map(([x]) => x.length))))}  ${v}`).join('\n');

function uiDir(): string | undefined {
  const here = dirname(SELF);
  for (const p of [join(here, 'ui'), join(here, '..', '..', 'ui', 'dist')]) if (existsSync(join(p, 'index.html'))) return p;
  return undefined;
}

async function main(argv: string[]): Promise<number> {
  const { command, args, has, help, version } = parse(argv);
  const json = has('json');
  if (version) return print(JLM_VERSION, false), 0;
  if (help || !command) {
    process.stdout.write(USAGE);
    return help ? 0 : 2;
  }

  switch (command) {
    case 'daemon': {
      const d = await startDaemon({ uiDir: uiDir(), version: JLM_VERSION, by: process.env.JLM_BACKGROUND ? 'background' : 'terminal' });
      process.stderr.write(`JustLikeMe service on http://127.0.0.1:${d.port} (Ctrl-C stops it)\n`);
      // Ctrl-C stops gracefully; a second Ctrl-C exits at once.
      installQuitHandlers(d);
      await new Promise(() => {});
      return 0;
    }
    case 'ui': {
      const info = (await runningDaemon()) ?? (await startBackground(SELF));
      const url = `http://127.0.0.1:${info.port}/#token=${info.token}`;
      const opened = await openUrl(url);
      print(json ? { url, opened } : opened ? `Opened JustLikeMe in your browser: ${url}` : `No browser could be opened here. Open this link yourself: ${url}`, json);
      return 0;
    }
    case 'doctor': {
      const d = await detectAgents();
      const ready = (k: (typeof LEARNERS)[number]) => d[k].installed && !d[k].noCli && d[k].loggedIn !== false;
      // Fine when learning can run: one of the agents that learn is installed and signed in.
      const code = LEARNERS.some(ready) ? 0 : 1;
      if (json) return print(d, true), code;
      const name = (k: string) => (k === 'gh' ? 'GitHub CLI' : (AGENTS.find((a) => a.key === k)?.name ?? k));
      const width = Math.max(...Object.keys(d).map((k) => name(k).length));
      for (const [k, s] of Object.entries(d)) {
        const [mark, state] = !s.installed ? [dim('–'), 'not installed'] : s.noCli ? [yellow('!'), 'used here, but its command is not found'] : s.loggedIn === false ? [red('✗'), 'not signed in'] : [green('✓'), s.version ?? 'installed'];
        print(`${mark} ${name(k).padEnd(width)}  ${state}${s.hint ? `  ${dim('→')}  ${s.hint}` : ''}`, false);
        for (const w of s.warnings ?? []) print(`  ${yellow('!')} ${w.message}\n    ${dim('→')}  ${w.hint}`, false);
      }
      const chosen = loadConfig().agent;
      print(
        `\n${
          code !== 0
            ? `Not ready: learning needs one of ${LEARNERS.map(name).join(', ')}, installed and signed in.`
            : !isSetUp()
              ? `Ready: learning can run through ${LEARNERS.filter(ready).map(name).join(' or ')}. Finish setup in the app: jlm ui`
              : ready(chosen)
                ? `Ready: learning runs through ${name(chosen)}.`
                : `Learning is set to run through ${name(chosen)}, which is not ready. Fix it above, or choose ${LEARNERS.filter(ready).map(name).join(' or ')} in Settings → Learning (jlm ui).`
        }`,
        false,
      );
      return code;
    }
    case 'status': {
      const s = await localCore().status();
      // A service that was killed leaves its file behind: only one that answers is running. Its token stays out of the output.
      const info = await runningDaemon();
      const daemon = info && { pid: info.pid, port: info.port };
      const stuck = info ? null : readDaemonInfo();
      if (json) return print({ ...s, daemon }, true), 0;
      const c = s.counts;
      print(
        table([
          ['Rules', `${c.rules}${c.unapplied ? ` (${c.unapplied} not applied yet: jlm apply)` : ''}`],
          ['Inbox', c.pending ? `${plural(c.pending, 'suggestion')} to review (jlm review)` : 'nothing to review'],
          ['Quotes', `${c.evidence} from your sessions`],
          ['Service', daemon ? `running on port ${daemon.port}` : stuck && alive(stuck.pid) ? `not answering (pid ${stuck.pid})` : 'not running'],
          ...(s.onboarded ? [] : [['Setup', 'not finished: jlm ui'] as [string, string]]),
        ]),
        false,
      );
      return 0;
    }
    case 'learn': {
      // The running service owns learning (one run at a time): hand it over; otherwise run the same job here.
      const daemon = await runningDaemon();
      let run: RunRecord;
      // It can take minutes: say so where someone is watching.
      if (!json && process.stderr.isTTY) process.stderr.write(dim('Reading new sessions and learning from them. This can take a few minutes…') + '\n');
      if (daemon) {
        const r = await callAndWait(daemon, '/api/jobs/learn/run');
        if (r.status !== 200) throw new Error(refusal((r.body as { error?: string }).error ?? `HTTP ${r.status}`));
        run = r.body as RunRecord;
      } else {
        const r = await localCore().scheduler.runNow('learn');
        if (!r.ok) throw new Error(refusal(r.reason));
        run = r.run;
      }
      if (json) print(run, true);
      else if (run.error) process.stderr.write(`jlm: ${learnFailure(run.error)}\n`);
      else print(learnSummary(run.output ?? ''), false);
      return run.status === 'failed' ? 1 : 0;
    }
    case 'review': {
      const [verb, id] = args;
      const inbox = await openInbox();
      if (verb && verb !== 'list') {
        if (!(VERBS as readonly string[]).includes(verb)) throw new UsageError(`review: unknown action ${verb} (list, accept, skip or reject)`);
        if (!id) throw new UsageError(`review ${verb} needs a suggestion id (jlm review list shows them)`);
        const c = await decideOne(inbox, verb as Verb, id);
        const done = { accept: 'Accepted', skip: 'Not now', reject: 'Rejected' }[verb as Verb];
        print(json ? { ok: true, id: c.id, decision: verb } : `${done}: ${c.text}${verb === 'accept' ? '\nIt reaches your agents when you apply: jlm apply' : ''}`, json);
        return 0;
      }
      if (id) throw new UsageError(`review: unexpected argument ${id}`);
      // Listed when asked, or when nobody is there to press keys (a pipe, a script, an agent).
      if (verb === 'list' || json || !process.stdin.isTTY || !process.stdout.isTTY) {
        const [l, { titles, elsewhere }] = await Promise.all([inbox.list(), inbox.context()]);
        const ds = decisions(l);
        if (json) return print({ decisions: ds, ...elsewhere }, true), 0;
        print(describeList(ds, titles, elsewhere), false);
        return 0;
      }
      await interactive(inbox, terminalPrompt());
      return 0;
    }
    case 'apply': {
      // While the service runs it does the apply (one at a time, its database); otherwise it is done here.
      const daemon = await runningDaemon();
      const envSet = daemon ? AGENT_ENV.filter((k) => process.env[k]) : [];
      if (envSet.length)
        process.stderr.write(`jlm: applying through the running JustLikeMe service, which uses its own settings: ${envSet.join(', ')} set here ${envSet.length === 1 ? 'is' : 'are'} not used\n`);
      if (has('dry-run')) {
        const changes = daemon ? await viaDaemon<ApplyChange[]>(daemon, '/api/apply/plan', 'GET') : await localCore().applyPlan();
        if (json) return print(changes, true), 0;
        const ok = changes.filter((c) => !c.error).length;
        if (changes.length) print(`${changes.map(describeChange).join('\n\n')}\n`, false);
        print(ok ? `${plural(ok, 'file')} would change. Nothing was written: run jlm apply to write ${ok === 1 ? 'it' : 'them'}.` : 'Nothing to apply.', false);
        return 0;
      }
      type Applied = { applyId: string; failed: { target: string; reason: string }[]; changed: number };
      // Both also record what reached the agents (rule health).
      const r = daemon ? await viaDaemon<Applied>(daemon, '/api/apply', 'POST', {}) : await localCore().apply();
      const skipped = r.failed.length ? `Skipped:\n${r.failed.map((f) => `  ${f.target}: ${reasonWords(f.reason)}`).join('\n')}` : '';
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
      print(json ? r : `Applied: ${plural(applied, 'file')} changed. Your agents read the rules from their next session.${skipped ? `\n${skipped}` : ''}\nUndo with: jlm undo ${r.applyId}`, json);
      return r.failed.length ? 1 : 0;
    }
    case 'undo': {
      const id = args[0];
      if (!id) {
        const recent = listApplies().slice(0, 10);
        if (json) return print({ error: 'undo needs an apply id', applies: recent }, true), 2;
        process.stderr.write(
          recent.length
            ? `Which apply? Run jlm undo <applyId>. Recent ones, newest first:\n${recent.map((a) => `  ${a.applyId}  ${new Date(a.at).toLocaleString()}  ${plural(a.entries, 'file')}${a.undoneAt ? '  (undone)' : ''}`).join('\n')}\n`
            : 'Usage: jlm undo <applyId> (nothing was applied yet)\n',
        );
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
            ? `Reverted ${id}, except ${plural(skipped.length, 'file')} changed since (undo any later apply first):\n${skipped.map((f) => `  ${f}`).join('\n')}`
            : `Reverted ${id}`,
        json,
      );
      return skipped.length ? 1 : 0;
    }
    case 'upgrade': {
      const say = (s: string) => void (!json && process.stderr.isTTY && process.stderr.write(`${dim(s)}\n`));
      const latest = await latestVersion();
      const parts = await upgrade({ file: SELF, current: JLM_VERSION, latest, check: has('check'), say });
      if (json) print({ latest, parts }, true);
      else {
        print(table(parts.map(describePart)), false);
        if (parts.some((p) => p.state === 'available')) print('\nRun jlm upgrade to install.', false);
      }
      return parts.some((p) => p.state === 'failed') ? 1 : 0;
    }
    case 'uninstall': {
      await refuseWhileRunning();
      const keepData = has('keep-data');
      // Never without a yes: from a script or an agent there is nobody to ask, so it must be said with --yes.
      if (!has('yes')) {
        if (json || !process.stdin.isTTY || !process.stderr.isTTY) throw new UsageError('uninstall asks first, and cannot here: add --yes to go ahead');
        const what = `This takes JustLikeMe's rules and skills out of your agents' files${keepData ? `. Your data in ${jlmHome()} stays.` : `\nand deletes your rules, playbooks and history in ${jlmHome()} (--keep-data keeps them).`}`;
        if (!(await confirm(`${bold('Uninstall JustLikeMe?')}\n${what}\nContinue?`))) {
          process.stderr.write('\nNothing was removed.\n');
          return 1;
        }
        // The question can stay open for long: the app may have been opened since.
        await refuseWhileRunning();
      }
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
      const r = uninstall({ planned, keepData });
      print(json ? r : describeUninstall(r), json);
      return 0;
    }
  }
}

// A reader that stops early (`jlm apply --dry-run | head`) is not an error.
process.stdout.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EPIPE') process.exit();
  throw e;
});

const argv = process.argv.slice(2);
main(argv).then(
  (code) => {
    process.exitCode = code;
  },
  (e: Error) => {
    const usage = e instanceof UsageError;
    // Asked for JSON, a failure is JSON too.
    if (argv.includes('--json')) print({ error: e.message }, true);
    else process.stderr.write(`jlm: ${e.message}\n${usage ? 'Run jlm --help for the commands and their options.\n' : ''}`);
    process.exitCode = usage ? 2 : 1;
  },
);
