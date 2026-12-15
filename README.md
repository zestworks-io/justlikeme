<p align="center">
  <img src=".github/assets/logo.png" alt="JustLikeMe" width="96">
</p>

<h1 align="center">JustLikeMe</h1>

<h3 align="center">
Your agents, working just like you.<br>It learns the standards you keep repeating to your coding agents, and writes them where every agent reads them.
</h3>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <a href="https://github.com/zestworks-io/justlikeme/releases"><img alt="Version" src="https://img.shields.io/badge/version-0.2.0-informational"></a>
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

<p align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/assets/inbox-dark.png">
  <img alt="The JustLikeMe Inbox: suggested rules grouped by playbook, such as 'Never push to main directly' marked as a red line, with the selected suggestion's quote from the developer and Accept, Edit and Reject buttons." src=".github/assets/inbox-light.png" width="800">
</picture>
<br><sub>Made-up example data: <code>pnpm --filter @justlikeme/ui build && npx tsx packages/core/scripts/demo.ts</code> starts the app on it.</sub>
</p>


## Quickstart

```
npm install -g justlikeme   # or download the desktop app from Releases (see Install)
jlm doctor                  # checks your agents and gh, and says what to install or sign in to
jlm ui                      # opens the app: onboarding, then the first learning run
```

Review the suggestions in the Inbox, then Apply (or `jlm apply --dry-run` to see the diff first, `jlm apply` to write it, `jlm undo <id>` to revert).

## Privacy

