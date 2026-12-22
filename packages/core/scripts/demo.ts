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
const { saveSuggestions } = await import('../src/distill/suggest.js');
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
  ['e21', app, 1, 'typo fixes can go straight to main, no PR'],
  ['e22', app, 4, 'just push it to main, it is one line'],
  ['e23', app, 6, 'no PR for docs, push to main'],
  ['e24', app, 9, 'small fix, commit on main directly'],
  ['e25', api, 1, 'log the order id with every payment error'],
];

/** Suggestions waiting in the Inbox, each said at least 4 times (fewer would wait under "Waiting for more evidence"): [id, playbook, type, scope, text, evidence, confidence, days ago]. */
const SUGGESTIONS: [string, string, string, string, string, string[], number, number][] = [
  ['c1', 'workstyle', 'rule', 'global', 'Run the affected tests before saying a change is done, and show the command you ran with its output.', ['e1', 'e2', 'e3', 'e12'], 0.88, 1],
  ['c2', 'review', 'redline', 'global', 'Never push to main directly, force or not: every change goes through a pull request so CI runs.', ['e6', 'e7', 'e13', 'e14'], 0.91, 2],
  ['c3', 'testing-mobile', 'rule', 'has:ios', 'Check camera and other hardware flows on a connected iPhone, not only the simulator, before calling them done.', ['e8', 'e9', 'e15', 'e16'], 0.76, 1],
  ['c4', 'release', 'rule', 'global', 'Release notes are at most three bullets in plain words about what changed for users, with no ticket numbers, and thank whoever reported the problem.', ['e4', 'e5', 'e17', 'e18'], 0.69, 3],
  ['c5', 'design', 'rule', `project:${shop}`, 'Build new screens from the existing components and the 8px spacing grid, so they match the rest of the app.', ['e10', 'e11', 'e19', 'e20'], 0.64, 2],
  ['c6', 'workstyle', 'rule', 'global', 'Push one-line and docs fixes straight to main without a pull request.', ['e21', 'e22', 'e23', 'e24'], 0.62, 0],
  ['c7', 'testing-backend', 'rule', 'has:backend', 'Log the order id with every payment error.', ['e25'], 0.4, 0],
];
/** Pairs above that contradict each other. */
const CONFLICTS: [string, string][] = [['c6', 'c2']];
/** Suggestions already turned down. */
const REJECTED: [string, string, string, string, string][] = [['c8', 'voice', 'rule', 'global', 'Write every code comment as a full sentence.']];

/** Rules already accepted, so the playbooks are not empty. */
const RULES: [string, string, string, string, string][] = [
  ['r1', 'workstyle', 'rule', 'global', 'Ask before deleting files or data you did not create in this session.'],
  ['r2', 'testing-web', 'procedure', 'global', 'Verify UI changes in the browser at phone and desktop widths, and attach screenshots of both.'],
  ['r3', 'review', 'rule', 'global', 'Keep pull requests to one concern; split refactors from behavior changes.'],
  ['r4', 'testing-backend', 'environment', `project:${api}`, 'Integration tests run against the local Postgres from docker compose, never the shared staging database.'],
];

