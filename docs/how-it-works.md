# How it works, in detail

Every step, from what is read to which file each agent gets. For the short version see the
[README](../README.md#how-it-works); for a tour of the app, the [user guide](user-guide.md).

## 1. Read

New Claude Code, Codex, Gemini CLI, Cursor, GitHub Copilot, OpenCode, Kilo Code, Cline and Antigravity sessions are read every 10 minutes. Only messages you typed count; agent replies are used only to understand what you were correcting.

A project (its whole repo, with its GitHub review comments) or a single session can be left out on the Sessions page: what was said there is forgotten at once, also by a learning run going on, and no rules are written into a left-out project.

## 2. Distill

Every 4 hours by default (Settings → Learning → *Learn every*: 1, 2, 4, 6 or 12 hours, or once a day; *Run now* any time), your words are grouped and turned into candidate rules for your playbooks.

Everyone starts with the same built-in ones, in the order of a developer's day: design & UX, AI features, testing (mobile, web, backend), writing & docs, release, review & audit, and work style.

The set grows to fit how you work. Testing — Mobile holds iOS and Android together; a rule for one platform only is scoped to it, so it is written only into your iOS (or Android) projects.

Right after the first learning run, onboarding shows "Your playbooks": playbooks suggested from everything you said, plus the other built-ins (every one but Work style, which is always kept) ticked when something was found for them or your projects point to them; keep, rename or untick them. That ends setup, and the app opens on the inbox with the first suggestions.

After that, when several rules share a theme no playbook covers (piling up in Work style, or inside a playbook that has grown broad), learning suggests a new playbook in the inbox — create it (renamed if you like) and those rules move in, or say no thanks and it is never suggested again.

Each rule has a type (rule, procedure, setup, red line), a scope (everywhere, a platform, or one project), optionally the files it is about ("Only when working on" `packages/ui/**` or `**/*.test.ts`, suggested from the files your agent was editing when you said it) and the quotes that support it.

## 3. Review

Accept, edit, rescope or reject each candidate in the inbox. Only your own working standards are suggested: product decisions (what one app offers, its pricing, its screens) are left out.

Suggestions that overlap are combined into one short rule, so you never review the same thing twice. Something you said three times or fewer waits until you have said it a fourth time (red lines excepted; Settings → Learning changes how many mentions it takes).

The inbox is a list in groups beside the selected item, like a mail inbox: suggested playbooks, contradictions with a rule you accepted (you replace that rule or keep both, never by accident), rules your agents are not following, new rules grouped by playbook, then — folded — the ones an accepted rule already covers, rules that may be stale, and the ones waiting for more mentions.

A suggestion that only restates an accepted rule (one that applies at least as widely) goes into that rule on its own, as more quotes; the others it covers you merge one by one or all at once.

With more than 10 decisions waiting, they come 10 at a time, the most important first (contradictions, then the rest), and the sidebar badge counts what is left of the batch; *Show all* lists everything.

Select a row to see it in full; decide a new rule from its row (hover, or A / R; J / K move, X ticks; on a suggested playbook A creates it and R declines it), or tick several and accept or reject them together. On a narrow window the list and the item take turns. Each card shows the most pointed thing you said.

Rejected rules are never proposed again; your edits teach it too.

Rather not review this batch? The inbox's *Decide for me* button decides it once (or for good).

Rather not review at all? Set Settings → Learning → Review suggestions to *Decide for me*: after each learning run JustLikeMe accepts what it learned, merges repeats into your rules, creates suggested playbooks, takes firmer wording for rules that are not followed, and applies. Contradictions and stale rules still wait for you, and so does any suggestion with a link, a command, a setting (an environment variable or a flag), a credential path, or wording that is not from your own messages (it may have come from an agent reply or a paste), so text you did not write never reaches your agents unread. Each pass that did something is listed in Activity as *Decided for you*, and every rule can be deleted and every apply undone. An undo lasts: the rules that were new in that apply are held back (send them again from the Apply page), and nothing is applied by itself until there is something else to send.

## 4. Apply

Accepted rules go into a clearly marked section of `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` and `~/.gemini/GEMINI.md`, and each playbook becomes a skill for each of them (Codex's in `~/.agents/skills`, where Codex now looks; links an older version left in `~/.codex/skills` are taken out).

Project rules go into `CLAUDE.local.md`; Codex and Gemini CLI, which have no uncommitted project file, get them as project sections of their own file; Cursor, which reads `~/.claude/CLAUDE.md` and `~/.claude/skills` itself, gets an always-applied `.cursor/rules/justlikeme.mdc` per project.

GitHub Copilot gets `~/.copilot/copilot-instructions.md` (read by Copilot CLI; VS Code's in-editor agent reads `~/.claude/CLAUDE.md` instead, when `chat.useClaudeMdFile` is on).

OpenCode reads `~/.claude/CLAUDE.md` while it has no `~/.config/opencode/AGENTS.md` of its own; JustLikeMe leaves that so unless you choose *Give OpenCode its own file*, which carries over what you wrote in CLAUDE.md. Kilo Code does the same with `~/.config/kilo/AGENTS.md`; JustLikeMe never makes that file, and writes into it only when you have one.

Cline gets a file of its own, `~/.cline/rules/justlikeme.md`.

Antigravity reads `~/.gemini/GEMINI.md`, so that block stays written while Antigravity is on, even with Gemini CLI's switch off (Gemini CLI's skills are not linked for it). Copilot, OpenCode, Kilo Code and Cursor read Claude Code's skills, so they get no copy of their own.

A rule limited to files is written in each agent's own format: Claude Code's `.claude/rules/jlm-*.md` (`paths:`), a Cursor `.cursor/rules/justlikeme-*.mdc` (`globs:`), a Copilot `.instructions.md` (`applyTo:`); agents without one get it under a "When working on …:" heading.

`CLAUDE.local.md` and every project file of ours are kept out of git through the repo's own `.git/info/exclude`, never its tracked `.gitignore`. (On the Agents page, Claude Code and Codex share one switch, *Also write each project's CLAUDE.md* / *AGENTS.md*, that writes project rules into both of those files too; git usually tracks them.) Only agents installed on your computer are written for.

The Agents page (in the sidebar) lists every agent beside the one you select (installed ones first, a dot showing which need you): what it learns from, the exact files it reads your rules from (with a preview), rule changes waiting to reach it (review the diff and apply them for that agent only), anything wrong with a one-click fix, and two switches: learn from its sessions, and give it your rules (turning that off takes the rules out on the next apply).

Applying has its own page, **Apply** in the sidebar, whose badge counts the rules waiting to go in or come out (each one shows *Not applied yet* on Playbooks); the inbox shows a reminder with *Review and apply* (the first button once a batch is done or everything is decided) that opens it. Settings → Learning → *Apply accepted rules automatically* (off by default) does it for you about 30 seconds after your last change; an apply you undo stays undone.

Rules accepted or reworded one at a time can end up repeating or contradicting each other. After each learning run (only when a rule is new or changed, in one model call) your accepted rules are compared with each other, and the Apply page starts with what was found. Rules that say much the same come with one rule to replace them: edit it, then merge, and it keeps every quote behind the ones it replaces; or keep them separate. A pair that contradicts says why: edit, hold back or delete either, or keep both. Nothing is merged without you, also in *Decide for me*. When rules have changed since the last look, *Check now* compares them before you apply.

The page lists the rules it adds and which agents each one goes to (new, changed since they reached your agents, or only a new place), each of which you can edit, hold back (kept in its playbook but not sent, until you send it again) or delete before it goes out; the lines it removes, from which agents and why (held back, reworded or deleted, a project folder that is gone, and so on); and the agents written for, each of which can be stopped there.

You see the diff first, every earlier apply shows the rules it put in and took out, and every apply can be undone.

A file you edit between the preview and the apply keeps your edit: our section is put into it as it is then, and a whole file of ours you changed is skipped. A file that is not saved as UTF-8, or that cannot be read, is never written: the plan says so, and the other files still get your rules. Files are replaced in one step (a symlinked `~/.claude/CLAUDE.md` stays a symlink), and one apply runs at a time, whether from the app or `jlm`.

## 5. Is it working?

Once a rule reached your agents, saying it again means the agent is not following it. A rule you said again in two or more agent sessions that started after it was applied (in projects where it applies) shows in the inbox as *Not followed*, with the quotes and firmer wording the model suggests (asked once per wording, during learning). The model sees your other rules when it writes it, and a second call checks the result against them: wording that contradicts another rule is never offered.

Use that wording, make it a red line, edit it, or keep watching. Rewording a rule, changing its type or undoing the apply starts the count over.

## 6. Clean-up

A rule scoped to projects or a platform you have not worked in for 90 days (or whose project folder is gone), and that nobody said in that time, shows as *Possibly stale*: remove it, or keep it for another 90 days.

A rule for everywhere is offered only after 120 days without anyone saying it (counted from when you accepted it), as a check rather than a removal: a rule your agent follows is rarely repeated.

## Budget, model and history

Settings → Learning also holds a monthly learning budget, the model used for reading history, how long undecided suggestions stay in the Inbox (30 days by default) and how long Activity is kept (90 days by default; this month's always stays).

**Prompts.** What each kind of call is told (reading history, combining rules, comparing your rules, suggesting playbooks, firmer wording) is
shown in full in Settings → Prompts, and its judgement can be edited: what to learn and skip, what counts as the same
rule, and anything else you want to add. The rest is fixed, because the code reads or enforces it: rule types, the red line definition, limits, the answer
format. Edits are redacted like everything else that is sent. With none, the prompts are the built-in ones.

## Export and import

A playbook can be exported as one readable Markdown file and imported on another computer; all of them can be exported at once, one file each, and several files imported together. The file holds the rules only, with their type, scope and path limits: no quotes, ids or notes. Secrets, emails and phone numbers are redacted again, and a project is named by its GitHub `owner/repo`, which finds the importer's own checkout. A rule for a project with no GitHub name is left out, and the export says so. Imported rules arrive in the Inbox as suggestions under the file's name: learning does not merge or expire them, *Decide for me* leaves them to you, and nothing is a rule before you accept it. A rule whose scope can't be read, or that hides text from whoever reads the file (comments, invisible characters), is refused rather than guessed at. Emoji, and languages written with joining characters, are fine.

## Playbook files

Playbooks are plain Markdown in `~/.justlikeme/playbooks/`. Edit them by hand if you like; they keep working without JustLikeMe. On the Playbooks page, New playbook adds your own, and Edit playbook renames one, says what belongs in it (learning files suggestions by this) and when agents should use it (the line its skill is found by). Each section (red lines, rules, procedures, setups) has Edit all: its rules as rows of text and scope, added, removed or (procedures) reordered, with each kept rule's history looked after for you (a removed rule counts as deleted: it is not suggested again); Edit the whole file as text is there for notes and sections of your own. Any playbook can be deleted, its rules moving to the playbook you pick, except Work style: it takes what fits nowhere else, and it can be renamed. Playbooks from older versions that were merged (Testing — iOS and Android into Testing — Mobile, Docs into Writing & docs) move over on the first start, their files kept beside the others as `*.md.merged-*`; the next Apply replaces their skills.
