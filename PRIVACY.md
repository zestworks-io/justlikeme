# Privacy

JustLikeMe runs on your computer. There is no JustLikeMe server, no account, no analytics and no telemetry. This page
lists everything it reads, everything that leaves your machine, and where it keeps what it stores.

## What it reads

- **Agent sessions**, for the messages you typed: Claude Code (`~/.claude/projects`, also the Claude desktop app's Code tab and the VS Code extension), Cowork in the Claude desktop app
  (`~/Library/Application Support/Claude/local-agent-mode-sessions`), Codex, CLI and IDE extension (`~/.codex/sessions`,
  `archived_sessions`), Gemini CLI (`~/.gemini/tmp`), Cursor agent transcripts (`~/.cursor/projects/*/agent-transcripts`),
  GitHub Copilot (`~/.copilot/session-state`, and VS Code's `workspaceStorage/*/chatSessions`), OpenCode
  (`~/.local/share/opencode/opencode.db`, read-only), Kilo Code (`~/.local/share/kilo/kilo.db`, read-only), Cline
  (`~/.cline/data/sessions`, and older tasks in `~/.cline/data/tasks` and VS Code's
  `globalStorage/saoudrizwan.claude-dev/tasks`) and Antigravity (`~/.gemini/antigravity-cli/brain`,
  `~/.gemini/antigravity/brain`). Each agent can be switched off on the Agents page, and any project (its whole repo,
  with its GitHub review comments) or single session can be left out on the Sessions page: what was said there is
  forgotten, and no rules are written into a left-out project.
  From each session it keeps your own messages, the last 600 characters of the agent reply before each of them
  (redacted; sent to the model only with short or reacting messages, to understand what you were correcting), and
  the **paths** of files the agent edited around each message, never their contents.
- **Your GitHub review comments**, when learning from them is on: the pull request review comments you wrote, through
  your own `gh` login. With *Skip what agents wrote as me* on (the default), one an agent posted with your account is
  left out: a GitHub app posted it, a line starts with one of your agent markers, or an agent session on this computer
  ran the `gh` command that posted it. To know that, the commands and GitHub tool calls in your sessions that post to
  GitHub (with a file they send that the agent wrote) are kept, redacted and as letters and digits only, for as long as
  the history window you read.
- **Your projects**, only to know what they are: `.git` (to identify the repository), file names, and build manifests
  such as `package.json`. Never your source code or commit history.
- **Your agents' rule files**, to show and update the section JustLikeMe manages in them.
- **Your agents' settings**, only to check they can run: whether Claude Code is set up for an API key helper, Bedrock
  or Vertex (`~/.claude/settings.json`), and whether Gemini CLI has a sign-in method (its `settings.json`).

## What is sent to the learning model

Learning runs through **your own** `claude`, `codex` or `gemini` command line, signed in with your account, so it
goes to that provider under your existing terms, exactly like your normal sessions. Calls through Claude Code and
Gemini CLI run with every tool disabled: text in, text out. Codex cannot turn its tools off, so its calls run in a
read-only sandbox: it can read files, but cannot write them or use the network. Every call starts in an empty folder
of JustLikeMe's (`~/.justlikeme/run`), so no project's instructions load into it.

What a learning call contains (`packages/core/src/distill/prompt.ts`, `batch.ts`):

- Your own messages, each cut to 4,000 characters, with text you pasted left out (only its first 300 characters are
  sent, marked as pasted, for context). A message repeated word for word is sent once.
- For short or reacting messages, up to 600 characters of the agent reply before it.
- Up to 10 paths of files the agent was editing around each message.
- The folder path of each project the messages came from (listed once, as `P1 = …`), and your playbook names and
  descriptions.
- The instructions, with any text you changed in Settings → Prompts (redacted too).
- The rules and suggestions learned so far, and the suggestions you rejected (so they are not suggested again).

*Try on recent messages* (Settings → Prompts) sends up to 40 of your newest messages the same way, when you press it.

Other model calls send the texts of suggested and accepted rules, with the quotes that support them, to fold
duplicates, spot contradictions, suggest playbooks and reword rules you are not following.

**Redaction** (`packages/core/src/redact.ts`) is applied to your messages, review comments and agent-reply excerpts
when they are stored, so their unredacted text is never kept or sent. A rule the model returns that holds a secret is
dropped, and the rest are redacted again.
File and project paths are not redacted. It replaces with `[REDACTED:<kind>]`: private keys; Anthropic,
OpenAI, GitHub, GitLab, AWS, Google, Slack, DigitalOcean, Shopify and Supabase keys and tokens; Slack webhooks;
passwords in URLs; values assigned to `password` / `secret` / `token` / `api_key` / `secret_access_key`-like names, or
given to a `--password`-like flag; a word with letters and digits after "the password is" or "密码是"; JWTs; `Bearer`
tokens and `Basic` authorization; email addresses; phone numbers (a Chinese mobile number without +86 only beside a word
like "phone" or "手机"); IP addresses (IPv4 and IPv6); and
long random-looking strings (by character mix and entropy). Redaction is pattern based: it cannot catch every secret,
so treat what you type to your agents as what may be sent.

## Other network calls

- **`gh`** calls the GitHub API (`api.github.com`, or your GitHub Enterprise host) with your login, to list your
  review comments. Only when learning from GitHub is on (Settings).
- **Update check** (desktop app only): on launch and once a day, unless you turn it off in Settings → About, it fetches
  `https://github.com/zestworks-io/justlikeme/releases/latest/download/latest.json`. When a newer version exists it
  downloads it from GitHub Releases and verifies its signature, then asks you; nothing is installed until you choose
  *Restart to install*. The request carries no identifier beyond what any HTTPS request does (your IP address, the
  app's user agent). *Check for updates* in Settings → About runs the same check again.
- **Version check** (only when you run `jlm upgrade`, or click *Check for updates* in Settings → About in the browser
  or in a desktop build that cannot update itself): fetches `https://registry.npmjs.org/justlikeme/latest` (or the
  registry in `npm_config_registry`) to compare its version number with yours. It sends nothing about you. `jlm upgrade`
  then installs through your package manager, and has an open desktop app run its own update check and install.
- **`jlm doctor` and first launch** run your installed agent CLIs (`--version`, auth status). Those are local
  commands; whatever they do on the network is theirs.

Nothing else: no crash reporting, no usage statistics, no remote configuration.

## What it stores, and where

Everything is in `~/.justlikeme` (`%APPDATA%\JustLikeMe` on Windows), created readable only by you: the database
of redacted messages and suggestions (`jlm.db`), your settings, your playbooks, generated skills, backups for undo,
and run logs. Activity (runs and their logs) older than 90 days is deleted (Settings → Learning → Clear Activity after;
this month's is always kept). See [ARCHITECTURE.md](ARCHITECTURE.md#where-data-lives). Delete the folder to remove all of it.

## Exported playbooks

An exported playbook is a file you save and pass on yourself; JustLikeMe uploads nothing. It holds the texts of the
rules in it (redacted again), where they apply, the GitHub `owner/repo` names of their projects, and the playbook's
name and descriptions. It never holds your quotes. Redaction can miss things, so read the file before you give it
away. Importing reads only the file you choose. Once you accept or reject an imported rule, its text is part of learning
calls like any other rule's.

## What it writes outside that folder

Only what you export, where you save it, and what you apply: a marked section in your agents' global rules files, project rule files kept out of git, and
skill links. You see the diff first, and every apply can be undone.
