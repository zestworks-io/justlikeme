/**
 * Starts JustLikeMe on made-up data, for screenshots (the README's) and for trying the interface without your own
 * sessions:
 *
 *   pnpm --filter @justlikeme/ui build && npx tsx scripts/demo.ts
 *
 * Everything lives in a new temp folder: its own data folder, and an empty home for every agent, so nothing on this
 * computer is read and nothing is changed. Nothing learns on a schedule (no ticks), and learning needs an agent the
 * demo home has never signed in to. Prints the address to open; Ctrl+C stops it.
 */
import { mkdirSync, mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-demo-')));
Object.assign(process.env, {
  // Windows reads the home folder from USERPROFILE and app data from APPDATA / LOCALAPPDATA, not HOME.
  USERPROFILE: join(root, 'home'), APPDATA: join(root, 'appdata'), LOCALAPPDATA: join(root, 'localappdata'),
  HOME: join(root, 'home'), JLM_HOME: join(root, 'home', '.justlikeme'), CLAUDE_CONFIG_DIR: join(root, 'home', '.claude'), CODEX_HOME: join(root, 'home', '.codex'),
  GEMINI_CLI_HOME: join(root, 'home'), COPILOT_HOME: join(root, 'home', '.copilot'), XDG_CONFIG_HOME: join(root, 'home', '.config'), XDG_DATA_HOME: join(root, 'home', '.local', 'share'),
});
// An agent counts as installed when its folder exists, so Apply writes for these (Gemini CLI's is the tmp folder).
for (const dir of ['.claude', '.codex', '.gemini/tmp', '.cursor', '.copilot']) mkdirSync(join(root, 'home', dir), { recursive: true });

// Imported after the environment is set: paths are read from it.
const { openDb } = await import('../src/db.js');
const { PlaybookStore } = await import('../src/playbooks/store.js');
const { startDaemon } = await import('../src/daemon.js');

const day = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const shop = join(root, 'home', 'code', 'storefront');
const api = join(root, 'home', 'code', 'orders-api');
const app = join(root, 'home', 'code', 'field-app');

/** What the developer said to their agents: [id, project, days ago, text, the agent message it replied to]. */
const EVIDENCE: [string, string, number, string, string?][] = [
  ['e1', shop, 9, "you said it's fixed but you didn't run the tests again. run them before you tell me it's done"],
  ['e2', api, 6, 'paste the test command you ran and its output, not just "tests pass"', 'All tests pass, the fix is ready.'],
  ['e3', app, 2, 'did you actually run it? run the suite first, then tell me'],
  ['e4', shop, 12, 'release notes: what changed for users, in plain words. no ticket numbers, no internal names'],
  ['e5', api, 4, 'too long again. three bullets max and thank the people who reported it'],
  ['e6', api, 8, 'never force push to main. open a PR even for a one-line fix'],
  ['e7', shop, 3, "don't push to main directly, I want a PR so CI runs"],
  ['e8', app, 5, 'check it on a real phone, not only the simulator. the camera flow behaves differently'],
  ['e9', app, 1, 'test it on my iPhone before you call it done, the simulator has no camera'],
  ['e10', shop, 7, 'match the spacing of the settings page, we use the same 8px grid everywhere'],
  ['e11', shop, 2, 'this card looks different from the others again. reuse the existing component'],
  ['e12', shop, 1, 'stop telling me it works. run the tests, show me the output'],
  ['e13', api, 1, 'still pushed straight to main. branch, PR, wait for CI'],
  ['e14', shop, 10, 'open a pull request, do not commit on main'],
  ['e15', app, 11, 'simulator is not enough for the scanner, run it on the connected iPhone'],
  ['e16', app, 13, 'install it on my phone and try the camera there'],
  ['e17', app, 3, 'nobody outside knows what SYNC-212 is, say what changed for the user'],
  ['e18', shop, 1, 'shorter. what can people do now that they could not do before?'],
  ['e19', shop, 5, 'use the Card we already have, do not make a new one'],
  ['e20', shop, 8, 'padding is off again, everything sits on the 8px grid'],
];

/** Suggestions waiting in the Inbox, each said at least 4 times (fewer would wait under "Waiting for more evidence"): [id, playbook, type, scope, text, evidence, confidence, days ago]. */
const SUGGESTIONS: [string, string, string, string, string, string[], number, number][] = [
  ['c1', 'workstyle', 'rule', 'global', 'Run the affected tests before saying a change is done, and show the command you ran with its output.', ['e1', 'e2', 'e3', 'e12'], 0.88, 1],
  ['c2', 'review', 'redline', 'global', 'Never push to main directly, force or not: every change goes through a pull request so CI runs.', ['e6', 'e7', 'e13', 'e14'], 0.91, 2],
  ['c3', 'testing-mobile', 'rule', 'has:ios', 'Check camera and other hardware flows on a connected iPhone, not only the simulator, before calling them done.', ['e8', 'e9', 'e15', 'e16'], 0.76, 1],
  ['c4', 'release', 'rule', 'global', 'Release notes are at most three bullets in plain words about what changed for users, with no ticket numbers, and thank whoever reported the problem.', ['e4', 'e5', 'e17', 'e18'], 0.69, 3],
  ['c5', 'design', 'rule', `project:${shop}`, 'Build new screens from the existing components and the 8px spacing grid, so they match the rest of the app.', ['e10', 'e11', 'e19', 'e20'], 0.64, 2],
];

/** Rules already accepted, so the playbooks are not empty. */
const RULES: [string, string, string, string, string][] = [
  ['r1', 'workstyle', 'rule', 'global', 'Ask before deleting files or data you did not create in this session.'],
  ['r2', 'testing-web', 'procedure', 'global', 'Verify UI changes in the browser at phone and desktop widths, and attach screenshots of both.'],
  ['r3', 'review', 'rule', 'global', 'Keep pull requests to one concern; split refactors from behavior changes.'],
  ['r4', 'testing-backend', 'environment', `project:${api}`, 'Integration tests run against the local Postgres from docker compose, never the shared staging database.'],
];

const db = openDb();
const store = new PlaybookStore(db);
const ev = db.prepare('INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, distilled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
for (const [id, project, ago, text, context] of EVIDENCE) ev.run(id, 'prompt', text, project, day(ago), `demo:${id}`, null, context ?? null, day(ago), day(ago));
const cand = db.prepare('INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
for (const [id, domain, type, scope, text, evidence, confidence, ago] of SUGGESTIONS) cand.run(id, domain, type, scope, text, JSON.stringify(evidence), confidence, 'pending', day(ago), day(ago));
for (const [id, domain, type, scope, text] of RULES) store.upsert({ id, domain, type: type as never, scope: scope as never, text, evidenceIds: [], confidence: 0.85, updatedAt: day(10) });
db.prepare("INSERT OR REPLACE INTO settings (key, value) VALUES ('onboarded', '1')").run();
db.close();

const uiDir = resolve(dirname(fileURLToPath(import.meta.url)), '../../ui/dist');
const d = await startDaemon({ uiDir, tickMs: 0 });
console.log(`demo: http://127.0.0.1:${d.port}/#token=${d.token}`);
console.log(`demo: data in ${root}`);
const stop = () => void d.stop().then(() => process.exit(0));
process.on('SIGINT', stop);
process.on('SIGTERM', stop);
