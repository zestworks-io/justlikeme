/**
 * One entry per agent JustLikeMe learns from or writes rules for. Apply, the Agents page and the agents API all read
 * this list, so an agent's files, its session reader and how it takes path-limited rules are said once, here.
 */
import { claudeHome, clineHome, codexHome, copilotHome, cursorHome, geminiHome, kiloConfigHome, kiloDataHome, opencodeConfigHome, opencodeDataHome } from '../paths.js';
import { kiloSource, opencodeSource } from '../sources/opencode.js';
import { clineSource } from '../sources/cline.js';
import { ANTIGRAVITY_ROOTS, antigravitySource } from '../sources/antigravity.js';
import { copilotSource } from '../sources/copilot.js';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { isDir } from '../fsutil.js';
import { claudeCodeSource } from '../sources/claude-code.js';
import { codexSource } from '../sources/codex.js';
import { cursorSource } from '../sources/cursor.js';
import { geminiSource } from '../sources/gemini.js';
import type { Source } from '../types.js';

/** Every agent key, in the order they are shown. Config, the API and the UI use these. */
export const AGENT_KEY_LIST = ['claude', 'codex', 'gemini', 'cursor', 'copilot', 'opencode', 'kilo', 'cline', 'antigravity'] as const;
export type AgentKey = (typeof AGENT_KEY_LIST)[number];

/**
 * How an agent takes a rule limited to file paths: Claude Code's `.claude/rules` (`paths:`), Cursor's `.mdc` (`globs:`),
 * Copilot's `.instructions.md` (`applyTo:`), or, for an agent with no path matching, a heading in its rules block.
 */
export type PathFormat = 'claude-rules' | 'cursor-globs' | 'copilot-applyto' | 'heading';

export interface AgentDescriptor {
  key: AgentKey;
  name: string;
  /** The agent's own folder (honouring its environment override). Apply only writes there when it exists. */
  home(): string;
  /** Installed for apply's purposes: its folder exists. (The Agents page also asks its CLI: runner/detect.ts.) */
  installed(): boolean;
  /** Its session reader; absent: JustLikeMe cannot learn from it. */
  source?: Source;
  /** Its global instructions file, inside home(). Absent: it has none of its own (it reads Claude Code's). */
  globalFile?: string;
  /**
   * Where rules for one project go: `local-file` CLAUDE.local.md in the repo; `in-global` a project section of its
   * global file (no uncommitted project file); `project-file` a whole file JustLikeMe owns in the repo (Cursor's .mdc).
   */
  projectRules: 'local-file' | 'in-global' | 'project-file';
  /** Has a skills folder of its own (skillsDir(), else home()/skills) that playbook skills are linked into. */
  skills: boolean;
  /** Its skills folder when not home()/skills; home()/skills is then an old place apply cleans our links out of. */
  skillsDir?(): string;
  /** Which of Claude Code's files it reads itself: those stay written while it is on, and it gets no copy of its own. */
  readsClaude: { global: boolean; skills: boolean };
  /** How path-limited rules reach it, for rules everywhere and for rules in one project. */
  pathRules: { global: PathFormat; project: PathFormat };
  /** Can run learning (JustLikeMe calls it to read sessions). */
  runsLearning: boolean;
  /**
   * Has no global file of its own and reads this agent's instead (Antigravity reads Gemini CLI's GEMINI.md): that
   * block stays written while it is on, even with the other agent's switch off. Skills are not shared.
   */
  rulesFrom?: AgentKey;
  /**
   * Reads ~/.claude/CLAUDE.md in place of its global file while that file does not exist (OpenCode, Kilo Code): see
   * apply.ts fallbackMode.
   */
  claudeFallback?: boolean;
}

const dirAt = (home: () => string) => () => isDir(home());

