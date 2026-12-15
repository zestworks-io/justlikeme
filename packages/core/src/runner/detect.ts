import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { exec } from '../exec.js';
import { isDir } from '../fsutil.js';
import { pathReady } from '../shellpath.js';
import { claudeHome, clineHome, codexHome, copilotHome, cursorHome, geminiHome, kiloConfigHome, kiloDataHome, opencodeConfigHome, opencodeDataHome } from '../paths.js';
import { ANTIGRAVITY_ROOTS } from '../sources/antigravity.js';

/** Something works but probably not the way the user expects. Never contains secret values. */
export interface AgentWarning {
  /**
   * 'anthropic-api-key': claude will bill an API key instead of the user's subscription.
   * 'settings-auth': Claude Code settings configure auth (apiKeyHelper, Bedrock, Vertex) that JustLikeMe runs do not load.
   */
  code: 'anthropic-api-key' | 'settings-auth';
  message: string;
  /** What the user can do about it. */
  hint: string;
}

export interface AgentStatus {
  installed: boolean;
  version?: string;
  loggedIn?: boolean;
  /** Command the user can run to fix what is missing. */
  hint?: string;
  /** Used here (its sessions are read, it gets rules) but its command is not found: it cannot run learning. */
  noCli?: true;
  warnings?: AgentWarning[];
}

export interface DetectOptions {
  /** Environment the agent CLIs will run with (defaults to process.env). Only variable names are reported. */
  env?: NodeJS.ProcessEnv;
}

const KEY_VARS = ['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN'] as const;

/**
 * `claude -p` uses ANTHROPIC_API_KEY / ANTHROPIC_AUTH_TOKEN over the claude.ai login, so runs JustLikeMe
 * starts are billed to that key. We only warn: the user may want API billing.
 */
function apiKeyWarning(env: NodeJS.ProcessEnv, auth: { authMethod?: unknown; apiKeySource?: unknown }): AgentWarning | undefined {
  const sources: string[] = KEY_VARS.filter((k) => !!env[k]?.trim());
  if (auth.authMethod === 'api_key' && typeof auth.apiKeySource === 'string' && /^[\w.-]{1,64}$/.test(auth.apiKeySource) && !sources.includes(auth.apiKeySource))
    sources.push(auth.apiKeySource);
  else if (auth.authMethod === 'api_key' && !sources.length) sources.push('an API key');
  if (!sources.length) return undefined;
  const vars = sources.filter((s) => (KEY_VARS as readonly string[]).includes(s));
  return {
    code: 'anthropic-api-key',
    message: `Claude Code will use ${sources.join(' and ')} instead of your Claude subscription, so JustLikeMe runs are billed to that API account.`,
    hint: vars.length
      ? `If you want subscription billing, unset ${vars.join(' and ')} (e.g. remove it from your shell profile) and restart JustLikeMe.`
      : 'If you want subscription billing, remove the API key setting from your Claude Code config and restart JustLikeMe.',
  };
}

const truthy = (v: unknown) => typeof v === 'string' ? !/^(|0|false|no)$/i.test(v.trim()) : !!v;

/**
 * JustLikeMe runs `claude` with `--setting-sources ""` (PR checkouts are untrusted), so auth configured in
 * ~/.claude/settings.json — an apiKeyHelper, or Bedrock/Vertex through its `env` — is not used by those runs.
 * Only the names of the settings are reported, never their values.
 */
function settingsAuthWarning(env: NodeJS.ProcessEnv): AgentWarning | undefined {
  const home = env.HOME ?? env.USERPROFILE;
  // `||` like claudeHome(): an empty CLAUDE_CONFIG_DIR means unset.
  const dir = env.CLAUDE_CONFIG_DIR || (home ? join(home, '.claude') : undefined);
  if (!dir) return undefined;
  let s: { apiKeyHelper?: unknown; env?: Record<string, unknown> };
  try {
    s = JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf8')) ?? {};
  } catch {
    return undefined;
  }
  const found: string[] = [];
  if (typeof s.apiKeyHelper === 'string' && s.apiKeyHelper.trim()) found.push('an apiKeyHelper');
  if (truthy(s.env?.CLAUDE_CODE_USE_BEDROCK)) found.push('Amazon Bedrock (CLAUDE_CODE_USE_BEDROCK)');
  if (truthy(s.env?.CLAUDE_CODE_USE_VERTEX)) found.push('Google Vertex AI (CLAUDE_CODE_USE_VERTEX)');
  if (!found.length) return undefined;
  return {
    code: 'settings-auth',
    message: `Your Claude Code settings sign in with ${found.join(' and ')}, but JustLikeMe runs Claude Code without your settings files, so its runs won't use that.`,
    hint: 'Sign in with claude auth login, or set the same environment variables in the environment JustLikeMe starts from, then restart JustLikeMe.',
  };
}

