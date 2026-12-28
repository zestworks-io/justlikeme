import { plural, soon } from './format';
import { t } from './i18n';
import { AGENT_NAMES, type ApplyAgent } from './types';

/**
 * The system notification a core event gets in the desktop app, or null: learning waits for a usage limit, learning
 * cannot run (signed out, or its agent is gone), and the daily reminder of what waits (counts only: a notification
 * shows on a locked screen).
 */
export function notificationFor(e: { type: string; [k: string]: unknown }): { title: string; body: string } | null {
  if (e.type !== 'notify') return null;
  if (e.kind === 'paused' && e.until) return { title: t('Learning is waiting'), body: t("Your agent's usage limit is reached. It tries again {when}.", { when: soon(String(e.until)) }) };
  if (e.kind === 'signed-out') {
    const agent = AGENT_NAMES[e.agent as ApplyAgent] ?? String(e.agent);
    return {
      title: t("Learning can't run"),
      body: String(e.reason).includes('not-installed')
        ? t('{agent} was not found. Open JustLikeMe, then Agents, to see how to install it.', { agent })
        : t('{agent} is signed out. Open JustLikeMe, then Agents, to see how to sign in.', { agent }),
    };
  }
  if (e.kind === 'waiting') {
    const decisions = Number(e.decisions) || 0;
    const unapplied = Number(e.unapplied) || 0;
    const body = [
      decisions ? t('{decisions} waiting', { decisions: plural(decisions, 'decision') }) : '',
      unapplied ? t('{changes} not applied yet', { changes: plural(unapplied, 'rule') }) : '',
    ].filter(Boolean).join(' · ');
    return body ? { title: t('Waiting for you in JustLikeMe'), body } : null;
  }
  return null;
}