- **What it reads:** your Claude Code sessions (`~/.claude/projects`, which also holds the Claude desktop app's Code tab and the VS Code extension's), your Cowork sessions in the Claude desktop app (`~/Library/Application Support/Claude/local-agent-mode-sessions`), your Codex sessions from the CLI and the IDE extension (`~/.codex/sessions` and `archived_sessions`), your Gemini CLI sessions (`~/.gemini/tmp`), your Cursor agent transcripts (`~/.cursor/projects/*/agent-transcripts`; Cursor does not document this format, so reading it is best-effort), your GitHub Copilot sessions (Copilot CLI and VS Code's Copilot agent in `~/.copilot/session-state`, VS Code's in-editor chat in its `workspaceStorage/*/chatSessions`), your OpenCode sessions (`~/.local/share/opencode/opencode.db`, read-only), your Kilo Code sessions from its CLI, VS Code and JetBrains extensions (`~/.local/share/kilo/kilo.db`, read-only), your Cline sessions from its VS Code extension, CLI and JetBrains plugin (`~/.cline/data/sessions`, and tasks from before Cline 4 in VS Code's `globalStorage/saoudrizwan.claude-dev/tasks`), your Antigravity conversations (the `agy` CLI's and the desktop app's transcripts in `~/.gemini/antigravity-cli/brain` and `~/.gemini/antigravity/brain`; Antigravity does not document this format, so reading it is best-effort), the pull request review comments you wrote on GitHub (through your own `gh` login). In each project a session ran in, it reads `.git` (to know the repository), file names and build manifests such as `package.json` (to know what it is built with); never your source code or commit history. From agent sessions it also notes the **paths** of files the agent edited around each of your messages (never their contents), so a rule about one part of a codebase can be limited to it.
- **What it sends, and where:** short, redacted excerpts of your own messages, sent through **your own** `claude`, `codex` or `gemini` command line — the same way your normal sessions work. API keys, tokens, private keys, emails and phone numbers are removed first, and again from anything the model returns.
- **Where it stores things:** everything stays in `~/.justlikeme` (`%APPDATA%\JustLikeMe` on Windows), readable only by you. There is no JustLikeMe server and no telemetry.
- **Other network calls:** `gh` calls GitHub's API (only when learning from review comments is on), and the desktop app checks GitHub Releases for a newer version on launch. An update is downloaded and verified, but installed only when you choose *Restart to install*. *Check for updates* in Settings → About asks npm for the newest version number, only when you click it. See [PRIVACY.md](PRIVACY.md) for the full list.
- **What it never does:** post anywhere, change your code, commit, push or merge. Learning through Claude Code or Gemini CLI runs with no tools at all: text in, text out. Codex cannot turn its tools off, so it runs in a read-only sandbox: it can read files, but not write them or use the network.

## Install

You need **Claude Code**, **Codex** or **Gemini CLI** installed and signed in: learning runs through the one you choose in Settings → Learning (first launch picks the first one that works). Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity sessions are read and get your rules too, but cannot run learning. The GitHub CLI (`gh`) is optional, for learning from your review comments.

| Platform | Download | Notes |
|---|---|---|
| macOS (Apple Silicon / Intel) | `.dmg` from [Releases](https://github.com/zestworks-io/justlikeme/releases) | Not signed by Apple yet: the first time, choose **Open Anyway** (below) |
| Windows 10+ | `.msi` or `.exe` from Releases | Early builds are unsigned: in the SmartScreen prompt choose **More info → Run anyway** |
| Linux | `.AppImage`, `.deb` or `.rpm` from Releases | |
| Command line (any OS) | `npm install -g justlikeme` | Needs Node.js 22.13 or later |

**Opening the macOS app the first time.** It isn't signed by Apple yet, so macOS says it *could not verify* JustLikeMe. Click **Done**, open System Settings → Privacy & Security, scroll to the message that JustLikeMe was blocked, choose **Open Anyway** and confirm. You do this once (or run `xattr -dr com.apple.quarantine /Applications/JustLikeMe.app` in Terminal instead). Because of the missing signature, macOS may also ask again for your Desktop, Documents or other folders after an update; if a folder stays blocked while its switch is on, turn it off and on again in Privacy & Security → Files & Folders.

The app checks for `claude`, `codex`, `gemini` and `gh` on first launch and shows the command to install or sign in to anything that is missing.

JustLikeMe starts Claude Code with `--setting-sources ""`, so none of your Claude Code settings files (hooks, permissions) are loaded for its runs. That also means sign-in configured only in settings — an `apiKeyHelper`, or Amazon Bedrock / Google Vertex AI through `env` in `~/.claude/settings.json` — is not used by JustLikeMe runs: sign in with `claude auth login`, or set those environment variables where JustLikeMe starts. `jlm doctor` warns when your settings use one of these.

Gemini CLI has no way to skip its settings or to not save a chat, so learning through it works differently: every call runs in a folder of JustLikeMe's own (`~/.justlikeme/gemini/runs`) with an Admin-tier policy that hides every tool, MCP tools included, and with no extensions or MCP servers; the chat Gemini CLI saves for that call is deleted afterwards, and JustLikeMe never reads one back as your words. Your Gemini CLI hooks still run, and your `~/.gemini/GEMINI.md` is part of what it reads. Gemini CLI counts as signed in when its settings name an auth method (its first interactive run does that) or `GEMINI_API_KEY` (or another of its auth variables) is set.

## How it works

1. **Read** — new Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity sessions are read every 10 minutes. Only messages you typed count; agent replies are used only to understand what you were correcting. A project (its whole repo, with its GitHub review comments) or a single session can be left out on the Sessions page: what was said there is forgotten, and no rules are written into a left-out project.
2. **Distill** — every 4 hours by default (Settings → Learning → *Learn every*: 1, 2, 4, 6 or 12 hours, or once a day; *Run now* any time), your words are grouped and turned into candidate rules for your playbooks. Everyone starts with the same built-in ones, in the order of a developer's day: design & UX, AI features, testing (mobile, web, backend), writing & docs, release, review & audit, and work style. The set grows to fit how you work. Testing — Mobile holds iOS and Android together; a rule for one platform only is scoped to it, so it is written only into your iOS (or Android) projects. Right after the first learning run, onboarding shows "Your playbooks": playbooks suggested from everything you said, plus the other built-ins (every one but Work style, which is always kept) ticked when something was found for them or your projects point to them; keep, rename or untick before reviewing. After that, when several rules share a theme no playbook covers (piling up in Work style, or inside a playbook that has grown broad), learning suggests a new playbook in the inbox — create it (renamed if you like) and those rules move in, or say no thanks and it is never suggested again. Each rule has a type (rule, procedure, setup, red line), a scope (everywhere, a platform, or one project), optionally the files it is about ("Only when working on" `packages/ui/**` or `**/*.test.ts`, suggested from the files your agent was editing when you said it) and the quotes that support it.
3. **Review** — accept, edit, rescope or reject each candidate in the inbox. Only your own working standards are suggested: product decisions (what one app offers, its pricing, its screens) are left out. Suggestions that overlap are combined into one short rule, so you never review the same thing twice. Something you said three times or fewer waits until you have said it a fourth time (red lines excepted; Settings → Learning changes how many mentions it takes). The inbox is a list in groups beside the selected item, like a mail inbox: suggested playbooks, contradictions with a rule you accepted (you replace that rule or keep both, never by accident), rules your agents are not following, new rules grouped by playbook, then — folded — the ones an accepted rule already covers, rules that may be stale, and the ones waiting for more mentions. A suggestion that only restates an accepted rule (one that applies at least as widely) goes into that rule on its own, as more quotes; the others it covers you merge one by one or all at once. With more than 10 decisions waiting, they come 10 at a time, the most important first (contradictions, then the rest), and the sidebar badge counts what is left of the batch; *Show all* lists everything. Select a row to see it in full; decide a new rule from its row (hover, or A / R; J / K move, X ticks; on a suggested playbook A creates it and R declines it), or tick several and accept or reject them together. On a narrow window the list and the item take turns. Each card shows the most pointed thing you said. Rejected rules are never proposed again; your edits teach it too. Rather not review this batch? The inbox's *Decide for me* button decides it once (or for good). Rather not review at all? Set Settings → Learning → Review suggestions to *Decide for me* (or choose it during onboarding): after each learning run JustLikeMe accepts what it learned, merges repeats into your rules, creates suggested playbooks, takes firmer wording for rules that are not followed, and applies. Contradictions and stale rules still wait for you, and so does any suggestion with a link, a command, a setting (an environment variable or a flag), a credential path, or wording that is not from your own messages (it may have come from an agent reply or a paste), so text you did not write never reaches your agents unread. Each pass is listed in Activity as *Decided for you*, and every rule can be deleted and every apply undone.
4. **Apply** — accepted rules go into a clearly marked section of `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`, and each playbook becomes a skill for each of them (Codex's in `~/.agents/skills`, where Codex now looks; links an older version left in `~/.codex/skills` are taken out). Project rules go into `CLAUDE.local.md`; Codex and Gemini CLI, which have no uncommitted project file, get them as project sections of their own file; Cursor, which reads `~/.claude/CLAUDE.md` and `~/.claude/skills` itself, gets an always-applied `.cursor/rules/justlikeme.mdc` per project. GitHub Copilot gets `~/.copilot/copilot-instructions.md` (read by Copilot CLI; VS Code's in-editor agent reads `~/.claude/CLAUDE.md` instead, when `chat.useClaudeMdFile` is on). OpenCode reads `~/.claude/CLAUDE.md` while it has no `~/.config/opencode/AGENTS.md` of its own; JustLikeMe leaves that so unless you choose *Give OpenCode its own file*, which carries over what you wrote in CLAUDE.md. Kilo Code does the same with `~/.config/kilo/AGENTS.md`; JustLikeMe never makes that file, and writes into it only when you have one. Cline gets a file of its own, `~/.cline/rules/justlikeme.md`. Antigravity reads `~/.gemini/GEMINI.md`, so that block stays written while Antigravity is on, even with Gemini CLI's switch off (Gemini CLI's skills are not linked for it). Copilot, OpenCode, Kilo Code and Cursor read Claude Code's skills, so they get no copy of their own. A rule limited to files is written in each agent's own format: Claude Code's `.claude/rules/jlm-*.md` (`paths:`), a Cursor `.cursor/rules/justlikeme-*.mdc` (`globs:`), a Copilot `.instructions.md` (`applyTo:`); agents without one get it under a "When working on …:" heading. `CLAUDE.local.md` and every project file of ours are kept out of git through the repo's own `.git/info/exclude`, never its tracked `.gitignore`. (On the Agents page, Claude Code and Codex share one switch, *Also write each project's CLAUDE.md* / *AGENTS.md*, that writes project rules into both of those files too; git usually tracks them.) Only agents installed on your computer are written for. The Agents page (in the sidebar) lists every agent beside the one you select (installed ones first, a dot showing which need you): what it learns from, the exact files it reads your rules from (with a preview), rule changes waiting to reach it (review the diff and apply them for that agent only), anything wrong with a one-click fix, and two switches: learn from its sessions, and give it your rules (turning that off takes the rules out on the next apply). Applying has its own page, **Apply** in the sidebar, whose badge counts the rules waiting to go in or come out (each one shows *Not applied yet* on Playbooks); the inbox shows a reminder with *Review and apply* (the first button once a batch is done or everything is decided) that opens it. The page lists the rules going out and which agents each one goes to (new, changed since they reached your agents, or only a new place), each of which you can edit, hold back (kept in its playbook but not sent, until you send it again) or delete before it goes out; the lines coming out, and from which agents; and the agents written for, each of which can be stopped there. You see the diff first, every earlier apply shows the rules it put in and took out, and every apply can be undone. A file you edit between the preview and the apply keeps your edit: our section is put into it as it is then, and a whole file of ours you changed is skipped. Files are replaced in one step (a symlinked `~/.claude/CLAUDE.md` stays a symlink), and one apply runs at a time, whether from the app or `jlm`.
5. **Is it working?** — once a rule reached your agents, saying it again means the agent is not following it. A rule you said again in two or more agent sessions that started after it was applied (in projects where it applies) shows in the inbox as *Not followed*, with the quotes and firmer wording the model suggests (asked once per wording, during learning). Use that wording, make it a red line, edit it, or keep watching. Rewording a rule, changing its type or undoing the apply starts the count over.
6. **Clean-up** — a rule scoped to projects or a platform you have not worked in for 90 days (or whose project folder is gone), and that nobody said in that time, shows as *Possibly stale*: remove it, or keep it for another 90 days. A rule for everywhere is offered only after 120 days without anyone saying it (counted from when you accepted it), as a check rather than a removal: a rule your agent follows is rarely repeated.

Settings → Learning also holds a monthly learning budget, the model used for reading history, how long undecided suggestions stay in the Inbox (30 days by default) and how long Activity is kept (90 days by default; this month's always stays).

Playbooks are plain Markdown in `~/.justlikeme/playbooks/`. Edit them by hand if you like; they keep working without JustLikeMe. On the Playbooks page, New playbook adds your own, and Edit playbook renames one, says what belongs in it (learning files suggestions by this) and when agents should use it (the line its skill is found by). Each section (red lines, rules, procedures, setups) has Edit all: its rules as rows of text and scope, added, removed or (procedures) reordered, with each kept rule's history looked after for you (a removed rule counts as deleted: it is not suggested again); Edit the whole file as text is there for notes and sections of your own. Any playbook can be deleted, its rules moving to the playbook you pick, except Work style: it takes what fits nowhere else, and it can be renamed. Playbooks from older versions that were merged (Testing — iOS and Android into Testing — Mobile, Docs into Writing & docs) move over on the first start, their files kept beside the others as `*.md.merged-*`; the next Apply replaces their skills.

## Command line

```
jlm ui                 Open the app in your browser (starts the background service if needed)
jlm daemon             Run the background service in the foreground
jlm status             What was learned, and whether the background service is running
jlm doctor             Check your agents (Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline, Antigravity) and the GitHub CLI
jlm learn              Read new sessions and learn from them now (uses your agent, like Run now in the app)
jlm apply --dry-run    Show what would be written to your agents
jlm apply              Write it (prints an id for `jlm undo <id>`)
jlm undo <id>          Revert an apply
jlm upgrade            Upgrade jlm and its web UI, and the desktop app if it is open (--check only looks)
jlm uninstall          Remove everything JustLikeMe wrote, stop it opening at login, delete ~/.justlikeme
jlm uninstall --keep-data   The same, but keep ~/.justlikeme (rules, playbooks, history)
```

Every command but `daemon` takes `--json` for machine-readable output, and all take `-h` / `--help`. `jlm undo` without an id lists recent applies, and `jlm uninstall` asks first in a terminal (`--yes` skips that, and scripts need it).

While the app or `jlm daemon` runs, `jlm apply` and `jlm undo` go through it. `jlm uninstall` needs it quit first. It takes out every block, rule file, project file, skill link and ignore line an apply recorded (and anything of ours the current rules would write), but only where our marker is still there: a file you have since made your own is listed as left behind, not touched. On macOS and Linux it removes the app's login item; on Windows it tells you where to turn that off. Then it prints what it removed and what it left, and the app itself you move to the Trash.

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
