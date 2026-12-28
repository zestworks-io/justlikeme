<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
Your agents, working just like you.<br>It learns the standards you keep repeating to your coding agents, and writes them where every agent reads them.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Version" src="https://img.shields.io/badge/version-0.5.0-informational"></a>
  <a href="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml"><img alt="CI" src="https://github.com/zestworks-io/justlikeme/actions/workflows/ci.yml/badge.svg"></a>
  <img alt="macOS · Windows · Linux" src="https://img.shields.io/badge/platform-macOS%20%C2%B7%20Windows%20%C2%B7%20Linux-lightgrey">
  <img alt="Node 22.13+" src="https://img.shields.io/badge/node-%E2%89%A522.13-339933?logo=nodedotjs&logoColor=white">
  <img alt="TypeScript" src="https://img.shields.io/badge/TypeScript-strict-3178C6?logo=typescript&logoColor=white">
  <img alt="Tauri 2" src="https://img.shields.io/badge/Tauri-2-24C8D8?logo=tauri&logoColor=white">
  <img alt="Local first" src="https://img.shields.io/badge/data-local--first-success">
  <a href="CONTRIBUTING.md"><img alt="PRs welcome" src="https://img.shields.io/badge/PRs-welcome-brightgreen.svg"></a>
</p>

<p align="center">
| <a href="#quickstart"><b>Quickstart</b></a> | <a href="#how-it-works"><b>How it works</b></a> | <a href="#install"><b>Install</b></a> | <a href="#privacy"><b>Privacy</b></a> | <a href="#command-line"><b>Command line</b></a> | <a href="docs/user-guide.md"><b>User guide</b></a> | <a href="docs/dev-guide.md"><b>Developer guide</b></a> | <a href="ARCHITECTURE.md"><b>Architecture</b></a> | <a href="CONTRIBUTING.md"><b>Contributing</b></a> |
</p>

<p align="center"><b>English</b> · <a href="README.zh-CN.md">简体中文</a> · <a href="README.zh-TW.md">繁體中文</a> · <a href="README.ja.md">日本語</a> · <a href="README.ko.md">한국어</a> · <a href="README.es.md">Español</a></p>

JustLikeMe reads what you have said to Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity on your computer, finds the instructions you keep repeating — how you test, how you ship, what you check in review, how you write — and turns them into rules you approve. It writes those rules into `CLAUDE.md`, `AGENTS.md` and agent skills, so the agents you already use work the way you do.

Every rule shows the exact words it came from. Nothing becomes a rule until you accept it. JustLikeMe never acts in your name: it reads, suggests, and writes Markdown you approve.

> **In short:** you keep telling your coding agents the same things. JustLikeMe notices, drafts those habits as rules, and, once you approve them, writes them where every agent you use will read them. It runs on your machine, through the agent CLI you already have signed in.

