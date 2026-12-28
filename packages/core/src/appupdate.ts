/**
 * `jlm upgrade` for the desktop app: the service it runs (sidecar.ts) passes the request on, and the app's own updater
 * does the rest (it checks the download's signature, then restarts the app). One line each way: UPDATE_REQUEST on our
 * stdout, "update {state}" on our stdin (main.rs).
 */
export type AppUpdateState = { state: 'unavailable' | 'idle' | 'checking' | 'up-to-date' } | { state: 'ready'; version: string } | { state: 'failed'; error: string };

export const UPDATE_REQUEST = '{"request":"update"}';
const STATE_LINE = 'update ';

export class AppUpdates {
  state: AppUpdateState = { state: 'unavailable' };
  private buf = '';
  constructor(private readonly write: (line: string) => void) {}

  /** Asks the app to find, verify and install the newest version. Its answers change `state`. */
  request(): AppUpdateState {
    this.state = { state: 'checking' };
    this.write(`${UPDATE_REQUEST}\n`);
    return this.state;
  }

  /** What the app wrote to our stdin; lines that are not about updates are someone else's (quit.ts). */
  read(chunk: string): void {
    const lines = (this.buf + chunk).split(/\r?\n/);
    this.buf = lines.pop() ?? '';
    for (const l of lines) {
      if (!l.startsWith(STATE_LINE)) continue;
      try {
        this.state = JSON.parse(l.slice(STATE_LINE.length)) as AppUpdateState;
      } catch {
        /* not ours */
      }
    }
  }
}
