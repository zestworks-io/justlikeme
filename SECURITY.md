# Security policy

## Reporting a vulnerability

Please report security problems privately, through GitHub's
[private vulnerability reporting](https://github.com/zestworks-io/justlikeme/security/advisories/new)
(Security → Advisories → Report a vulnerability). Do not open a public issue or pull request for them.

Include what an attacker can do, the steps to reproduce, and the version you run (the release you installed, or `npm ls -g justlikeme` for the CLI).
We aim to acknowledge a report within a week, agree on a fix and a disclosure date with you, and credit you in the
advisory unless you prefer otherwise.

Only the latest release gets security fixes.

## Threat model

JustLikeMe runs locally, under your user account. What matters most:

- **The local server.** The daemon serves an HTTP API and the UI on `127.0.0.1` (never another interface) on a
  random port. Every request must carry a random per-start token (`x-jlm-token`, or `?token=` for the event stream).
  The token is in `daemon.json` (mode 0600) in the data folder, which is itself owner-only (0700). In scope: anything
  that lets another local user, a web page in your browser (CSRF, DNS rebinding, CORS), or another origin reach the
  API without the token, or leaks the token.
- **Writes into your dotfiles.** Apply writes into your agents' rule files (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`,
  `~/.gemini/GEMINI.md`, `~/.copilot/copilot-instructions.md`, …), project rule files and skill links. In scope:
  writing outside the marked section or the intended files, following a symlink somewhere unintended, losing what
  you wrote, or an undo that does not restore.
- **Untrusted text reaching your agents.** Rules come from your own messages and review comments, distilled by a model
  run with its tools disabled (Codex cannot turn them off: it runs in a read-only sandbox, with no writes and no
  network). In scope: a way for text you did not write (an agent reply, pasted content, a pull request from someone
  else) to become a rule without your approval, or for a learning run to write files, reach the network, or (other
  than Codex reading files) run tools or commands.
- **Secrets.** Messages are redacted before they are stored or sent. A secret pattern that slips through is worth
  reporting, though redaction is best effort by nature.
- **The desktop app.** The webview has a strict Content Security Policy and only talks to the local daemon. Updates are
  verified against the release signing key before you are offered to install them.

Out of scope: an attacker who already runs code as your user (they can read your agents' files directly), and the
behavior of the agent CLIs themselves (`claude`, `codex`, `gemini`, `gh`): report those to their vendors.
