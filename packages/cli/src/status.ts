import { plural, table } from './format.js';
import type { Status } from './service.js';

/** When something happens next: the time alone when that is today. */
function when(iso: string, now: Date): string {
  const d = new Date(iso);
  return d.toDateString() === now.toDateString() ? `at ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : `on ${d.toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })}`;
}

/** Why learning is not running on its schedule, and what to do; undefined while it is. */
function learningStopped(s: Status, now: Date): string | undefined {
  const job = s.jobs?.find((j) => j.name === 'learn' && j.paused);
  if (job?.pausedUntil) return `waiting for your agent's usage limit; it tries again ${when(job.pausedUntil, now)}`;
  if (job?.pauseReason === 'paused by user') return 'off: nothing new is learned until you turn it on (jlm config set learn true)';
  if (job) return `paused: ${(job.pauseReason ?? 'no reason given').replace(/^[a-z-]+: /, '')}`;
  if (s.spending?.over) return `stopped: this month's budget of $${s.spending.budgetUsd} is used up. Raise it (jlm config set monthlyBudgetUsd <amount>), or wait for next month`;
  return undefined;
}

/** `jlm status`: what was learned, what waits for you, and only then what is wrong. `service`: whether one runs, in words. */
export function describeStatus(s: Status, service: string, now = new Date()): string {
  const c = s.counts;
  const inApp = [c.playbooks && plural(c.playbooks, 'suggested playbook'), c.notFollowed && `${plural(c.notFollowed, 'rule')} your agents are not following`].filter(Boolean);
  // A service that just started counts them a moment later (core unapplied()), and says so by leaving the count out.
  const applied = c.unapplied === undefined && s.onboarded ? ' (still checking whether all are applied)' : c.unapplied ? ` (${c.unapplied} not applied yet: jlm apply)` : '';
  const stopped = learningStopped(s, now);
  const bad = s.configProblem ?? [];
  const rows: [string, string][] = [
    ['Rules', `${c.rules}${applied}`],
    ['Inbox', c.pending ? `${plural(c.pending, 'suggestion')} to review (jlm review)` : 'nothing to review'],
  ];
  if (inApp.length) rows.push(['In the app', `${inApp.join(', ')} (jlm ui)`]);
  rows.push(['Quotes', `${c.evidence} from your sessions`]);
  if (stopped) rows.push(['Learning', stopped]);
  if (bad.length) rows.push(['Settings', `${bad.join(', ')} could not be read, so the default is used: set ${bad.length === 1 ? 'it' : 'them'} again with jlm config`]);
  if (s.lastScanError) rows.push(['Sessions', `the last reading of your sessions failed: ${s.lastScanError}`]);
  rows.push(['Service', service]);
  if (!s.onboarded) rows.push(['Setup', 'not finished: jlm ui']);
  return table(rows);
}
