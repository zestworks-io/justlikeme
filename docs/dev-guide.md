# Developer guide

How to build, run, test and release JustLikeMe. Read [ARCHITECTURE.md](../ARCHITECTURE.md) first for how the pieces
fit, and [CONTRIBUTING.md](../CONTRIBUTING.md) for the rules a pull request follows. This guide is the hands-on part.

- [The repository](#the-repository)
- [Set up](#set-up)
- [Run it while you work](#run-it-while-you-work)
- [Test](#test)
- [Common changes](#common-changes)
- [Build](#build)
- [Release](#release)
- [CI](#ci)

## The repository

```
packages/core     everything that does work: session readers, learning, playbooks, apply, scheduler, HTTP server
packages/ui       the React app (Vite); talks to core over HTTP only
packages/cli      the `jlm` command, published to npm as `justlikeme`; bundles the UI
apps/desktop      the Tauri 2 shell: runs core as a sidecar, shows the UI, tray, updates
scripts/          notices.mjs (license notices for a build), test-linux.sh
.github/          CI, release, Dependabot, issue templates, README images
docs/             these guides and their screenshots
```

A running JustLikeMe is one background service (core's HTTP server, started by the desktop app, `jlm ui` or
`jlm daemon`). It writes its port and a random token to `daemon.json` in its data folder: `~/.justlikeme`, or
`%APPDATA%\JustLikeMe` on Windows, or wherever `JLM_HOME` points.

## Set up

You need:

- **Node.js**: the version in `.node-version`. The tests need 22.22.2 or a later 22, 24.15 or later, or 26 and up;
  the published CLI runs on 22.13 and up.
- **pnpm 12**: `corepack enable` gives you the exact version pinned in `package.json`.
- **Rust (stable)** and the [Tauri prerequisites](https://v2.tauri.app/start/prerequisites/), only for the desktop app.

```sh
git clone https://github.com/zestworks-io/justlikeme.git
cd justlikeme
pnpm install
pnpm typecheck
pnpm test
```

## Run it while you work

**Keep development away from your real data.** Point `JLM_HOME` at a scratch folder, and the service you start
keeps its database, playbooks and settings there instead of `~/.justlikeme`:

```sh
export JLM_HOME=/tmp/jlm-dev
```

It still *reads* your real agent sessions, and *Run now* or scheduled learning sends excerpts through your real agent,
as the app does. Turn off Settings → Learning → *Learn from new sessions on its own* in a scratch setup if you don't
want that. Apply writes into your real agent files unless you also point the agents' own variables elsewhere
(`CLAUDE_CONFIG_DIR`, `CODEX_HOME`, `GEMINI_CLI_HOME`, `COPILOT_HOME`).

**The CLI and service from source:**

```sh
pnpm --filter justlikeme build        # builds the UI, then packages/cli/dist/jlm.mjs
node packages/cli/dist/jlm.mjs daemon # the service, in the foreground (Ctrl-C stops it)
node packages/cli/dist/jlm.mjs ui     # or: start it in the background and open the app
```

**The UI with hot reload.** With a service running (above, or the desktop app), start Vite:

```sh
pnpm --filter @justlikeme/ui dev
```

It finds the running service through `daemon.json` (honoring `JLM_HOME`), passes `/api` on to it, and prints the
link to open, with the token:

```
  JustLikeMe service on port 55148. Open: http://localhost:5173/#token=…
```

If no service was running when Vite started, start one and restart Vite.

**The desktop app:**

```sh
pnpm --filter @justlikeme/desktop tauri dev
pnpm --filter @justlikeme/desktop smoke   # builds a debug app and checks that it starts and quits cleanly
```

The app allows one instance at a time, so quit JustLikeMe before `tauri dev` or the smoke test: a second copy hands
over to the one already open and exits. `smoke --no-build` reuses the last debug build.

## Test

```sh
pnpm test                                                        # every package
pnpm --filter @justlikeme/core exec vitest run test/db.test.ts   # one file
pnpm --filter @justlikeme/core exec vitest run -t "undo"         # tests whose name matches
pnpm typecheck                                                   # tsc --noEmit, every package
scripts/test-linux.sh                                            # typecheck + tests on Linux, in Docker
```

- Tests never touch your real agent folders or call a real model. Use a temporary `JLM_HOME`, the fixtures in
  `packages/core/test/fixtures`, and `setExec` or a fake runner for agent CLIs.
- Results must not depend on what's installed on your machine: CI has no agent CLIs.
- The CLI's interactive screens (`jlm review`, `rules`, `add`, `config`) are tested end to end in a pseudo-terminal:
  `packages/cli/test/interactive.test.ts` runs the built `jlm` through `test/drive_tty.py`, which waits for text on
  the screen and then presses keys. It needs `python3` and a POSIX system, and is skipped elsewhere (Windows). Wait for
  a menu's last line (`q back`) before pressing keys in it: keys sent before a menu reads them are lost.
- CI runs on macOS, Windows and Linux. Paths are where the platforms differ most: Windows has drive letters,
  backslashes and 8.3 short names (`C:\Users\RUNNER~1`), and no POSIX file modes. Compare paths after `realpath`, and
  take the platform as a parameter where behavior differs so it can be tested anywhere.
- UI tests run in jsdom, with `fetch` answered per test (see `packages/ui/test/playbooks-own.test.tsx`).
- The process-tree tests in `exec.test.ts` time real processes and can be slow on a busy machine. Rerun before
  digging in.

## Common changes

### A string in the app

Text in the UI is English, passed through `t()`. The English is the key:

```tsx
import { t } from '../i18n';
<p>{t('Rules your agents are not following')}</p>
<p>{t('{n} more waiting', { n })}</p>
```

Add the translation to every dictionary in `packages/ui/src/i18n/`:

- Simplified Chinese is split by area (`zh-common.ts`, `zh-pages.ts`…).
- The others are one file each: `zh-TW.ts`, `ja.ts`, `ko.ts`, `es.ts`.

`packages/ui/test/i18n.test.ts` fails if any dictionary lacks a string, or keeps one the code no longer uses. It also
checks that every `{placeholder}` survives translation.

Counts use `plural(n, 'rule')` from `format.ts`; give both forms (`'rule'`, `'rules'`) a translation. A language that
puts the number elsewhere writes `{n}` in the noun (`'규칙 {n}개'`). Lists use `list(names)`, which joins them with the
language's own separator.

### A language

1. Add its code to `LANGS` in `packages/ui/src/i18n.ts`, with its name in `LANG_NAMES` (written in itself), its BCP
   47 tag in `TAGS`, and a loader in `LOADERS`. Add it to `CJK_STOP` if its sentences end in `。` with no space between.
2. Add a dictionary `packages/ui/src/i18n/<code>.ts` exporting `DICT`, with every key (the test lists what's
   missing).
3. Add the code to `LANGUAGES` in `packages/core/src/config.ts`, so the setting saves.
4. Optionally, a translated `README.<code>.md`, linked from the language bar at the top of every README.

### A setting

1. Add it to `ConfigSchema` in `packages/core/src/config.ts` with a default, so older config files still load.
   Unknown or out-of-range values should fall back rather than fail the whole file.
2. Show it in Settings: `packages/ui/src/components/LearningSettings.tsx` (learning), or `pages/Settings.tsx`
   (general). Use the app's `Select`, `Switch` and `Row` components. List it for `jlm config` in
   `packages/cli/src/settings.ts`.
3. Test the schema (`packages/core/test/config.test.ts`) and the control.

### A prompt

What the user can edit is listed in `packages/core/src/distill/prompts.ts`; the text around it is in the `…Template`
function beside each call. Keep anything the code parses or enforces out of the editable parts.
`packages/core/test/prompts.test.ts` compares the default prompts with `test/fixtures/prompts`: after an intended change,
update them with `vitest run test/prompts.test.ts -u`. People who edited a part whose default changes are shown the
difference. A new part needs its name in `packages/ui/src/components/PromptSettings.tsx`.

### An agent

See [Adding an agent](../CONTRIBUTING.md#adding-an-agent). Each agent is one descriptor plus a session reader with a
fixture-based test.

### The database

Add a nullable column to `COLUMNS`, or a table or index to `ADDED`, in `packages/core/src/db.ts`. Anything else is a new
entry at the end of `MIGRATIONS`, with a test.

## Build

| What | Command | Output |
|---|---|---|
| UI | `pnpm --filter @justlikeme/ui build` | `packages/ui/dist` |
| CLI (npm package) | `pnpm --filter justlikeme build` | `packages/cli/dist/jlm.mjs`, `dist/ui` (with license notices) |
| Desktop app | `pnpm --filter @justlikeme/desktop tauri build` | `apps/desktop/src-tauri/target/release/bundle/` |

The desktop build first builds the UI and the core sidecar (`packages/core/scripts/build-sidecar.mjs`, a
single-executable Node build), then writes the license notices.

On macOS, set `APPLE_SIGNING_IDENTITY` to a certificate in your keychain to sign a local build. Signing keeps macOS
folder-access answers across rebuilds. Without `TAURI_SIGNING_PRIVATE_KEY`, the build ends with *A public key has been
found, but no private key*. That only means the updater files weren't signed; the app bundle is fine for local use.

```sh
APPLE_SIGNING_IDENTITY="Apple Development: …" pnpm --filter @justlikeme/desktop tauri build --bundles app
```

## Release

Releases are built by `.github/workflows/release.yml` when a `v*` tag is pushed.

1. **Bump the version** everywhere it appears:
   - `packages/{core,ui,cli}/package.json` and `apps/desktop/package.json`;
   - `apps/desktop/src-tauri/tauri.conf.json` and `apps/desktop/src-tauri/Cargo.toml`;
   - the version badge in every `README*.md`.
2. **Tag and push:** `git tag v0.2.0 && git push origin v0.2.0`. A tag with a `-` (`v0.2.0-beta.1`) is a prerelease,
   published to npm under the `next` tag.
3. **The workflow:**
   - **preflight** checks the updater public key is set, every version field is the tag's and every README's version
     badge matches, then waits (up to an hour) for the commit's CI run and stops unless it passed. So the commit must be
     on `main`; pushing it together with the tag is fine. After a CI failure that is not the code's, re-run CI, then
     the release;
   - **desktop** builds for macOS (Apple Silicon and Intel, signed ad hoc, not by Apple), Windows and Linux (not signed),
     and uploads to a **draft** GitHub release with the updater's `latest.json`;
   - **npm** publishes `justlikeme` with provenance.
4. **Publish the draft** release on GitHub once you've checked it. Installed apps see the update within a day, or on their next launch.

The repository needs two secrets, for updates: `TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`.
The macOS app is signed ad hoc, not by Apple, so there are no Apple secrets. npm needs no token: the workflow publishes
through npm's Trusted Publishing. Publish the first version by hand (`pnpm --filter justlikeme build`, then
`pnpm --filter justlikeme pack` and `npm publish justlikeme-<version>.tgz --access public`), then on npmjs.com open the
package → Settings → Trusted Publisher, and add GitHub Actions with `zestworks-io`, `justlikeme` and `release.yml`.

Generate the updater key pair once with `pnpm --filter @justlikeme/desktop tauri signer generate`. Put the public key
in `plugins.updater.pubkey` in `tauri.conf.json`; until then, preflight stops the release.

## CI

`.github/workflows/ci.yml` runs on every push to `main` and every pull request:

- **test:** `pnpm lint`, `pnpm typecheck` and `pnpm test` on macOS, Windows and Linux;
- **desktop-smoke:** builds the app and launches it on macOS, Windows and Linux (under a virtual display): Quit stops
  the background service cleanly, a killed app's service stops by itself, an app that finds another service
  running leaves it alone, and a service that dies is started again. On Linux also `cargo test`, and `cargo check` of
  the updater code, which debug builds leave out.

A newer push to the same branch cancels the older run.

Dependabot (`.github/dependabot.yml`) opens weekly updates for npm, Cargo and GitHub Actions. It skips major
`@types/node` updates: the types stay on the oldest Node the app supports, so code can't use newer APIs. GitHub
Actions are pinned to a commit hash; when bumping one, check that the hash is the release's tag, and read its
changelog for renamed inputs.
