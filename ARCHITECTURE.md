# Architecture

JustLikeMe is a local program. A background service (the daemon) reads coding-agent sessions on your computer, asks
your own agent CLI to distill them into suggested rules, keeps them for you to review, and writes the ones you accept
into the files each agent reads. There is no JustLikeMe server.

## Packages

| Path | What it is |
|---|---|
| `packages/core` | Everything that does work: session readers, indexer, learning, playbooks, apply, scheduler, the HTTP server and the daemon. TypeScript on Node 22.13+ (`node:sqlite`). |
| `packages/cli` | The `jlm` command (published to npm as `justlikeme`). A thin layer over core: `ui` starts the daemon if needed; `learn`, `apply` and `undo` go through a running daemon, and otherwise run core in-process like the rest. Its build bundles the UI. |
| `packages/ui` | The React app (Vite). Served by the daemon for `jlm ui`, and loaded by the desktop app. Talks to the daemon over HTTP only. |
| `apps/desktop` | The Tauri 2 shell (`src-tauri/src/main.rs`): starts core as a sidecar, shows the UI in a window, lives in the tray, checks for updates. |

## Processes

- **Daemon** (`core/src/daemon.ts`): opens the database, starts the scheduler and the HTTP server, and writes
  `daemon.json` (pid, port, token, version, and what runs it; mode 0600). One per data folder: they start one at a time (`daemon.lock`),
  so a second one sees the first and exits. Quitting stops the model runs and waits up to 4 seconds for a learning run to
  record how it ended; what its calls used is saved after each call, and a run left as `running` is marked interrupted at
  the next start.
- **HTTP server** (`core/src/server.ts`): bound to `127.0.0.1` on a random port. Every request needs the token
  (`x-jlm-token` header; `?token=` for the EventSource stream at `/api/events`). `jlm ui` opens
  `http://127.0.0.1:<port>/#token=…`, and the UI moves the token out of the URL into sessionStorage.
  The splash lasts until `/api/status` answers, so that never waits on slow work. The agents are the ones found last
  time, and the count of unapplied rules is the last one (left out right after a start), until the checks running in
  the background finish; an `agents` or `counts` event then makes the UI ask again. After a change through the app the
  status does wait for the new count. What each repo is built with is shown as last read and read again in the
  background too; only an apply waits for it. The agents and the repos' traits are saved in `settings`, so a restart
  starts from them.
- **Desktop sidecar** (`core/src/sidecar.ts`, built by `core/scripts/build-sidecar.mjs` into a Node single-executable
  from the official Node build named in `.node-version`): the daemon, run by the Tauri app with `--exit-with-stdin`,
  so it stops when the app does. The window opens at once on a "Starting" page; once the daemon answers, main.rs
  loads the UI with port and token in the URL fragment, which an initialization script turns into `window.__JLM__`.
  A service that stops while the app is open is started again (at most three times in ten minutes; then the app says why
  and quits), and one that `jlm` ran and replaced is picked up again (`keep_connected` in main.rs, `service.rs`).
- **The CLI's own screens** (`cli/src/review.ts`, `rules.ts`, `settings.ts`): `jlm review`, `rules`, `add` and
  `config` go through the running service's API while there is one and through a `Core` of their own otherwise
  (`cli/src/service.ts`), and ask in a terminal with menus (`cli/src/tty.ts`). `jlm review` orders the Inbox's
  decisions as the app does: the grouping and order are in core's `inboxorder.ts`, the one core file the UI bundles, so
  it must not import Node or the rest of core. `jlm config` covers the settings the app shows, listed in `settings.ts`.
- **Export and import**: the page and the CLI pass the file's text to and from the API, so the service opens no path a
  page names. The desktop app saves through dialogs of its own (`save_file`, and `save_files` for a folder, in main.rs;
  `save.rs` never replaces a file it was not told to), a browser downloads (several files as one .zip, `ui/src/zip.ts`).
- **Upgrades** (`cli/src/upgrade.ts`): `jlm upgrade` replaces its own npm package and restarts a background service.
  For the desktop app it posts to `/api/app-update`; the sidecar passes that to main.rs on stdout and hears back on
  stdin (`core/src/appupdate.ts`), so the app's own updater, which checks signatures, is the only thing that installs it.
- **Agent CLIs**: learning runs `claude`, `codex` or `gemini` as a child process with its tools disabled (Codex, which cannot turn them
  off: a read-only sandbox), in an empty folder of its own, prompt on
  stdin, JSON out (`core/src/runner/run.ts`). A failure gets a kind (`quota`, `not-logged-in`, …); what to do about each
  is in `runner/problem.ts`, which the CLI reads and the API sends as `problem` with a failed run. Each run is in its own process group, killed as a tree on cancel,
  timeout or quit (`core/src/exec.ts`); a crash's leftovers are reaped on the next start.

## The flow: sources → indexer → distill → inbox → apply

1. **Sources** (`core/src/sources/*.ts`): one reader per agent, implementing `Source` (`home()`, `files(home)`,
   `parse(file)`, optional `stat(file)`). A reader returns the messages the user typed (`isOriginal: true`), the agent
   reply before each (for context), and the paths of files the agent edited nearby (`sources/edits.ts`).
   `sources/github.ts` reads the pull request review comments you wrote, through `gh api`. `agentwritten.ts` tells
   what an agent wrote under your name (config `agentWritten`): a comment a GitHub App posted, a line starting with a
   marker, or a comment whose text a local session's `gh` command posted (readers return those as `Session.posts`,
   kept in table `agent_posts`). Each agent's paths, rules
   files and skills support are declared once in `core/src/agents/descriptors.ts`.