/** Learning runs for Activity, newest first, one of each kind it shows: [hours ago, minutes taken, tokens, what it recorded]. */
const known = new Map([...SUGGESTIONS, ...REJECTED, ...RULES].map(([id, domain, type, scope, text]) => [id, { id, domain, type, scope, text }]));
const learned = (fresh: string[], more: string[] = [], rest: object = {}) => ({ new: fresh.map((id) => known.get(id)), more: more.map((id) => known.get(id)), ...rest });
const RUNS: [number, number, number, object][] = [
  // Everything at once: a part that did not finish, a contradiction, a playbook, rules in every state, more evidence.
  [1, 3, 48_200, {
    output: 'scan: 4 new sessions, 2 review comments\ndistill: 6 candidates, 0 dropped, 1 merged, 1 conflicts, 0 promotions\ndedupe skipped: all: timeout: timeout after 600000ms\n1 new playbooks suggested\n',
    learned: learned(['c6', 'c7', 'c1', 'r3', 'c8'], ['r1', 'c4'], {
      clashes: [{ id: 'c6', text: known.get('c6')!.text, againstId: 'c2', against: known.get('c2')!.text }],
      playbooks: [{ id: 'p1', title: 'Shipping changes' }],
    }),
  }],
  [5, 1, 9_400, { output: 'scan: 1 new sessions, 0 review comments\ndistill: 0 candidates, 0 dropped, 1 merged, 0 conflicts, 0 promotions\n', learned: learned([], ['r2']) }],
  [9, 1, 12_800, { manual: true, output: 'distill: 1 candidates, 0 dropped, 0 merged, 0 conflicts, 0 promotions\n', learned: learned(['c3']) }],
  [26, 1, 7_100, { output: 'scan: 2 new sessions, 0 review comments\ndistill: 0 candidates, 0 dropped, 0 merged, 0 conflicts, 0 promotions\n', learned: learned([]) }],
  [31, 2, 21_500, { output: 'scan: 3 new sessions, 0 review comments (GitHub fetch failed: timeout after 60000ms)\ndistill: 2 candidates, 0 dropped, 0 merged, 0 conflicts, 0 promotions\n2 messages set aside after failing twice\n', learned: learned(['c4', 'c5']) }],
  [50, 1, 0, { status: 'failed', error: 'quota: usage limit reached', output: 'scan: 1 new sessions, 0 review comments\n' }],
];

const db = openDb();
const store = new PlaybookStore(db);
const ev = db.prepare('INSERT INTO evidence (id, kind, text, project, ts, ref, session_id, context, created_at, distilled_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
for (const [id, project, ago, text, context] of EVIDENCE) ev.run(id, 'prompt', text, project, day(ago), `demo:${id}`, null, context ?? null, day(ago), day(ago));
const cand = db.prepare('INSERT INTO candidates (id, domain, type, scope, text, evidence_ids, confidence, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
for (const [id, domain, type, scope, text, evidence, confidence, ago] of SUGGESTIONS) cand.run(id, domain, type, scope, text, JSON.stringify(evidence), confidence, 'pending', day(ago), day(ago));
for (const [id, domain, type, scope, text] of REJECTED) cand.run(id, domain, type, scope, text, '[]', 0.5, 'rejected', day(1), day(1));
for (const [a, b] of CONFLICTS) for (const [x, y] of [[a, b], [b, a]]) db.prepare('UPDATE candidates SET conflicts_with = ? WHERE id = ?').run(y, x);
saveSuggestions(db, [{ id: 'p1', title: 'Shipping changes', covers: 'branches, pull requests, CI and what must pass before merging', when: 'getting a change merged', items: ['c1', 'c2', 'c6'].map((id) => ({ kind: 'candidate' as const, id })).concat({ kind: 'rule' as never, id: 'r3' }), status: 'pending', createdAt: day(0) }]);
for (const [hours, minutes, tokens, rest] of RUNS) {
  const start = Date.now() - hours * 3_600_000;
  const startedAt = new Date(start).toISOString();
  const used = { calls: 3, inputTokens: Math.round(tokens * 0.93), outputTokens: Math.round(tokens * 0.07) };
  const record = { id: `demo-run-${hours}`, task: 'learn', startedAt, endedAt: new Date(start + minutes * 60_000).toISOString(), status: 'done', agent: 'claude', playbookVersions: {}, agentCalled: true, ...(tokens ? { modelUsage: { ...used, byModel: { 'claude-haiku-5-5': used } } } : {}), ...rest };
  db.prepare('INSERT INTO runs (id, task, started_at, status, record) VALUES (?, ?, ?, ?, ?)').run(record.id, record.task, startedAt, record.status, JSON.stringify(record));
}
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
