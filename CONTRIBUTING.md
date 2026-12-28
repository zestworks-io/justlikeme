# Contributing

Thanks for helping. Bug reports, agent-format updates and pull requests are all welcome. Please read
[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md); security problems go to [SECURITY.md](SECURITY.md), not to issues.

## Setup

You need Node.js (the version in `.node-version`; the tests need 22.22.2 or a later 22, 24.15 or a later 24, or 26 and up (jsdom's range); the published CLI itself runs on 22.13 and up), pnpm 12 (`corepack enable` gives you the exact version in `package.json`), and, for the desktop app,
Rust (stable) with the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/).

```
pnpm install                                   # also turns on the pre-commit hook (.githooks)
pnpm lint                                      # oxlint (.oxlintrc.json)
pnpm typecheck                                 # tsc --noEmit for every package
pnpm test                                      # all tests (vitest)
pnpm --filter @justlikeme/core exec vitest run test/db.test.ts   # one file
scripts/test-linux.sh                          # typecheck + tests on Linux, in Docker
pnpm --filter @justlikeme/ui dev               # UI with hot reload
node packages/cli/build.mjs && node packages/cli/dist/jlm.mjs ui   # the CLI from source
pnpm --filter @justlikeme/desktop tauri dev    # desktop app
node apps/desktop/scripts/smoke.mjs            # desktop smoke test
```

The pre-commit hook lints the staged files and type-checks every package (about two seconds); the tests are left
to you and to CI. `git commit --no-verify` skips it once. Unused variables and imports fail the type check. An
intended exception to a lint rule gets an `oxlint-disable-next-line` comment that says why.

Set `JLM_HOME` to a scratch folder to keep a development daemon away from your real data in `~/.justlikeme`.

Read [ARCHITECTURE.md](ARCHITECTURE.md) first: it shows where each step (sources, indexer, distill, inbox, apply) lives.

## Tests

- Every change comes with a test, next to the existing ones in `packages/<pkg>/test/`.
- Tests never touch your real agent folders or call a real model. Every core test file already runs against a home
  of its own (`packages/core/test/setup-home.ts`); on top of that use a temporary `JLM_HOME`, fixtures in
  `packages/core/test/fixtures`, and `setExec` / a fake runner for agent CLIs.
- Results must not depend on what is installed on your computer (CI has no agent CLIs): stub detection.
- CI runs the tests on macOS, Windows and Linux. Before pushing a change to paths, processes or git, run
  `scripts/test-linux.sh`; Windows-only code paths are covered by CI.
- Platform-specific behavior (Windows paths, `ps`) takes the platform or file system as a parameter so it can be
  tested on any OS. CI runs on macOS, Windows and Linux.
- The process-tree tests in `exec.test.ts` time real processes and can be slow on a busy machine; rerun before
  digging in.

## Adding an agent

Each agent is one entry in `packages/core/src/agents/descriptors.ts`: its home, its global rules file, where its
project rules go, whether it has skills of its own or reads Claude Code's, how it takes path-limited rules, and its
session reader.

1. Add a path helper for its home to `packages/core/src/paths.ts` (honor the agent's own environment variable if it
   has one).
2. Write its session reader in `packages/core/src/sources/`: implement the `Source` interface (`home()`,
   `files(home)`, `parse(file)`, and `stat(file)` when its sessions are not one file each). Return only the messages
   the user typed, with `isOriginal: true`, and on them the files the agent edited (via `sources/edits.ts`).
3. Add its key to `AGENT_KEY_LIST` (`descriptors.ts`) and `AgentId` (`types.ts`), and its entry to `AGENTS` in `descriptors.ts` with
   `source` set: the source registry, the config's per-agent switches and the Agents page all follow from it.
4. Add a fixture-based test next to the existing ones (`codex.test.ts`, `gemini.test.ts`, …), with a small redacted
   sample of the real format in `test/fixtures/`.
5. Document where it is read from in README.md and PRIVACY.md.

If an agent changes its format, open an issue with the *An agent changed its format* template.

## Commits and pull requests

- One logical change per pull request; keep unrelated cleanups out.
- Commit messages: a short imperative subject with a scope prefix when it helps (`core: …`, `ui: …`, `desktop: …`,
  `infra: …`), and a body that says why.
- Code style: follow the file you are in. Comments are short and say why, not what.
- Anything that writes into a user's files goes through apply (diff, backup, undo). Anything that sends data
  anywhere new needs an update to PRIVACY.md.
- `pnpm lint`, `pnpm typecheck` and `pnpm test` must pass. CI also builds the desktop app, runs its smoke test
  and its Rust tests (`cargo test`).
- Database schema changes: add a nullable column to `COLUMNS`, or a table or index to `ADDED`, in `packages/core/src/db.ts`;
  anything else is a new entry at the end of `MIGRATIONS`, with a test.
