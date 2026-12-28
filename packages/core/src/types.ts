export type AgentId = 'claude-code' | 'codex' | 'gemini' | 'cursor' | 'copilot' | 'opencode' | 'antigravity' | 'kilo' | 'cline';

export interface Message {
  id: string;
  sessionId: string;
  role: 'user' | 'assistant';
  text: string;
  ts: string;
  /** Typed by the user — the only kind of message used as a style source. */
  isOriginal: boolean;
  /** On a user message: project-relative files the agent edited around it (sources/edits.ts). */
  files?: string[];
}

export interface Session {
  id: string;
  agent: AgentId;
  file: string;
  project: string;
  startedAt: string;
  endedAt: string;
  messages: Message[];
  /** The agent's name for the session, when it has one (Claude Code's /rename or its own title). */
  title?: string | null;
  /** Tool calls in the part read that posted to GitHub, as text (agentwritten.ts githubPost). */
  posts?: string[];
}

/** Where a resumable read stopped (Source.resume): the byte offset to start from next, and the reader's own state. */
export interface ResumeState {
  offset: number;
  [k: string]: unknown;
}

export interface Source {
  agent: AgentId;
  /** The agent's data folder, honouring its own environment override. */
  home(): string;
  /** Where its sessions are, inside home (shown in the Agents page). */
  sessionsDir: string;
  /**
   * Its files can take messages back (Gemini CLI rewinds and patches): a re-read forgets prompts that file no longer
   * has. Others only ever add, so a re-read that finds fewer (a file caught mid-write) never forgets anything.
   */
  takesBack?: boolean;
  files(home: string): Promise<string[]>;
  parse(file: string): Promise<Session>;
  /**
   * For an append-only file: reads it from where `from` says (all of it when absent) and gives what was read with the
   * state to resume from next time. The session holds only what was read this time (plus what the first prompt needs
   * as context), with the session's own fields (id, project, times, title) for the whole file.
   */
  resume?(file: string, from?: ResumeState): Promise<{ session: Session; state: ResumeState }>;
  /**
   * For a source whose `files` are not real files (one entry per session inside a database): a stamp that changes
   * when the session does, used in place of the file's mtime and size.
   */
  stat?(file: string): Promise<{ mtimeMs: number; size: number }>;
}

/**
 * The built-in playbooks (playbooks/registry.ts), in the order of a developer's workflow: design, build, test, write,
 * ship, review, then how the session itself is run. A user also has their own, so a playbook id is any string.
 */
export const BUILTIN_DOMAINS = ['design', 'ai', 'testing-mobile', 'testing-web', 'testing-backend', 'voice', 'release', 'review', 'workstyle'] as const;

export type DomainId = string;

export const RULE_TYPES = ['rule', 'procedure', 'environment', 'redline'] as const;
export type RuleType = (typeof RULE_TYPES)[number];

/**
 * Which projects a rule covers:
 * - `global`: every project, every session.
 * - `has:<trait>[,<trait>…]`: repos with any of those traits (traits.ts).
 * - `project:<root>[|<root>…]`: those repos (projects.ts); a name a user typed also works.
 */
export type Scope = 'global' | `has:${string}` | `project:${string}`;
/** The shape of a stored scope; trait names are checked with validScope (scope.ts). */
export const SCOPE_RE = /^(global|has:[a-z0-9-]+(?:,[a-z0-9-]+)*|project:.+)$/;

export interface Evidence {
  id: string;
  kind: 'prompt' | 'review-comment' | 'edit';
  text: string;
  project: string;
  ts: string;
  /** session file#line or comment URL */
  ref: string;
  /** What it answers: the agent's last words, or the diff a review comment is on. */
  context?: string | null;
  /** Files it is about (project-relative). */
  files?: string[];
}

export interface Candidate {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: Scope;
  text: string;
  evidenceIds: string[];
  confidence: number;
  /**
   * `expired`: left undecided in the Inbox for config inboxExpiryDays with nothing new said about it (expireCandidates).
   * `dismissed`: the developer chose "Not now". Unlike `rejected` it teaches nothing: it can be restored, and if the
   * habit comes up again it is suggested afresh.
   */
  status: 'pending' | 'accepted' | 'rejected' | 'expired' | 'dismissed';
  /** A pending candidate it disagrees with (shown as a pair), or an accepted rule it contradicts (a warning). */
  conflictsWith?: string;
  /** Says roughly what this other pending candidate says (same habit, maybe another type); shown together, never merged. */
  relatedTo?: string;
  /** Set on a combined rule written from a same-habit group: the pending candidates it stands for. */
  combines?: string[];
  /** Only when working on files matching these patterns (project-relative globs); absent: no limit. */
  paths?: string[];
  /**
   * The file it was imported from (playbooks/transfer.ts). It is someone's rule, not something the developer said: it has
   * no quotes, and learning and "Decide for me" leave it alone until the developer decides.
   */
  imported?: string;
}

export interface Rule {
  id: string;
  domain: DomainId;
  type: RuleType;
  scope: Scope;
  text: string;
  evidenceIds: string[];
  confidence: number;
  updatedAt: string;
  /** Only when working on files matching these patterns (project-relative globs, playbooks/scope.ts validPaths); absent: no limit. */
  paths?: string[];
}
