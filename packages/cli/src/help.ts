import type { Command } from './args.js';

/** `jlm --help`: every command in a line or two. Each has a page of its own (HELP). */
export const USAGE = `Usage: jlm <command> [options]

Learn and apply:
  ui                  Open the app in your browser (starts the background service if needed)
  learn               Read new sessions and learn from them now, through your agent
  review              Go through the suggestions waiting for you: accept, edit, not now or reject
  rules               Your accepted rules: edit, hold back, send, rescope or delete them
  add "<rule>"        Add a rule of your own, accepted at once
  apply [--dry-run]   Write accepted rules for your agents; --dry-run only shows the changes
  undo <applyId>      Put back the files an apply changed (without an id: lists recent applies)

Export and import:
  export [playbook]   Save playbooks as files to give away or take to another computer
  import <file>       Put an exported playbook's rules in your Inbox, to accept or not

Check:
  status              What was learned, what waits for you, and whether the service runs
  doctor              Check your agents and the GitHub CLI, and how to fix what is missing

Manage:
  config              Your settings: list, read or change them
  daemon              Run the background service in this terminal
  upgrade [--check]   Upgrade jlm and its web UI, and the desktop app if it is open
  uninstall           Remove everything JustLikeMe wrote for your agents, and its data

In a terminal, review, rules, add and config ask with menus: ↑↓ to move, Enter to choose, q to go back.
From a script or an agent they ask nothing: give everything on the command line.

Options:
  --json              Machine-readable output (every command but daemon)
  -h, --help          Show this help; jlm <command> --help shows that command's
  -v, --version       Show the version
`;

const MENU_KEYS = `In a menu: ↑↓ (or j k) move, PgUp PgDn and Home End jump, Enter chooses, q or Esc goes back.
When text is asked: Enter saves, Ctrl-C goes back without saving.`;