async function tryExec(cmd: string, args: string[]) {
  try {
    return await exec(cmd, args, { timeoutMs: 15_000 });
  } catch {
    return null;
  }
}

const VERSION = /(\d+\.\d+\.\d+)/;

/**
 * An agent whose CLI does not answer, so learning cannot run through it: with its folder there it is still used here (an
 * IDE extension, or an app's PATH without the CLI), so it is read and gets rules, as apply decides (descriptors.ts).
 */
const withoutCli = (used: boolean, hint: string): AgentStatus => (used ? { installed: true, noCli: true, hint } : { installed: false, hint });

async function claude(env: NodeJS.ProcessEnv): Promise<AgentStatus> {
  // Both at once: each starts Node, and one after the other they were most of the wait on the Agents page.
  const [v, s] = await Promise.all([tryExec('claude', ['--version']), tryExec('claude', ['auth', 'status', '--json'])]);
  if (!v || v.code !== 0) return withoutCli(isDir(claudeHome(env)), 'npm install -g @anthropic-ai/claude-code');
  let auth: { loggedIn?: unknown; authMethod?: unknown; apiKeySource?: unknown } = {};
  try {
    auth = JSON.parse(s?.stdout ?? '{}') ?? {};
  } catch {
    /* not logged in */
  }
  const loggedIn = !!auth.loggedIn;
  const st: AgentStatus = { installed: true, version: v.stdout.match(VERSION)?.[1], loggedIn };
  if (!loggedIn) st.hint = 'claude auth login';
  const warnings = [apiKeyWarning(env, auth), settingsAuthWarning(env)].filter((w): w is AgentWarning => !!w);
  if (warnings.length) st.warnings = warnings;
  return st;
}

async function codex(env: NodeJS.ProcessEnv): Promise<AgentStatus> {
  const v = await tryExec('codex', ['--version']);
  if (!v || v.code !== 0) return withoutCli(isDir(codexHome(env)), 'npm install -g @openai/codex  (or: brew install codex)');
  const s = await tryExec('codex', ['login', 'status']);
  const loggedIn = !!s && s.code === 0;
  const st: AgentStatus = { installed: true, version: v.stdout.match(VERSION)?.[1], loggedIn };
  if (!loggedIn) st.hint = 'codex login';
  return st;
}

/** Gemini CLI's own sign-in rules (packages/core/src/core/contentGenerator.ts getAuthTypeFromEnv, v0.71.1). */
const GEMINI_AUTH_ENV = ['GOOGLE_GENAI_USE_GCA', 'GOOGLE_GENAI_USE_VERTEXAI', 'GOOGLE_GEMINI_BASE_URL', 'GEMINI_API_KEY', 'GEMINI_CLI_USE_COMPUTE_ADC'];

/**
 * Signed in, as Gemini CLI decides it headless: an auth method chosen in its settings.json (security.auth.selectedType,
 * set by its first interactive run), or one of its auth variables in the environment or its .env file. It has no
 * status command, so this is read, not asked.
 */
export function geminiSignedIn(env: NodeJS.ProcessEnv = process.env, home: string = geminiHome(env)): boolean {
  if (GEMINI_AUTH_ENV.some((k) => env[k])) return true;
  try {
    // settings.json may carry comments: drop whole-line ones before parsing.
    const text = readFileSync(join(home, 'settings.json'), 'utf8').replace(/^\s*\/\/.*$/gm, '');
    const s = JSON.parse(text) as { security?: { auth?: { selectedType?: unknown } }; selectedAuthType?: unknown };
    if (s.security?.auth?.selectedType || s.selectedAuthType) return true;
  } catch {
    /* no settings yet */
  }
  try {
    // Run from JustLikeMe's folder, Gemini CLI loads the first of ~/.gemini/.env and ~/.env (packages/cli/src/config/settings.ts findEnvFile).
    const file = [join(home, '.env'), join(dirname(home), '.env')].find((f) => existsSync(f));
    if (!file) return false;
    const dotenv = readFileSync(file, 'utf8');
    if (GEMINI_AUTH_ENV.some((k) => new RegExp(`^\\s*(export\\s+)?${k}\\s*=\\s*\\S`, 'm').test(dotenv))) return true;
  } catch {
    /* no .env */
  }
  return false;
}

