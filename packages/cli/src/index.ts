import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';
import {
  AGENTS, Core, LEARNERS, PlaybookStore, alive, detectAgents, getSetting, installQuitHandlers, latestVersion, listApplies, loadConfig, openDb, readDaemonInfo, runningDaemon, startDaemon, uninstall,
  type ApplyChange, type RunRecord,
  jlmHome,
} from '@justlikeme/core';
import { parse, UsageError } from './args.js';
import { HELP, USAGE } from './help.js';
import { TYPES, bold, describeChange, describeUninstall, dim, green, learnSummary, plural, reasonWords, red, scopeWords, yellow } from './format.js';
import { decideOne, describeList, interactive, listing, VERBS, type Verb } from './review.js';
import { addRule, browseRules, changeRule, changed, describeRules, repoAt, rulesFor, RULE_VERBS, type RuleVerb } from './rules.js';
import { callAndWait, connect, localCore, viaDaemon } from './service.js';
import { describeExport, describeImport, exportFiles, importFiles } from './transfer.js';
import { describeSettings, editSettings, get, set, setting, shown } from './settings.js';
import { interactive as canAsk, terminalPrompt } from './tty.js';
import { describePart, startBackground, upgrade } from './upgrade.js';

/** Set by build.mjs from package.json. */
declare const JLM_VERSION: string;

/** The running jlm.mjs, links resolved. */
const SELF = fileURLToPath(import.meta.url);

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

