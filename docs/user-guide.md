# User guide

JustLikeMe reads what you say to your coding agents, notices the standards you keep repeating, and, once you agree,
writes them where every agent reads them. This guide walks through the app page by page and lists every `jlm`
command. For how each step works underneath, see [How it works, in detail](how-it-works.md); for what is
read and sent, see [PRIVACY.md](../PRIVACY.md).

The screenshots use made-up projects (`storefront`, `orders-api`, `field-app`).

- [Install and first run](#install-and-first-run)
- [Inbox: review what it learned](#inbox-review-what-it-learned)
- [Playbooks: your accepted rules](#playbooks-your-accepted-rules)
- [Apply: write the rules for your agents](#apply-write-the-rules-for-your-agents)
- [Agents](#agents)
- [Activity](#activity)
- [Sessions: search, and leave things out](#sessions-search-and-leave-things-out)
- [Settings](#settings)
- [Command line](#command-line)
- [Troubleshooting](#troubleshooting)
- [Uninstall](#uninstall)

## Install and first run

You need at least one of **Claude Code**, **Codex** or **Gemini CLI** installed and signed in: learning runs through
it. Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity are read and get your rules too, but can't run learning. The
GitHub CLI (`gh`) is optional, for learning from the review comments you write.

Get the desktop app from [Releases](https://github.com/zestworks-io/justlikeme/releases) (macOS, Windows, Linux), or
the command line from npm (Node.js 22.13 or later):

```sh
npm install -g justlikeme
jlm doctor   # which agents are found, and what to install or sign in to
jlm ui       # starts the background service and opens the app in your browser
```

`jlm doctor` prints one line per agent: `✓` when it's ready, `–` when it's not installed, `✗` when it's not signed in,
and the command that fixes it.

```
✓ Claude Code     2.1.339
– Codex           not installed  →  npm install -g @openai/codex  (or: brew install codex)
✗ GitHub CLI      not signed in  →  gh auth login
```

On first launch, setup finds your agent and reads your recent sessions on its own. Change how far back it reads or which
projects it learns from if you like, then click **Start learning** for the first learning pass. It then shows
**Your playbooks**: the areas your rules are filed under (design & UX, testing, release, work style…), with the ones
that fit what you said already ticked. Keep, rename or untick them and click **Finish**: the app opens on the Inbox,
where the first suggestions wait for you.

After that, JustLikeMe keeps running in the background. It reads new sessions every 10 minutes and learns from them
every 4 hours (you can change this in [Settings](#settings)).

## Inbox: review what it learned

![The Inbox: a new rule selected, with the quotes behind it; a suggested playbook and a contradiction listed beside it](images/inbox.png)

The Inbox holds everything that needs a decision, most important first:

- **Suggested playbooks:** several rules share a theme no playbook covers. *Create playbook* moves them in;
  *No thanks* means it is never suggested again.
- **Contradictions:** a new rule disagrees with one you accepted, or two suggestions disagree. Keep the one that's
  true now.
- **Not followed:** you said an applied rule again in two or more sessions, so your agent isn't following it. Take
  the firmer wording offered, make it a red line, or keep watching.
- **Imported rules**, under the name of the file they came from. They have no quotes.
- **New rules**, grouped by playbook. Each shows the quote it came from and how many times you said it.
- Folded at the bottom: suggestions an accepted rule already covers, rules that may be stale, and things you haven't
  said often enough yet (they wait for more mentions: 4 by default, set in Settings → Learning).

With more than 10 decisions waiting, they come **10 at a time**. The sidebar badge counts what is left of this
batch, and *Show all* lists everything.

![A contradiction: both sides shown, each with Accept, Edit and Reject](images/inbox-contradiction.png)

Select a row to see it in full on the right. From there you can:

- **Accept** it as it is, **Edit** the wording first, or **Reject** it: it's wrong, and it is never suggested again.
- Not sure yet? **Not now** hides it without teaching anything. If you keep saying it, it is suggested again; until
  then it waits, folded, under **Skipped** at the bottom of the Inbox, where you can put it back.
- Change its **scope**: all projects, a platform (iOS, Android…), or one project. You can also limit it to files,
  such as `packages/ui/**`.
- Move it to another **playbook**, or read its **quotes**, exactly what you said, under it. Click the quotes
  button to hide them; the next rule remembers.

Keyboard: <kbd>J</kbd> / <kbd>K</kbd> move, <kbd>A</kbd> accepts, <kbd>S</kbd> is *Not now*, <kbd>R</kbd> rejects,
<kbd>X</kbd> ticks a row so you can accept, set aside or reject several together. On a suggested playbook, <kbd>A</kbd> creates it and <kbd>R</kbd> declines it.

Rather not review this batch? **Decide for me** decides it once. To never review, set Settings → Learning → *Review
suggestions* to *Decide for me*. Contradictions and stale rules still wait for you. So does any suggestion with a link,
a command, a setting (an environment variable or a flag), a credential path, or wording that isn't from your own
messages: it may have come from an agent reply or something you pasted. Everything it decided is listed in Activity.

## Playbooks: your accepted rules

![Playbooks: accepted rules by area, each with its scope and quotes](images/playbooks.png)

Accepted rules live in playbooks, one per area. Each rule shows:

- its **type**: rule, procedure, setup or red line (something never to do);
- its **scope**: *All projects*, *Only orders-api*, a platform, or a set of files;
- how **sure** JustLikeMe is of it, when that is under 90%;
- its **quotes**.

What you can do here:

- **Edit** or **Delete** a rule, or change its scope from the dropdown.
- **Hold back** a rule to keep it in its playbook without sending it to your agents; it shows *Held back* until you
  choose **Send to agents**.
- **Open** a playbook to edit it as a whole: choose it in the list on the left, or click its name above its rules in
  **All**. *Edit all* edits a section as rows, and *Edit the whole file as text* is there for notes of your own.
- **New playbook** adds your own area. Say what belongs in it, and learning files matching suggestions there.
- **Export…** saves a playbook as a file, **Export all…** (in **All**) saves every one, and **Import playbook** reads
  one or several; see
  [Export and import a playbook](#export-and-import-a-playbook).

Playbooks are plain Markdown files in `~/.justlikeme/playbooks/`. You can edit them by hand or keep them in git, and
they keep working without JustLikeMe.

### Export and import a playbook

To give your rules to someone, or take them to another computer, open a playbook and choose **Export…**. It is saved
as one Markdown file anyone can read. Only the rules are in it, with their type and where they apply: never your
quotes or your notes. Before you save, it lists:

- rules **left out**, because their project has no GitHub name another computer could know it by;
- rules to **check**, because something private was removed from them or they name a folder on your computer.

To save every playbook with rules, open **All** and choose **Export all…**. You get one file per playbook, with the same
lists, grouped by playbook, and each file to read first. The desktop app asks for a folder, and asks again before it
replaces a file that is already there. In a browser (`jlm ui`) the files come as one download,
`justlikeme-playbooks.zip`: open it to get them out before importing them.

You can go on editing rules while an export is open: the files follow, and what is saved is always what is shown.

To use a file you were given, choose **Import playbook** on the Playbooks page. You see which rules are new, which
playbook they go in (yours of the same name, or a new one; you can pick another), and which are skipped and why: you
have the rule, it is in your Inbox or set aside, you turned it down before, its project is not on this computer, or
it can't be read safely. **Add to Inbox** puts the new ones at the top of your Inbox under the file's name. None is a
rule until you accept it, *Decide for me* leaves them to you, and they don't expire.

You can choose several files at once. Each is shown under its name with its own new and skipped rules; a rule that is in
two of them is added once, and a file that is not an exported playbook says so without stopping the others.

A file is a copy, not a link: later changes to the playbook need a new export.

## Apply: write the rules for your agents

Accepted rules reach your agents only when you **apply**, on the **Apply** page in the sidebar. Until you do, its
sidebar item and the **Apply to agents** button on Playbooks show how many rules are waiting (going into an agent's
file or coming out of one; with nothing waiting the button is off), each such rule shows *Not applied yet* on Playbooks (hover it to see which agents it goes
to), and the Inbox shows a
reminder with **Review and apply**. When you finish a batch or reach "You're all caught up", **Apply** is the first
button there. Each of these opens the Apply page: what goes out, rule by rule, then every file it will write, with the
exact diff:

![Apply preview: CLAUDE.md gets a marked JustLikeMe section; project files and skills listed below](images/apply-preview.png)

- Global rules go into a marked section of `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`.
  Your own text around that section is never changed.
- Project rules go into the project's `CLAUDE.local.md`, which is kept out of git through `.git/info/exclude`.
  Codex, Gemini CLI and GitHub Copilot, which have no such file, get them as a project section of their own rules
  file; Cursor gets a rule file in the project's `.cursor/rules`.
- Each playbook becomes a **skill** your agents load when it's relevant.

A line under the title sums it up: how many rules it adds, how many it removes, and how many files change; each part
jumps to its list.

**Repeats and contradictions** comes first when your accepted rules overlap. Settle these before you apply:

- **Merge into one rule** shows the wording that would replace two or more rules. Edit it if you like, then **Merge**;
  the quotes behind all of them are kept. **Keep separate** leaves them, and they are not offered again.
- **These contradict each other** says what cannot both be done. Edit, hold back or delete either rule there, or
  **Keep both as they are**.

Rules are compared after each learning run. When some are new or changed since, **Check now** compares them right away
(one model call on your plan).

**Adding to your agents** lists each rule the apply puts into an agent's file, with where it goes ("To Claude Code,
Codex"). A rule is marked *New*, or *Changed since it reached your agents*; one with no mark is already in some
files and goes to a new place, such as an agent you just turned on or a project that now matches it. Each one can be
managed right there:

- **Edit** changes its wording, where it applies or its playbook before it goes out.
- **Hold back** keeps it in its playbook but leaves it out of this apply and later ones. If your agents already had
  it, the apply takes it out of their files. Held rules are listed under **Held back**, each with **Send to agents**.
- **Delete** removes it for good (it asks first, and the rule won't be suggested again).

**Removing from your agents** lists the lines the apply removes from agents' files, from which agents, and why:

- *Held back*, or *Old wording or a deleted rule*.
- *Rules turned off for* an agent you stopped.
- *Project folder not found*: the project was moved or deleted. Hover the row for its full path. The rule stays in your
  playbook and still reaches the other projects it applies to.
- *Project left out* on Sessions.
- *No longer applies to* a project (or *everywhere*), *Now applies everywhere*, or *Moved to another file*: you changed
  where the rule applies.
- *Below the sureness set in Settings*.

Above the files, **Written for** names the agents getting rules; the **×** beside one stops giving it your rules (the same
switch as on the Agents page), and its rules come out of its files on that apply.

Skill links, and skills that were skipped, fold into one line each when there are 3 or more: click it to see them.

A *skipped* skill has a skill of the same name in its place that JustLikeMe did not make, often one left from an
earlier install. **Replace** puts yours there (**Replace all** does every one); the old one is kept, and undoing it
under Earlier applies brings it back.

The app lists every apply under **Earlier applies** (the newest 8, then **Show more**), with how many rules it put in and took out. Click one to see them: the rules it put into agents'
files and the ones it took out, each with the agents. **Undo** asks first, then puts every file back as it was before
that apply. A file a later apply wrote again is left alone, and the app tells you which ones: undo the later apply
first. So is one it cannot read or write now: fix that, then undo again. In a file you edited since, only our section goes
back; a file or project you deleted stays deleted. With *Decide for me* or *Apply accepted rules automatically* on, the rules that were
new in that apply are also held back, so they are not sent again by themselves; **Send to agents** does.

A file that is not saved as UTF-8 (Notepad and older PowerShell can save UTF-16) is skipped, as writing to it would damage
your text: save it as UTF-8, then apply again. Rules that only go into such a file, or one JustLikeMe cannot read, are
listed under **Can't be written yet**, and **Files** says what is wrong with it.

From the command line:

```sh
jlm apply --dry-run   # show the diff, write nothing
jlm apply             # write it; prints an apply id
jlm undo <applyId>    # put those files back
```

## Agents

![Agents: Claude Code selected, with its switches and the files it reads your rules from](images/agents.png)

The Agents page lists every supported agent, installed ones first. A dot marks the ones that need you. For the
selected agent you see:

- whether it's ready, needs you or isn't signed in, with its version;
- skills it isn't getting because another skill has the same name, with a link to the Apply page to replace them;
- rule changes waiting to reach it, with **Review changes** to apply them for that agent only;
- two switches: **Learn from its sessions**, and **Give it my rules** (turning that off takes your rules out on the
  next apply);
- **What it gets**: the exact files it reads your rules from, each with a **Preview** of the text it sees.

## Activity

![Activity: learning runs by day, what each read and found, and the tokens it used](images/activity.png)

A small chart shows how many new rules were found on each of the last 7 days, beside the runs, tokens and failures of
those days. Below it, Activity lists everything JustLikeMe did with your agent: each learning run, with what it read, the rules it found,
how long it took and the tokens it used. A run with nothing new to read calls no model and uses no tokens. A
run that compared your rules says how many could be merged or contradict each other. A line in amber says when part of a run didn't finish; a later one tries that part again. A failed run says what
to do about it. Open a run to read
everything it found, as it read when the run ended: contradictions, suggested playbooks, new rules, and the rules you
have that it found more evidence for. Each says what became of it since, with a link to it in your Inbox or playbook.
Search runs, by a rule's words too, or show only failed ones. **Schedule** lists every scheduled job, each
with **Run now**.

## Sessions: search, and leave things out

![Sessions: one session open, showing only what you typed, with a command to resume it](images/session.png)

Sessions lists everything JustLikeMe has read from your agents, by day. Search finds anything you said, and the
filters narrow it by project, agent, or whether it is learned from. Open a session to see your own messages (of the agent's
replies, only the end of the one before each message is kept, as context) and to copy a command that resumes it in its agent.

**Leaving things out.** Choose a project in the filter, then **Leave this project out**:

![Leave storefront out? What you said in it is forgotten, and rules stop being written into it](images/leave-out.png)

- What you said in it is forgotten, and nothing from it is learned again, in any of its folders.
- JustLikeMe stops writing rules into it. The next apply takes out what it wrote there.
- **Add project back** any time: it is read again, and its rules return with the next apply.

Leaving out a folder that contains other projects leaves them all out, and the confirmation names them. You can also
leave out a single session from its row.

## Settings

![Settings → Learning: schedule, history window, review mode and clean-up](images/settings-learning.png)

**General:** theme, language (English, 简体中文, 繁體中文, 日本語, 한국어, Español; your rules stay in the language you
wrote them in), and the open-source licenses. In the desktop app also: open at login, and **Remind me when something
waits for me** (on by default), a notification for suggestions to review and rules not applied yet, once a day at most
and only with counts. In **About**: **Check for updates once a day** (on by default; also at launch).

**Learning:**

| Setting | What it does | Default |
|---|---|---|
| Learn from new sessions on its own | Runs learning on a schedule. Off: sessions are still read, but no model is called, not by *Run now* either. | On |
| Learn every | 1, 2, 4, 6 or 12 hours, or once a day. *Run now* is never held back. | 4 hours |
| Read history from the last | Older sessions and review comments are not read. | 90 days |
| Catch up on learning when the computer wakes up | A missed run happens once, not once per missed hour. | On |
| Learn from my GitHub review comments | Reads the review comments you wrote, through your own `gh` login. | On |
| Skip what agents wrote as me | Leaves out review comments an agent or GitHub app posted with your account, and messages with a line starting with one of the *Agent markers* (`🤖`, `Generated with`, `Co-Authored-By:`, which you can edit). | On |
| Review suggestions | *I review them*, or *Decide for me*. | I review them |
| Apply accepted rules automatically | Applies what waits about 30 seconds after your last change, while JustLikeMe runs. An apply you undo stays undone. Not shown with *Decide for me*, which applies too. | Off |
| Suggest a rule after you have said it | Fewer mentions is sooner but noisier. Red lines are suggested the first time. | 4 times |
| Clear undecided suggestions after | Ones nothing new was said about. | 30 days |
| Clear Activity after | This month's runs always stay. | 90 days |

Settings → Learning also holds the agent learning runs through, the model it uses, and a monthly budget. When the
budget is used up, learning waits until next month and the Inbox says so. When your agent's own usage limit is reached,
learning goes on by itself about 5 hours later; the Inbox says when, and **Try now** (there, or in place of *Run now*)
tries sooner.

**Prompts:** what JustLikeMe tells the model, and how to change it. There are five: *Reading history* (what to learn,
what to skip, how to word a rule), *Combining rules* (repeats, related rules, contradictions, product decisions to
drop), *Comparing your rules* (which accepted rules to merge, contradictions), *Suggesting playbooks* and *Firmer wording*. Each opens with its editable parts filled in; **The whole prompt**
shows everything that is sent. The rest is fixed, because JustLikeMe needs it to read the answer.

- Press **Save** to use your text. Text you haven't saved is kept until you quit the app. **Reset to default** brings
  ours back.
- **Anything else**, in every prompt, is for instructions the other parts have no place for, such as "I mostly build
  games, so pay attention to performance habits". It starts empty, and wins where it differs from the parts above it.
- *What to skip* can be left empty, so nothing is skipped. Emptying *Related rules*, *Contradictions* or *Product
  decisions to drop* turns that check by the model off. Plainly opposite rules are still pointed out without it.
- **Try on recent messages** (Reading history) makes one model call that shows what your text would find in up to 40 of
  your newest messages. Nothing is added to your inbox; the call counts towards your budget and is listed in Activity.
- Changes apply to new messages and rules. For the ones already looked at, use **Rebuild from scratch…** (Reading
  history) or **Look again on the next run** (the others): suggestions waiting in
  your inbox, playbooks that could be split, or rules your agents don't follow. Both make more model calls.
- If an update changes a default you edited, your text stays in use. The prompt is marked *Default changed*, shows what
  changed, and lets you take the new one or keep yours.

## Command line

The `jlm` command comes with `npm install -g justlikeme`. It uses the same data as the app, and while the app (or
`jlm daemon`) is running, every command that changes something goes through it, so the app shows the change at once.

| Command | What it does |
|---|---|
| `jlm ui` | Start the background service if needed and open the app in your browser |
| `jlm daemon` | Run the background service in the foreground |
| `jlm status` | What was learned, what waits for you, whether learning is off or waiting, and whether the background service is running |
| `jlm doctor` | Check your agents and the GitHub CLI, and say what to install or sign in to |
| `jlm learn` | Read new sessions and learn from them now (like *Run now*) |
| `jlm review` | Go through the suggestions waiting for you in the terminal, one key each; see [Review in the terminal](#review-in-the-terminal) |
| `jlm review list` | List them with their ids, for `jlm review accept`, `skip` or `reject <id>` |
| `jlm rules [--here]` | Your accepted rules, to edit, hold back, send, rescope or delete; `--here`: only those that apply in this folder. See [Rules, add and settings in the terminal](#rules-add-and-settings-in-the-terminal) |
| `jlm rules list` | List them with their ids, for `jlm rules hold`, `send` or `delete <id>` (`delete` asks first; `--yes` skips that) |
| `jlm add "<rule>"` | Add a rule of your own, accepted at once; `--playbook`, `--type` and `--here` say where it goes |
| `jlm config` | Your settings, to change one; `config list`, `get <setting>` and `set <setting> <value>` for scripts |
| `jlm apply --dry-run` | Show what would be written, as a diff |
| `jlm apply` | Write it; prints an id for `jlm undo` |
| `jlm undo <applyId>` | Put an apply's files back; without an id, lists the recent applies |
| `jlm export [<playbook>…]` | Save playbooks as files (all with rules when none is named); `--out <folder>`, `--force` to replace files. See [Export and import a playbook](#export-and-import-a-playbook) |
| `jlm import <file>…` | Put an exported playbook's rules in your Inbox; `--dry-run` only shows them, `--into <playbook>` picks where they go |
| `jlm upgrade [--check]` | Upgrade `jlm` with its web UI, and the desktop app if it's open; `--check` only looks. See [Upgrade](#upgrade) |
| `jlm uninstall [--keep-data]` | Remove everything JustLikeMe wrote; asks first (`--yes` skips that); see [Uninstall](#uninstall) |

Every command but `daemon` takes `--json` for machine-readable output, and all take `-h` / `--help`, which shows that command's forms, options and keys (`jlm help <command>` too); `jlm --version`
prints the version. An option or argument a command doesn't know stops it before it does anything. With `--json`, a
command that can't run prints `{"error": "…"}`.

Exit codes: `0` on success, `1` when something failed or was skipped (an apply with files it couldn't write, an undo
that left files, a learning run that failed, or `doctor` finding no agent ready to learn with), `2` for a usage error.

```sh
$ jlm status
Rules    15 (2 not applied yet: jlm apply)
Inbox    1 suggestion to review (jlm review)
Quotes   22 from your sessions
Service  running on port 65272

$ jlm apply --dry-run
/Users/you/.claude/CLAUDE.md (rules section) +1
  … 12 unchanged lines
  ### Work style
  - Plan before building.
+ - Red line: Ask before deleting files you did not create.
  <!-- justlikeme:end -->

1 file would change. Nothing was written: run jlm apply to write it.
```

### Review in the terminal

`jlm review` asks the Inbox's decisions one at a time, in the same order as the app: suggestions that disagree, ones
that contradict a rule you accepted, then new rules, imported ones and red lines first. Each shows its type, playbook, scope, how many
quotes back it and the strongest one.

```
$ jlm review
3 decisions waiting. One key each; q stops, and the rest wait for next time.

1/3
Red line · Work style · All projects · 4 quotes
Never push to the remote without explicit approval.
"don't push until I say so, I want to look at the diff first"
a accept   e edit   s not now   r reject   n next   q quit
✓ Accepted.
```

- **a** accepts it, and **e** lets you edit the wording first (Enter saves, Ctrl-C goes back).
- **s** is *Not now*: it leaves the Inbox and comes back if you keep saying it. **r** rejects it for good.
- **n** leaves it for next time, and **q** (or Ctrl-C) stops.
- Accepting one that contradicts your rule asks whether to **replace** that rule or **keep both**. For two
  suggestions that disagree, **1** keeps the newer, **2** the older, **b** both.

Suggested playbooks, rules your agents are not following, and suggestions a rule already covers are decided in the
app; `jlm review` says when any wait there. Without a terminal (in a script, or from an agent), `jlm review` lists
instead, and `jlm review accept|skip|reject <id>` decides one by its id or the start of it.

When you accepted something, `jlm review` ends by showing what an apply would write and asks *Write this to your agents
now?*: **y** writes it, as `jlm apply` does, and Enter leaves it for later.

### Rules, add and settings in the terminal

In a terminal, `jlm rules`, `jlm add` and `jlm config` ask for what they need with menus: move with ↑ and ↓, choose
with Enter, and go back with q or Escape. From a script or an agent nothing is asked: give everything on the command
line.

- **`jlm rules`** lists your accepted rules, with each one's type, playbook and scope. Choose one to edit its wording, hold it back
  (it stays in its playbook but is not sent to your agents) or send it again, change where it applies, or delete it.
  Deleting means learning won't suggest it again. `--here` shows only the rules that apply in the current folder (held-back ones are marked).
- **`jlm add "Keep pull requests under 400 lines"`** adds a rule of your own, accepted at once, with no need to
  have said it four times. It asks for the playbook and the type (rule, red line, procedure or setup), and, inside a
  project JustLikeMe knows, whether it is for every project or only this one. From a script, `--playbook` is needed
  (an id or a title, or the start of one); the type defaults to a rule and the scope to every project, or this project with
  `--here`. Your agents can run it too, when you tell one to remember something.
- **`jlm config`** lists every setting from Settings, with its value. Choose one to change it: a switch or a choice
  from a menu, a number or text typed. `jlm config set minQuotes 3` does the same from a script; `none` empties an optional setting such as
  `model` or `monthlyBudgetUsd`, which then goes back to its default. `jlm config set learn false` turns learning off, and
  `jlm config set remind false` the daily reminder.

Added and changed rules reach your agents with the next `jlm apply`.

## Troubleshooting

| You see | Do this |
|---|---|
| *Claude Code is signed out, so learning cannot run* | Run `claude auth login` (or the command shown), then *Run now*. |
| *…its command is not found* | Install the agent (`jlm doctor` prints the command), or choose another one in Settings → Learning. |
| *The GitHub CLI is not signed in* | Run `gh auth login`, or turn off *Learn from my GitHub review comments*. |
| *This month's learning budget is used up* | Raise the budget in Settings → Learning, or wait for next month. |
| *Back to the default, as what was saved could not be read* | `config.json` had a value JustLikeMe does not know. Set the settings it names again. |
| *JustLikeMe's service is not answering* | The window reconnects by itself once the background service is back. If it stays, quit and reopen the app, or run `jlm ui` and use the window it opens. |
| *Not saved: a rule here changed since you opened this* | The rule was changed elsewhere (another window, the terminal, *Decide for me*). What you typed is still there: look it over and save again. |
| A rule keeps showing as *Not followed* | Take the firmer wording it offers, or make it a red line. |
| macOS says it *could not verify* JustLikeMe | The app isn't signed by Apple yet. Open System Settings → Privacy & Security and choose **Open Anyway** (once). |
| A folder stays blocked after an update, though its switch is on | macOS ties folder access to the exact build of an app not signed by Apple. In the app's notice choose **Open System Settings**, then turn JustLikeMe off and on again under Files & Folders. |
| Windows SmartScreen blocks the installer | Early builds are unsigned: choose **More info → Run anyway**. |
| Something else | `jlm doctor`, then [open an issue](https://github.com/zestworks-io/justlikeme/issues/new/choose) with its output. |

## Upgrade

```sh
jlm upgrade --check   # is there a newer version?
jlm upgrade           # install it
```

- **`jlm` and its web UI** come in one package. It is upgraded with the package manager you installed it with (npm, pnpm,
  yarn, bun or Volta). If `jlm ui` started the background service, the service starts again on the new version; one you
  run yourself with `jlm daemon` is left for you to restart.
- **The desktop app**, when it's open, downloads the new version, checks its signature, then restarts. When it's closed,
  open it: it finds the update by itself and offers *Restart to install*.

While learning is running, `jlm upgrade` stops and asks you to try again later, because a restart would cut it short.
Versions up to 0.2.0 don't have the command: run `npm install -g justlikeme@latest` once, and update the desktop app
from Settings → About.

## Uninstall

```sh
jlm uninstall              # remove what it wrote, stop it opening at login, delete ~/.justlikeme
jlm uninstall --keep-data  # the same, but keep your rules, playbooks and history
```

Quit the app first. In a terminal it asks before it removes anything; `--yes` skips that, and a script needs it.
Uninstall takes out every section, rule file, skill link and ignore line an apply wrote, but only where JustLikeMe's
marker is still there: a file you have since made your own is listed as left behind, not touched. A skill of yours that
**Replace** set aside goes back in its place; if it cannot, `~/.justlikeme` is kept and the skill's place in it is listed.
Then move the app itself to the Trash.