/** Gemini CLI runs learning too: installed when its CLI answers, signed in by geminiSignedIn. */
async function gemini(env: NodeJS.ProcessEnv): Promise<AgentStatus> {
  const v = await tryExec('gemini', ['--version']);
  // Its sessions folder: Antigravity shares ~/.gemini, so that alone does not count.
  if (!v || v.code !== 0) return withoutCli(isDir(join(geminiHome(env), 'tmp')), 'npm install -g @google/gemini-cli');
  const loggedIn = geminiSignedIn(env);
  const st: AgentStatus = { installed: true, version: v.stdout.match(VERSION)?.[1], loggedIn };
  // Its first interactive run chooses how to sign in.
  if (!loggedIn) st.hint = 'gemini';
  return st;
}

/** The GitHub CLI, for review comments: installed and signed in (`gh auth status` may ask GitHub, so it is slow). */
export async function detectGh(): Promise<AgentStatus> {
  await pathReady;
  const v = await tryExec('gh', ['--version']);
  if (!v || v.code !== 0) return { installed: false, hint: 'https://cli.github.com  (macOS: brew install gh)' };
  const s = await tryExec('gh', ['auth', 'status']);
  const loggedIn = !!s && s.code === 0;
  const st: AgentStatus = { installed: true, version: v.stdout.match(VERSION)?.[1], loggedIn };
  if (!loggedIn) st.hint = 'gh auth login';
  return st;
}

/**
 * Agents JustLikeMe only reads and writes rules for (they never run learning): installed when their CLI answers or,
 * for an app without one on PATH, when their data folder exists. No sign-in check: nothing is run through them.
 */
async function readOnlyAgent(cli: string, home: string, hint: string): Promise<AgentStatus> {
  const v = await tryExec(cli, ['--version']);
  if (v && v.code === 0) return { installed: true, version: v.stdout.match(VERSION)?.[1] };
  return isDir(home) ? { installed: true } : { installed: false, hint };
}

/**
 * Agents apply writes for only when their folder exists (agents/descriptors.ts installed()): installed means the same
 * here, so the page never shows an agent apply will not write for. The CLI, when there, gives the version.
 */
async function folderAgent(cli: string, homes: string[], hint: string): Promise<AgentStatus> {
  if (!homes.some(isDir)) return { installed: false, hint };
  const v = await tryExec(cli, ['--version']);
  return v && v.code === 0 ? { installed: true, version: v.stdout.match(VERSION)?.[1] } : { installed: true };
}

/** The agents JustLikeMe reads, writes rules for and learns through, without the GitHub CLI (detectGh). */
export type AgentStatuses = { claude: AgentStatus; codex: AgentStatus; gemini: AgentStatus; cursor: AgentStatus; copilot: AgentStatus; opencode: AgentStatus; kilo: AgentStatus; cline: AgentStatus; antigravity: AgentStatus };

/** Runs each agent's CLI (after the login shell's PATH is known, shellpath.ts) to say what is installed and signed in. */
export async function detectLocalAgents(opts: DetectOptions = {}): Promise<AgentStatuses> {
  await pathReady;
  const [c, x, gm, cu, cp, oc, kc, cl, ag] = await Promise.all([
    claude(opts.env ?? process.env),
    codex(opts.env ?? process.env),
    gemini(opts.env ?? process.env),
    readOnlyAgent('cursor-agent', cursorHome(), 'https://cursor.com/download'),
    folderAgent('copilot', [copilotHome()], 'npm install -g @github/copilot'),
    folderAgent('opencode', [opencodeConfigHome(), opencodeDataHome()], 'npm install -g opencode-ai'),
    // The VS Code and JetBrains extensions run Kilo Code's CLI and keep its folders, so they count without it on PATH.
    folderAgent('kilo', [kiloConfigHome(), kiloDataHome()], 'npm install -g @kilocode/cli'),
    // Cline's VS Code extension makes ~/.cline as its CLI does.
    folderAgent('cline', [clineHome()], 'npm install -g cline'),
    folderAgent('agy', ANTIGRAVITY_ROOTS.map((r) => join(geminiHome(), r)), 'https://antigravity.google'),
  ]);
  return { claude: c, codex: x, gemini: gm, cursor: cu, copilot: cp, opencode: oc, kilo: kc, cline: cl, antigravity: ag };
}

/** Every agent and the GitHub CLI (the CLI's `jlm doctor`). */
export async function detectAgents(opts: DetectOptions = {}): Promise<AgentStatuses & { gh: AgentStatus }> {
  const [agents, gh] = await Promise.all([detectLocalAgents(opts), detectGh()]);
  return { ...agents, gh };
}