/** Settings of the agents' folders (paths.ts) that a running service does not take from this shell. JLM_HOME is how it was found. */
const AGENT_ENV = ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME'] as const;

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
  const { command, args, has, value, help, topic, version } = parse(argv);
  const json = has('json');
  if (version) return print(JLM_VERSION, false), 0;
  if (help || !command) {
    process.stdout.write(topic ? `${HELP[topic]}\n` : USAGE);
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
      // The words are checked before the data is opened: a mistake changes nothing, and makes no data folder.
      if (verb && verb !== 'list' && !(VERBS as readonly string[]).includes(verb)) throw new UsageError(`review: unknown action ${verb} (list, accept, skip or reject)`);
      if (verb && verb !== 'list' && !id) throw new UsageError(`review ${verb} needs a suggestion id (jlm review list shows them)`);
      if (verb === 'list' && id) throw new UsageError(`review: unexpected argument ${id}`);
      const svc = await connect();
      if (verb && verb !== 'list') {
        const c = await decideOne(svc, verb as Verb, id);
        const done = { accept: 'Accepted', skip: 'Not now', reject: 'Rejected' }[verb as Verb];
        print(json ? { ok: true, id: c.id, decision: verb } : `${done}: ${c.text}${verb === 'accept' ? '\nIt reaches your agents when you apply: jlm apply' : ''}`, json);
        return 0;
      }
      // Listed when asked, or when nobody is there to press keys (a pipe, a script, an agent).
      if (verb === 'list' || json || !canAsk()) {
        const { decisions, titles, elsewhere } = await listing(svc);
        if (json) return print({ decisions, ...elsewhere }, true), 0;
        print(describeList(decisions, titles, elsewhere), false);
        return 0;
      }
      await interactive(svc, terminalPrompt());
      return 0;
    }
    case 'rules': {
      const [verb, id] = args;
      if (verb && verb !== 'list' && !(RULE_VERBS as readonly string[]).includes(verb)) throw new UsageError(`rules: unknown action ${verb} (list, hold, send or delete)`);
      if (verb && verb !== 'list' && !id) throw new UsageError(`rules ${verb} needs a rule id (jlm rules list shows them)`);
      if (verb === 'list' && id) throw new UsageError(`rules: unexpected argument ${id}`);
      // Deleting asks first in a terminal; from a script or an agent it must be said with --yes.
      if (verb === 'delete' && !has('yes') && (json || !canAsk())) throw new UsageError('rules delete asks first, and cannot here: add --yes to go ahead');
      const svc = await connect();
      if (verb && verb !== 'list') {
        const ask = async (r: { text: string }) => has('yes') || (await confirm(`Delete "${r.text}"? Learning will not suggest it again.`));
        const { rule, done } = await changeRule(svc, verb as RuleVerb, id, ask);
        if (!done) return process.stderr.write('Nothing was deleted.\n'), 1;
        print(json ? { ok: true, id: rule.id, action: verb } : `${changed[verb as RuleVerb]}: ${rule.text}`, json);
        return 0;
      }
      const cwd = has('here') ? process.cwd() : undefined;
      if (verb === 'list' || json || !canAsk()) {
        const [books, status, repos] = await Promise.all([svc.playbooks(), svc.status(), cwd ? svc.repos() : []]);
        const shownBooks = rulesFor(books, cwd);
        if (json) return print({ playbooks: shownBooks.map(({ id: pid, title, rules }) => ({ id: pid, title, rules })) }, true), 0;
        print(describeRules(shownBooks, status, cwd ? (repoAt(repos, cwd) ?? null) : undefined), false);
        return 0;
      }
      await browseRules(svc, terminalPrompt(), cwd);
      return 0;
    }
    case 'add': {
      const svc = await connect();
      const io = json || !canAsk() ? null : terminalPrompt();
      const added = await addRule(svc, io, { text: args.join(' '), playbook: value('playbook'), type: value('type'), here: has('here'), cwd: process.cwd() });
      // Given up in a menu (q, Esc) or with no words typed: nothing to add, and nothing wrong with how it was typed.
      if (!added) return process.stderr.write('Nothing was added.\n'), 1;
      const { rule, playbook } = added;
      print(json ? rule : `Added to ${playbook}: ${rule.text} (${TYPES[rule.type] ?? rule.type}, ${scopeWords(rule.scope).toLowerCase()})\nIt reaches your agents when you apply: jlm apply`, json);
      return 0;
    }
    case 'config': {
      const [verb, key, raw] = args;
      if (verb && !['list', 'get', 'set'].includes(verb)) throw new UsageError(`config: unknown action ${verb} (list, get or set)`);
      if (verb === 'get' && !key) throw new UsageError('config get needs a setting (jlm config list shows them)');
      if (verb === 'set' && (!key || raw === undefined)) throw new UsageError('config set needs a setting and a value: jlm config set minQuotes 3');
      if ((!verb || verb === 'list') && key) throw new UsageError(`config: unexpected argument ${key}`);
      if (verb === 'get' && raw !== undefined) throw new UsageError(`config: unexpected argument ${raw}`);
      const svc = await connect();
      if (verb === 'get') {
        const v = get(await svc.config(), key);
        print(json ? { key, value: v ?? null } : shown(setting(key), v), json);
        return 0;
      }
      if (verb === 'set') {
        const { value: v, note } = await set(svc, key, raw);
        print(json ? { key, value: v ?? null } : `${key} = ${shown(setting(key), v)}${note ? `\n${note}` : ''}`, json);
        return 0;
      }
      if (verb === 'list' || json || !canAsk()) {
        const c = await svc.config();
        print(json ? c : describeSettings(c), json);
        return 0;
      }
      await editSettings(svc, terminalPrompt());
      return 0;
    }
    case 'export': {
      const saved = await exportFiles(await connect(), args, { out: value('out') ?? '.', force: has('force') });
      print(json ? saved : describeExport(saved), json);
      return saved.some((s) => s.file) ? 0 : 1;
    }
    case 'import': {
      if (!args.length) throw new UsageError('import needs a file: jlm import release.md');
      const dryRun = has('dry-run');
      const results = await importFiles(await connect(), args, { into: value('into'), dryRun });
      print(json ? results : describeImport(results, dryRun), json);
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

/** The command named on a command line, if it is one jlm has. */
function parsedCommand(argv: string[]): string | undefined {
  const name = argv.find((a) => !a.startsWith('-'));
  return name && Object.hasOwn(HELP, name) ? name : undefined;
}

const argv = process.argv.slice(2);
main(argv).then(
  (code) => {
    process.exitCode = code;
  },
  (e: Error) => {
    const usage = e instanceof UsageError;
    // Asked for JSON, a failure is JSON too.
    if (argv.includes('--json')) print({ error: e.message }, true);
    else {
      // A mistake in a command's own words points to that command's help.
      const named = parsedCommand(argv);
      process.stderr.write(`jlm: ${e.message}\n${usage ? `Run jlm ${named ? `${named} ` : ''}--help for ${named ? 'its forms and options' : 'the commands and their options'}.\n` : ''}`);
    }
    process.exitCode = usage ? 2 : 1;
  },
);