2. **Indexer** (`core/src/indexer.ts`): scans changed session files (by mtime and size, table `files`), records
   `sessions`, and stores each message as `evidence`, redacted (`core/src/redact.ts`) before it is written. The
   project is found from the session's folder (`projects.ts`), and its traits (ios, web, node, …) from file names and
   manifests (`traits.ts`), never from source code.
3. **Distill** (`core/src/distill/`): `batch.ts` groups undistilled evidence (your own words only, pasted blocks
   left out, each item capped), `prompt.ts` builds the prompt (the parts users can edit
   are in `prompts.ts`), the runner asks your agent, and `extract.ts` validates
   the JSON, redacts it again, and stores `candidates`. `dedupe.ts` / `merge.ts` fold repeats and spot
   contradictions with accepted rules, `overlaps.ts` compares accepted rules with each other (merges and
   contradictions to settle on the Apply page), `suggest.ts` proposes new playbooks, `review.ts` decides the inbox when you
   chose *Decide for me*. The passes after reading save what they have looked at after each call, and one that failed
   twice over the same things rests for a day, or until there is something else to look at (`rest.ts`).
   A usage limit, a missing sign-in, no network or the budget stops the run and is held against no message.
4. **Inbox** (the `candidates` table, `ui/src/pages/Inbox.tsx`): you accept, edit, rescope, reject, or set aside with
   *Not now*. Accepted rules go into a playbook: a Markdown file in `playbooks/` (`core/src/playbooks/store.ts`), with
   per-rule metadata in `rules_meta`. Rejections are kept so they are never suggested again. *Not now* (status
   `dismissed`) teaches nothing: like an expired suggestion it blocks nothing, and it can be restored from the Inbox's
   Skipped group. A playbook exported to a file (`core/src/playbooks/transfer.ts`) is imported here too: its rules become
   candidates with `imported` set to the file's name and no quotes, which learning, expiry and *Decide for me* leave alone.
5. **Apply** (`core/src/apply/`): plans every change as a diff (marked blocks in `~/.claude/CLAUDE.md`,
   `~/.codex/AGENTS.md`, `~/.gemini/GEMINI.md`, `~/.copilot/copilot-instructions.md`, project files, path-limited
   rule files, skills), records each file as it was under an apply id (for undo), then writes it. Skills are generated
   under `skills/` in the data folder and linked into each agent's skills folder.
6. **Health** (`core/src/health.ts`): after a rule is applied, saying it again in new sessions marks it *Not
   followed*; rules for projects you no longer work in become *Possibly stale*.

The scheduler (`core/src/scheduler.ts`, cron syntax) runs two jobs: a scan every 10 minutes (reading new sessions;
local, no model), and the learn job (scan, then distill) every `learnEveryHours` (1, 2, 4, 6, 12 or 24, a quarter past
the hour, after onboarding; a run with nothing new calls no model), with catch-up after sleep. Each tick also deletes
Activity older than `activityRetentionDays` once a day (this month's runs are kept: spending is counted from them). `jlm learn` and *Run now* run the same job.
Pausing learning is the setting `learn`. A usage limit pauses it by itself until the first scheduled run at least 5
hours later (kept in `settings`, so a restart does not end the wait; *Run now* tries at once). After a scheduled run, a
`notify` event of kind `waiting` reminds the user, once a day at most, of new decisions and of rules accepted over a day
ago that no agent has yet (`remind`). With `autoApply` the service applies what waits 30 seconds after the last change
(`core.applySoon`), never what the user undid; other kinds say that learning is paused or its agent is signed out.
Reading history (most calls) uses `extractModel`, else `model`, else a cheaper default per agent (`READ_MODEL`:
Sonnet for Claude Code); combining and reviewing use `model`. An optional `monthlyBudgetUsd` stops model calls once the
month's estimated cost reaches it, and suggestions left undecided `inboxExpiryDays` with nothing new said leave the
Inbox (status `expired`). A suggestion backed by fewer than `minQuotes` quotes (default 4; red lines and promotions
excepted) waits for more mentions instead of being asked about.

## Where data lives

Everything is in the data folder: `~/.justlikeme`, or `%APPDATA%\JustLikeMe` on Windows, or `$JLM_HOME`. It is
created owner-only (0700) and tightened to that on open.

| Path | Contents |
|---|---|
| `jlm.db` | SQLite (WAL): files, sessions, evidence, candidates, rules_meta, runs, settings, exclusions. Schema version in `user_version`; migrations in `core/src/db.ts` (a backup `jlm.db.bak-v<old>` is made before migrating). |
| `config.json` | Settings: learning agent and models, scan window, learning on or off and its schedule, the daily reminder and update check, review mode, applying by itself, monthly budget, Inbox expiry, Activity retention, GitHub, per-agent switches, theme and language. A setting that is not valid goes back to its default alone; the file as it was is kept as `config.json.bad-<time>`. |
| `playbooks/*.md` | Your playbooks: plain Markdown, editable by hand. |
| `skills/` | Generated skills, linked into each agent's skills folder. |
| `apply/` | One folder per apply: what was replaced, for `jlm undo`. |
| `runs/` | Per-run records and logs of learning runs. |
| `gemini/` | Gemini CLI's working folder and no-tools policy for learning runs. |
| `live/` | Process groups of running agent calls, so a crash's leftovers can be killed. |
| `daemon.json` | Port, token and pid of the running daemon (0600). `daemon.lock` is there only while one starts. |

## Tests

Vitest everywhere (`pnpm test`). Core tests use fixtures in `packages/core/test/fixtures` and temporary
`JLM_HOME` folders; nothing in a test touches your real agent folders. Model calls are replaced through `setExec` or
a fake runner.
