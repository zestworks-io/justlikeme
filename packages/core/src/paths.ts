import { chmodSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

type Env = Record<string, string | undefined>;

/** The file marking a folder as JustLikeMe's own data folder (written when it is made). */
export const JLM_MARKER = '.justlikeme';

export function jlmHome(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  if (env.JLM_HOME) return env.JLM_HOME;
  if (platform === 'win32') return join(env.APPDATA ?? join(homedir(), 'AppData', 'Roaming'), 'JustLikeMe');
  return join(homedir(), '.justlikeme');
}

/**
 * Creates `dir` (default jlmHome) owner-only (0700), and tightens an existing one that is looser: it holds the daemon
 * token, the database of prompts and the learner's run logs. POSIX only; Windows ACLs under APPDATA are per user.
 */
export function ensureJlmHome(dir: string = jlmHome(), platform: NodeJS.Platform = process.platform): string {
  // A folder JustLikeMe makes (or finds empty) is marked as its own: only such a folder is deleted by `jlm uninstall`.
  const fresh = !existsSync(dir) || !readdirSync(dir).length;
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (fresh) writeFileSync(join(dir, JLM_MARKER), 'JustLikeMe data folder\n');
  if (platform !== 'win32') {
    try {
      if ((statSync(dir).mode & 0o077) !== 0) chmodSync(dir, 0o700);
    } catch {
      // best effort: a folder we cannot chmod (not ours) still works
    }
  }
  return dir;
}

export function claudeHome(env: Env = process.env): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude');
}

export function codexHome(env: Env = process.env): string {
  return env.CODEX_HOME || join(homedir(), '.codex');
}

/** Gemini CLI keeps its data in `.gemini` under GEMINI_CLI_HOME, else the home folder. */
export function geminiHome(env: Env = process.env): string {
  return join(env.GEMINI_CLI_HOME || homedir(), '.gemini');
}

/** GitHub Copilot's own folder (Copilot CLI and VS Code's Copilot agent): COPILOT_HOME, else `.copilot` in the home folder. */
export function copilotHome(env: Env = process.env): string {
  return env.COPILOT_HOME || join(env.HOME || homedir(), '.copilot');
}

/** OpenCode's config folder (its global AGENTS.md): $XDG_CONFIG_HOME/opencode, else ~/.config/opencode. */
export function opencodeConfigHome(env: Env = process.env): string {
  return join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'opencode');
}

/** OpenCode's data folder (its sessions): $XDG_DATA_HOME/opencode, else ~/.local/share/opencode. */
export function opencodeDataHome(env: Env = process.env): string {
  return join(env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local', 'share'), 'opencode');
}

/**
 * Cline's folder (its VS Code extension, CLI and JetBrains plugin share it since v4): CLINE_DIR, else `.cline` in the
 * home folder, on every system (cline/cline sdk/packages/shared/src/storage/paths.ts resolveClineDir).
 */
export function clineHome(env: Env = process.env): string {
  return env.CLINE_DIR || join(env.HOME || env.USERPROFILE || homedir(), '.cline');
}

/** Cline's data folder (sessions/, and tasks/ from before v4): CLINE_DATA_DIR, else clineHome()/data. */
export function clineDataHome(env: Env = process.env): string {
  return env.CLINE_DATA_DIR || join(clineHome(env), 'data');
}

/**
 * Kilo Code's config folder (its global AGENTS.md): KILO_CONFIG_DIR, else $XDG_CONFIG_HOME/kilo, else ~/.config/kilo
 * (Kilo-Org/kilocode session/instruction.ts). Like OpenCode's, on Windows too.
 */
export function kiloConfigHome(env: Env = process.env): string {
  return env.KILO_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(env.HOME || homedir(), '.config'), 'kilo');
}

/** Kilo Code's data folder (kilo.db): $XDG_DATA_HOME/kilo, else ~/.local/share/kilo, on every system. */
export function kiloDataHome(env: Env = process.env): string {
  return join(env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local', 'share'), 'kilo');
}

/**
 * Claude's desktop app data folder: Cowork keeps each session's transcripts in it (local-agent-mode-sessions). $HOME
 * first, as in cursorHome. Its Code tab writes to claudeHome() like the CLI.
 */
export function claudeDesktopHome(env: Env = process.env, platform: NodeJS.Platform = process.platform): string {
  const home = env.HOME || homedir();
  return platform === 'darwin' ? join(home, 'Library', 'Application Support', 'Claude')
    : platform === 'win32' ? join(env.APPDATA ?? join(home, 'AppData', 'Roaming'), 'Claude')
      : join(env.XDG_CONFIG_HOME || join(home, '.config'), 'Claude');
}

/** VS Code's user folders (Stable and Insiders), where its chat sessions are kept. */
export function vscodeUserDirs(env: Env = process.env, platform: NodeJS.Platform = process.platform): string[] {
  const home = env.HOME || homedir();
  const base =
    platform === 'darwin' ? join(home, 'Library', 'Application Support')
      : platform === 'win32' ? env.APPDATA ?? join(home, 'AppData', 'Roaming')
        : env.XDG_CONFIG_HOME || join(home, '.config');
  return ['Code', 'Code - Insiders'].map((edition) => join(base, edition, 'User'));
}

/**
 * Cursor keeps its agent data (transcripts, skills, rules) in `.cursor` under the home folder. $HOME first: os.homedir()
 * does not see process.env changes made in a worker thread (tests point HOME at a temp folder).
 */
export function cursorHome(env: Env = process.env): string {
  return join(env.HOME || homedir(), '.cursor');
}
