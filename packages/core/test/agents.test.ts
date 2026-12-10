import { describe, it, expect } from 'vitest';
import { AGENTS, agentByKey } from '../src/agents/index.js';
import { claudeHomeNeeded } from '../src/apply/apply.js';
import { AGENT_KEYS } from '../src/config.js';

describe('agent descriptors', () => {
  it('lists every agent JustLikeMe knows, in order', () => {
    expect(AGENTS.map((a) => a.key)).toEqual(['claude', 'codex', 'gemini', 'cursor', 'copilot', 'opencode', 'kilo', 'cline', 'antigravity']);
    expect([...AGENT_KEYS]).toEqual(AGENTS.map((a) => a.key));
  });

  it('describes how each agent reads rules', () => {
    expect(agentByKey('cursor').readsClaude).toEqual({ global: true, skills: true });
    expect(agentByKey('codex').projectRules).toBe('in-global');
    expect(agentByKey('claude').projectRules).toBe('local-file');
    expect(agentByKey('claude').runsLearning).toBe(true);
    expect(agentByKey('gemini').runsLearning).toBe(true);
    expect(agentByKey('cursor').runsLearning).toBe(false);
  });

  it("keeps Claude Code's files written while an agent that reads them is on", () => {
    expect(claudeHomeNeeded(new Set(['cursor']))).toEqual({ global: true, skills: true });
    expect(claudeHomeNeeded(new Set(['claude']))).toEqual({ global: true, skills: true });
    expect(claudeHomeNeeded(new Set(['codex']))).toEqual({ global: false, skills: false });
    expect(claudeHomeNeeded(new Set())).toEqual({ global: false, skills: false });
  });
});