export const AGENTS: readonly AgentDescriptor[] = [
  {
    key: 'claude', name: 'Claude Code', home: claudeHome, installed: dirAt(claudeHome), source: claudeCodeSource,
    globalFile: 'CLAUDE.md', projectRules: 'local-file', skills: true, readsClaude: { global: false, skills: false },
    pathRules: { global: 'claude-rules', project: 'claude-rules' }, runsLearning: true,
  },
  {
    key: 'codex', name: 'Codex', home: codexHome, installed: dirAt(codexHome), source: codexSource,
    globalFile: 'AGENTS.md', projectRules: 'in-global', skills: true, readsClaude: { global: false, skills: false },
    // User skills live in ~/.agents/skills now; ~/.codex/skills is deprecated. $HOME first, as in paths.ts.
    skillsDir: () => join(process.env.HOME || homedir(), '.agents', 'skills'),
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: true,
  },
  {
    // Its sessions folder, not ~/.gemini: Antigravity makes that too.
    key: 'gemini', name: 'Gemini CLI', home: geminiHome, installed: () => isDir(join(geminiHome(), 'tmp')), source: geminiSource,
    globalFile: 'GEMINI.md', projectRules: 'in-global', skills: true, readsClaude: { global: false, skills: false },
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: true,
  },
  {
    key: 'cursor', name: 'Cursor', home: cursorHome, installed: dirAt(cursorHome), source: cursorSource,
    projectRules: 'project-file', skills: false, readsClaude: { global: true, skills: true },
    pathRules: { global: 'heading', project: 'cursor-globs' }, runsLearning: false,
  },
  {
    // Copilot CLI reads ~/.copilot/copilot-instructions.md; VS Code's agent does not (it reads ~/.claude/CLAUDE.md only with chat.useClaudeMdFile on). VS Code forwards ~/.claude/skills, so Copilot gets no skills copy.
    key: 'copilot', name: 'GitHub Copilot', home: copilotHome, installed: dirAt(copilotHome), source: copilotSource,
    globalFile: 'copilot-instructions.md', projectRules: 'in-global', skills: false, readsClaude: { global: false, skills: true },
    pathRules: { global: 'copilot-applyto', project: 'copilot-applyto' }, runsLearning: false,
  },
  {
    // Rules in ~/.config/opencode/AGENTS.md; without that file OpenCode reads ~/.claude/CLAUDE.md (apply.ts opencodeMode).
    key: 'opencode', name: 'OpenCode', home: opencodeConfigHome, installed: () => isDir(opencodeConfigHome()) || isDir(opencodeDataHome()),
    source: opencodeSource, globalFile: 'AGENTS.md', projectRules: 'in-global', skills: false, readsClaude: { global: false, skills: true },
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: false, claudeFallback: true,
  },
  {
    // Kilo Code (CLI, VS Code, JetBrains) is a fork of OpenCode: rules in ~/.config/kilo/AGENTS.md, else it reads
    // ~/.claude/CLAUDE.md; skills from ~/.claude/skills too (Kilo-Org/kilocode session/instruction.ts, skill/index.ts).
    key: 'kilo', name: 'Kilo Code', home: kiloConfigHome, installed: () => isDir(kiloConfigHome()) || isDir(kiloDataHome()),
    source: kiloSource, globalFile: 'AGENTS.md', projectRules: 'in-global', skills: false, readsClaude: { global: false, skills: true },
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: false, claudeFallback: true,
  },
  {
    // Cline (VS Code, CLI, JetBrains) reads every Markdown file in ~/.cline/rules, so its rules get a file of their own
    // there; it reads no CLAUDE.md (cline/cline sdk/packages/shared/src/storage/paths.ts).
    key: 'cline', name: 'Cline', home: clineHome, installed: dirAt(clineHome), source: clineSource,
    globalFile: join('rules', 'justlikeme.md'), projectRules: 'in-global', skills: false, readsClaude: { global: false, skills: false },
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: false,
  },
  {
    // Sessions in ~/.gemini/antigravity{-cli,}/brain; global rules from ~/.gemini/GEMINI.md, shared with Gemini CLI.
    key: 'antigravity', name: 'Antigravity', home: geminiHome, installed: () => ANTIGRAVITY_ROOTS.some((r) => isDir(join(geminiHome(), r))),
    source: antigravitySource, projectRules: 'in-global', skills: false, readsClaude: { global: false, skills: false },
    pathRules: { global: 'heading', project: 'heading' }, runsLearning: false, rulesFrom: 'gemini',
  },
];

export function agentByKey(key: AgentKey): AgentDescriptor {
  const a = AGENTS.find((x) => x.key === key);
  if (!a) throw new Error(`unknown agent ${key}`);
  return a;
}
