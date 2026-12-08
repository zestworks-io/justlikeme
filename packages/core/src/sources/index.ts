import { AGENTS, type AgentKey } from '../agents/index.js';
import type { AgentId, Source } from '../types.js';

/** Registry of session sources: every agent descriptor that has one. A new agent adds one descriptor. */
export function allSources(): Source[] {
  return AGENTS.flatMap((a) => (a.source ? [a.source] : []));
}

/** The settings key of a session source (config AGENT_KEYS): Claude Code's sessions are stored as `claude-code`. */
export const agentKey = (agent: AgentId): AgentKey => (agent === 'claude-code' ? 'claude' : agent);

/** The session source of an agent key. */
export const sourceOf = (key: AgentKey): Source => {
  const s = AGENTS.find((a) => a.key === key)?.source;
  if (!s) throw new Error(`${key} has no session source`);
  return s;
};
