/** Entry point of the desktop sidecar binary: runs the daemon until the desktop app goes away. */
import { AppUpdates } from './appupdate.js';
import { startDaemon } from './daemon.js';
import { installQuitHandlers } from './quit.js';
import { fixPathAsync } from './shellpath.js';

/** Set by build-sidecar.mjs from package.json. */
declare const JLM_VERSION: string;

async function main() {
  // Launched by the desktop app (Finder/Dock): recover the user's PATH so claude/codex/gh resolve. The PATH found last
  // time applies at once; the login shell is asked in the background (CLI spawns wait for it: shellpath.ts pathReady),
  // so the app does not wait a second or more for the shell before it can show anything.
  void fixPathAsync();
  const appUpdates = new AppUpdates((line) => process.stdout.write(line));
  const d = await startDaemon({ version: JLM_VERSION, by: 'app', appUpdates });
  process.stdout.write(JSON.stringify({ ready: true, port: d.port }) + '\n');
  // A signal stops gracefully (a second one exits at once). The desktop app holds our stdin; when it exits (even
  // abruptly) stdin closes and we stop too.
  installQuitHandlers(d, { exitWithStdin: process.argv.includes('--exit-with-stdin') });
  process.stdin.on('data', (b: Buffer) => appUpdates.read(b.toString('utf8')));
}

main().catch((e) => {
  const msg = (e as Error).message;
  process.stderr.write(`jlm-core: ${msg}\n`);
  // Another JustLikeMe service is already serving this data dir — the app will use it.
  process.exit(/already running/.test(msg) ? 0 : 1);
});
