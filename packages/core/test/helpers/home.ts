import { afterEach, beforeEach } from 'vitest';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Gives every test in the file a fresh temp folder as JLM_HOME (plus CLAUDE_CONFIG_DIR, CODEX_HOME, GEMINI_CLI_HOME and
 * HOME, where Cursor lives, inside it, so nothing reads the real ones) and restores the environment afterwards. Returns a getter for the folder's realpath.
 */
export function useTempHome(prefix = 'jlm-test-'): { root: () => string } {
  const saved = { ...process.env };
  let root = '';
  beforeEach(() => {
    root = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
    process.env.JLM_HOME = join(root, 'jlm');
    process.env.CLAUDE_CONFIG_DIR = join(root, 'claude');
    process.env.CODEX_HOME = join(root, 'codex');
    process.env.GEMINI_CLI_HOME = join(root, 'gemini');
    process.env.HOME = join(root, 'home');
  });
  afterEach(() => {
    process.env = { ...saved };
    // Background work the test started (an agent check's process records, a learning run's record) can still be
    // writing here: removal is retried, and a temp folder left behind fails no test (the system clears its temp).
    try {
      rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    } catch {
      /* left for the system's temp clean-up */
    }
  });
  return { root: () => root };
}