**Private by design:** no JustLikeMe server, no telemetry. To learn, it sends short excerpts of your own messages, with secrets removed, to the model behind your own agent CLI, and nowhere else. [What it reads and sends](#privacy).

<p align="center">
  <img alt="JustLikeMe in 27 seconds: the developer asks three projects' agents to run the tests four times; the Inbox suggests one rule with those four quotes; they accept it, check the diff and apply it; CLAUDE.md, AGENTS.md, GEMINI.md and Copilot's instructions all get the same line." src=".github/assets/demo.gif" width="800">
<br><sub>Made-up example data: <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> starts the app on it.</sub>
</p>

## Quickstart

```
npm install -g justlikeme   # or download the desktop app from Releases (see Install)
jlm doctor                  # checks your agents and gh, and says what to install or sign in to
jlm ui                      # opens the app: onboarding, then the first learning run
```

Review the suggestions in the Inbox (or in the terminal: `jlm review`), then Apply (or `jlm apply --dry-run` to see the diff first, `jlm apply` to write it, `jlm undo <id>` to revert).

## Privacy

- **What it reads:** your Claude Code sessions (`~/.claude/projects`, which also holds the Claude desktop app's Code tab and the VS Code extension's), your Cowork sessions in the Claude desktop app (`~/Library/Application Support/Claude/local-agent-mode-sessions`), your Codex sessions from the CLI and the IDE extension (`~/.codex/sessions` and `archived_sessions`), your Gemini CLI sessions (`~/.gemini/tmp`), your Cursor agent transcripts (`~/.cursor/projects/*/agent-transcripts`; Cursor does not document this format, so reading it is best-effort), your GitHub Copilot sessions (Copilot CLI and VS Code's Copilot agent in `~/.copilot/session-state`, VS Code's in-editor chat in its `workspaceStorage/*/chatSessions`), your OpenCode sessions (`~/.local/share/opencode/opencode.db`, read-only), your Kilo Code sessions from its CLI, VS Code and JetBrains extensions (`~/.local/share/kilo/kilo.db`, read-only), your Cline sessions from its VS Code extension, CLI and JetBrains plugin (`~/.cline/data/sessions`, and tasks from before Cline 4 in VS Code's `globalStorage/saoudrizwan.claude-dev/tasks`), your Antigravity conversations (the `agy` CLI's and the desktop app's transcripts in `~/.gemini/antigravity-cli/brain` and `~/.gemini/antigravity/brain`; Antigravity does not document this format, so reading it is best-effort), the pull request review comments you wrote on GitHub (through your own `gh` login). In each project a session ran in, it reads `.git` (to know the repository), file names and build manifests such as `package.json` (to know what it is built with); never your source code or commit history. From agent sessions it also notes the **paths** of files the agent edited around each of your messages (never their contents), so a rule about one part of a codebase can be limited to it.
- **What it sends, and where:** short, redacted excerpts of your own messages, sent through **your own** `claude`, `codex` or `gemini` command line — the same way your normal sessions work. API keys, tokens, private keys, emails and phone numbers are removed first, and again from anything the model returns.
- **Where it stores things:** everything stays in `~/.justlikeme` (`%APPDATA%\JustLikeMe` on Windows), readable only by you. There is no JustLikeMe server and no telemetry.
- **Other network calls:** `gh` calls GitHub's API (only when learning from review comments is on), and the desktop app checks GitHub Releases for a newer version on launch and once a day (you can turn this off). An update is downloaded and verified, but installed only when you choose *Restart to install*. *Check for updates* in Settings → About asks npm for the newest version number, only when you click it. See [PRIVACY.md](PRIVACY.md) for the full list.
- **What it never does:** post anywhere, change your code, commit, push or merge. Learning through Claude Code or Gemini CLI runs with no tools at all: text in, text out. Codex cannot turn its tools off, so it runs in a read-only sandbox: it can read files, but not write them or use the network.

## Install

You need **Claude Code**, **Codex** or **Gemini CLI** installed and signed in: learning runs through the one you choose in Settings → Learning (first launch picks the first one that works). Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity sessions are read and get your rules too, but cannot run learning. The GitHub CLI (`gh`) is optional, for learning from your review comments.

| Platform | Download | Notes |
|---|---|---|
| Command line (any OS) | `npm install -g justlikeme` | Needs Node.js 22.13 or later |
| macOS (Apple Silicon / Intel) | `.dmg` from [Releases](https://github.com/zestworks-io/justlikeme/releases) | Not signed by Apple yet: the first time, choose **Open Anyway** (below) |
| Windows 10+ | `.msi` or `.exe` from Releases | Early builds are unsigned: in the SmartScreen prompt choose **More info → Run anyway** |
| Linux | `.AppImage`, `.deb` or `.rpm` from Releases | |

**Opening the macOS app the first time.** It isn't signed by Apple yet, so macOS says it *could not verify* JustLikeMe. Click **Done**, open System Settings → Privacy & Security, scroll to the message that JustLikeMe was blocked, choose **Open Anyway** and confirm. You do this once (or run `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` in Terminal instead). Because of the missing signature, macOS may also ask again for your Desktop, Documents or other folders after an update; if a folder stays blocked while its switch is on, turn it off and on again in Privacy & Security → Files & Folders.

The app checks for `claude`, `codex`, `gemini` and `gh` on first launch and shows the command to install or sign in to anything that is missing.

JustLikeMe starts Claude Code with `--setting-sources ""`, so none of your Claude Code settings files (hooks, permissions) are loaded for its runs. That also means sign-in configured only in settings — an `apiKeyHelper`, or Amazon Bedrock / Google Vertex AI through `env` in `~/.claude/settings.json` — is not used by JustLikeMe runs: sign in with `claude auth login`, or set those environment variables where JustLikeMe starts. `jlm doctor` warns when your settings use one of these.

Gemini CLI has no way to skip its settings or to not save a chat, so learning through it works differently: every call runs in a folder of JustLikeMe's own (`~/.justlikeme/gemini/runs`) with an Admin-tier policy that hides every tool, MCP tools included, and with no extensions or MCP servers; the chat Gemini CLI saves for that call is deleted afterwards, and JustLikeMe never reads one back as your words. Your Gemini CLI hooks still run, and your `~/.gemini/GEMINI.md` is part of what it reads. Gemini CLI counts as signed in when its settings name an auth method (its first interactive run does that) or `GEMINI_API_KEY` (or another of its auth variables) is set.

## How it works

1. **Read:** it reads the messages you typed in your agents' sessions (and, if you like, your GitHub review comments), every 10 minutes.
2. **Distill:** every 4 hours, what you keep saying becomes suggested rules, each with your quotes. By default a rule is suggested once you have said it 4 times; red lines (things an agent must never do) right away.
3. **Review:** accept, edit or reject each one in the Inbox. Rejected rules are never suggested again.
4. **Apply:** see the diff, then write the rules into a marked section of each agent's own file, and into skills. Your own text is never changed, and every apply can be undone.
5. **Check:** say an applied rule again in two or more sessions and it is flagged as *Not followed*, with firmer wording to use.

Rules can cover every project, one platform, one project or certain files. [How it works, in detail](docs/how-it-works.md) has every step and the exact files each agent gets; the [user guide](docs/user-guide.md) walks through the app.

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="The JustLikeMe Inbox: suggested rules grouped by playbook, such as 'Never push to main directly' marked as a red line, with the selected suggestion's quote from the developer and Accept, Edit and Reject buttons." src=".github/assets/inbox-light.png" width="800">
</picture>
</p>

## How it compares

Other tools work on the same problem, and one may suit you better:

| | Learns from | Writes to | Pick it if |
|---|---|---|---|
| **JustLikeMe** | Sessions from nine agents, and your GitHub review comments | Each agent's own rules file, and skills | You use more than one agent, want an app to review rules in, and want to know which ones are not followed |
| [claude-reflect](https://github.com/BayramAnnakov/claude-reflect) | Claude Code, as you type or from past sessions | `CLAUDE.md`, `AGENTS.md`, skill files | You work mainly in Claude Code and want corrections caught inside the session |
| [context-autopilot](https://www.npmjs.com/package/context-autopilot) | Claude Code and Cursor sessions | `CLAUDE.md`, `AGENTS.md` | You want a small CLI or MCP server that also shows your quotes, or a CI check for outdated context files |
| [claude-doctor](https://github.com/millionco/claude-doctor) | Claude Code sessions | Prints rules for you to paste | You want a quick diagnosis of how your sessions go |

<sub>From each project's own documentation, December 2026. Something wrong or out of date? Please open an issue.</sub>

## Command line

```
jlm ui                 Open the app in your browser (starts the background service if needed)
jlm daemon             Run the background service in the foreground
jlm status             What was learned, and whether the background service is running
jlm doctor             Check your agents (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity) and the GitHub CLI
jlm learn              Read new sessions and learn from them now (uses your agent, like Run now in the app)
jlm review             Go through the suggestions waiting for you: accept, edit, not now or reject, one key each
jlm review list        List them with their ids (jlm review accept|skip|reject <id> decides one)
jlm rules              Your accepted rules: open one to edit, hold back, send, rescope or delete (--here: only this folder's)
jlm add "<rule>"       Add a rule of your own, accepted at once (asks for its playbook and type when not given)
jlm config             Your settings: choose one to change it (or config list, get <setting>, set <setting> <value>)
jlm apply --dry-run    Show what would be written to your agents
jlm apply              Write it (prints an id for `jlm undo <id>`)
jlm undo <id>          Revert an apply
jlm export [playbook]  Save playbooks as files to give away or take to another computer
jlm import <file>      Put an exported playbook's rules in your Inbox, to accept or not
jlm upgrade            Upgrade jlm and its web UI, and the desktop app if it is open (--check only looks)
jlm uninstall          Remove everything JustLikeMe wrote, stop it opening at login, delete ~/.justlikeme
jlm uninstall --keep-data   The same, but keep ~/.justlikeme (rules, playbooks, history)
```

Every command but `daemon` takes `--json` for machine-readable output, and all take `-h` / `--help`, which shows that command's forms, options and keys. `jlm undo` without an id lists recent applies, and `jlm uninstall` asks first in a terminal (`--yes` skips that, and scripts need it).

The app does the same on its Playbooks page: **Export…** on a playbook, **Export all…** in All, and **Import playbook**, which takes several files at once.

While the app or `jlm daemon` runs, every `jlm` command that changes something goes through it. `jlm uninstall` needs it quit first. It takes out every block, rule file, project file, skill link and ignore line an apply recorded (and anything of ours the current rules would write), but only where our marker is still there: a file you have since made your own is listed as left behind, not touched. On macOS and Linux it removes the app's login item; on Windows it tells you where to turn that off. Then it prints what it removed and what it left, and the app itself you move to the Trash.

## Add an agent

Each agent is one entry in `packages/core/src/agents/descriptors.ts`: its home, its global rules file, where its project rules go, whether it has skills of its own or reads Claude Code's, how it takes path-limited rules, and its session reader. Session readers live in `packages/core/src/sources/`: implement the `Source` interface (`home()`, `files(home)`, `parse(file)`, and `stat(file)` when its sessions are not one file each), returning only the messages the user typed with `isOriginal: true` (and, on them, the files the agent edited, via `sources/edits.ts`), and add a fixture-based test next to the existing ones in `packages/core/test/`.

## Develop

```
pnpm install
pnpm -r test                                   # all tests
pnpm --filter @justlikeme/ui dev               # UI with hot reload
pnpm --filter @justlikeme/desktop tauri dev    # desktop app (needs Rust)
node apps/desktop/scripts/smoke.mjs            # desktop smoke test
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for the workflow and [ARCHITECTURE.md](ARCHITECTURE.md) for how the pieces fit. Security reports: [SECURITY.md](SECURITY.md).

## License

MIT © Zestworks. The app speaks English, 简体中文, 繁體中文, 日本語, 한국어 and Español (Settings → General → Language); rules stay in the language you wrote them in.

JustLikeMe is an independent project, not affiliated with or endorsed by Anthropic, OpenAI, Google, GitHub, Anysphere (Cursor), the OpenCode project, Kilo Code or Cline. Claude Code, Codex, Gemini CLI, GitHub Copilot, Cursor, OpenCode, Kilo Code, Cline and Antigravity are trademarks of their owners, named here only to say which tools JustLikeMe works with.

The builds include third-party software under its own licenses. `scripts/notices.mjs` writes their notices into each build, as `THIRD_PARTY_NOTICES.txt`: the app and `jlm ui` show it under Settings → General → Open-source licenses.