/** `jlm <command> --help` and `jlm help <command>`: what it does, its forms and options, and its keys. */
export const HELP: Record<Command, string> = {
  ui: `Usage: jlm ui

Opens the app in your browser, and starts the background service first if it is not running.
Where no browser can be opened (a server, a container), it prints the link to open yourself.

Options:
  --json              Print the link as JSON`,

  daemon: `Usage: jlm daemon

Runs the background service in this terminal: it reads new sessions every 10 minutes and learns on its
schedule. Ctrl-C stops it. While it runs, every jlm command that changes something goes through it.`,

  status: `Usage: jlm status

What was learned, what waits for you (suggestions to review, rules not applied yet, what only the app
decides), and whether the background service runs. It also says when learning is off, waits for a usage limit
or has used up its budget, and which settings could not be read.

Options:
  --json              Machine-readable output`,

  doctor: `Usage: jlm doctor

Checks Claude Code, Codex, Gemini CLI and the other agents, and the GitHub CLI: installed, signed in, and
the command that fixes what is missing. Exits 1 when no agent is ready to learn with.

Options:
  --json              Machine-readable output`,

  learn: `Usage: jlm learn

Reads new sessions and learns from them now, through your agent, as Run now does in the app. It can take a
few minutes. New suggestions then wait for you: jlm review.

Options:
  --json              Print the learning run as JSON`,

  review: `Usage:
  jlm review                          Go through the suggestions waiting for you, one at a time
  jlm review list                     List them, with their ids
  jlm review accept|skip|reject <id>  Decide one (the start of its id is enough)

The order is the app's: two suggestions that disagree, ones that contradict a rule you accepted, then new
rules, imported ones and red lines first. When you accepted something it ends by showing what an apply would
write, and writes it if you say yes. skip is "Not now": the suggestion leaves the Inbox, and comes back if you keep
saying it. reject is for good: it is never suggested again. Accepting one that contradicts your rule needs
the interactive review, which asks whether to replace that rule or keep both.

Keys, for each suggestion:
  a  accept            e  edit the wording, then accept
  s  not now           r  reject
  n  next (leave it)   q  quit (the rest wait for next time)
Two that disagree:
  1  keep the newer    2  keep the older    b  keep both
  s  not now (both)    r  reject both
Accepting one that contradicts your rule:
  r  replace your rule    k  keep both    c  cancel

Without a terminal, jlm review lists instead, and applies nothing.

Options:
  --json              Machine-readable output`,

  rules: `Usage:
  jlm rules [--here]               Choose a rule, then edit, hold back, send, rescope or delete it
  jlm rules list [--here]          List them, with their ids
  jlm rules hold <id>              Keep it in its playbook, but take it out of your agents
  jlm rules send <id>              Give a held-back rule to your agents again
  jlm rules delete <id> [--yes]    Delete it; learning will not suggest it again (asks first)

The start of an id is enough. Changes reach your agents with the next jlm apply.

${MENU_KEYS}

Without a terminal, jlm rules lists instead.

Options:
  --here              Only the rules that apply in this folder (held-back ones are marked)
  -y, --yes           Delete without asking (needed in scripts)
  --json              Machine-readable output`,

  add: `Usage: jlm add "<rule>" [--playbook <name>] [--type <type>] [--here]

Adds a rule of your own, accepted at once: no need to have said it four times. The words may come unquoted.
In a terminal it asks for what is missing: the words, the playbook, the type, and, inside a project
JustLikeMe knows, whether the rule is for every project or only this one. From a script or an agent nothing
is asked: --playbook is needed, the type is a rule, and it applies to every project.

The rule reaches your agents with the next jlm apply.

${MENU_KEYS}

Options:
  --playbook <name>   The playbook it goes in: its id or title, or the start of one
  --type <type>       rule, redline (something never to do), procedure (steps to follow) or setup
  --here              Only for this folder's project
  --json              Print the new rule as JSON

Example:
  jlm add "Never push to main without asking" --playbook workstyle --type redline`,

  config: `Usage:
  jlm config                          Choose a setting, then its value
  jlm config list                     Every setting, its value and what it does
  jlm config get <setting>            One setting's value
  jlm config set <setting> <value>    Change one

The settings are the app's (Settings → Learning, Agents, General), by their key: minQuotes, learnEveryHours,
agents.cursor.rules and so on. Switches take true or false (on, off); none empties an optional setting,
such as model or monthlyBudgetUsd, which then goes back to its default.

${MENU_KEYS}

Without a terminal, jlm config lists instead.

Options:
  --json              Machine-readable output

Example:
  jlm config set minQuotes 3`,

  export: `Usage: jlm export [<playbook> ...] [--out <folder>] [--force]

Saves each playbook named, by its id or title (or the start of one), as a readable Markdown file: release.md. Without a name,
every playbook with rules. Your quotes and folders are never in it. Rules for a project with no GitHub
name are left out, and secrets are removed; it lists both, so read the file before you give it away.

Options:
  --out <folder>      Where to save (this folder unless you say)
  --force             Replace files that are there already
  --json              Machine-readable output

Example:
  jlm export release "Work style" --out ~/Desktop`,

  import: `Usage: jlm import <file> ... [--into <playbook>] [--dry-run]

Puts an exported playbook's rules in your Inbox. None is a rule until you accept it: jlm review. They go in
your playbook of the same name, which is made if you have none. Rules you already have or turned down are
skipped, and so are rules for projects that are not on this computer.

Options:
  --into <playbook>   The playbook to put them in instead: its id or title
  --dry-run           Only show what would be added and skipped
  --json              Machine-readable output`,

  apply: `Usage: jlm apply [--dry-run]

Writes your accepted rules where your agents read them: their rules files and skills. It prints an id for
jlm undo. --dry-run shows the changes as a diff and writes nothing. Files it could not write are listed with
the reason, and it exits 1.

Options:
  --dry-run           Only show what would change
  --json              Machine-readable output`,

  undo: `Usage: jlm undo <applyId>

Puts back the files an apply changed. In a file you edited since, only JustLikeMe's part goes back. One a later
apply wrote again, or that cannot be read or written now, stays as it is and is listed. With Decide for me on,
the rules it takes out are held back, so they are not written again (jlm rules sends one again). Without an
id it lists the recent applies.

Options:
  --json              Machine-readable output`,

  upgrade: `Usage: jlm upgrade [--check]

Upgrades jlm and its web UI to the newest version, restarts a background service it started, and updates
the desktop app if it is open.

Options:
  --check             Only look for a newer version
  --json              Machine-readable output`,

  uninstall: `Usage: jlm uninstall [--keep-data] [--yes]

Takes out everything JustLikeMe wrote for your agents (only where its marker is still there), stops it
opening at login, and deletes its data. Quit the app or jlm daemon first. It asks first in a terminal.

Options:
  --keep-data         Keep your rules, playbooks and history
  -y, --yes           Do not ask (needed in scripts)
  --json              Machine-readable output`,
};
