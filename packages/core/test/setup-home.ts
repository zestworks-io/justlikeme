/**
 * Every test file runs against a home of its own: an apply plans for every agent it finds installed (paths.ts reads
 * HOME, XDG_* and each agent's own variable), so a test that points only some of them at a temp folder would write into
 * the real ~/.copilot, ~/.gemini… of whoever runs the tests.
 */
import { mkdtempSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const home = realpathSync(mkdtempSync(join(tmpdir(), 'jlm-home-')));
process.env.HOME = home;
process.env.USERPROFILE = home;
for (const v of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GEMINI_CLI_HOME', 'COPILOT_HOME', 'CLINE_DIR', 'CLINE_DATA_DIR', 'KILO_CONFIG_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'JLM_HOME', 'APPDATA']) delete process.env[v];
