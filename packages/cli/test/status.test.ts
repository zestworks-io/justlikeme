import { describe, it, expect } from 'vitest';
import { describeStatus } from '../src/status.js';
import type { Status } from '../src/service.js';

const NOW = new Date(2026, 11, 28, 10, 0);
const words = (o: Partial<Status> = {}, counts: Partial<Status['counts']> = {}) =>
  describeStatus({ playbooks: [], onboarded: true, ...o, counts: { rules: 12, pending: 0, evidence: 80, unapplied: 0, ...counts } }, 'running on port 1', NOW);
const learn = (o: object) => ({ jobs: [{ name: 'scan', paused: false }, { name: 'learn', paused: true, ...o }] });

describe('jlm status', () => {
  it('says only what is there when nothing is wrong', () => {
    expect(words()).toBe('Rules    12\nInbox    nothing to review\nQuotes   80 from your sessions\nService  running on port 1');
  });

  it('names what only the app decides', () => {
    const s = words({}, { pending: 3, playbooks: 1, notFollowed: 2, unapplied: 4 });
    expect(s).toContain('Rules       12 (4 not applied yet: jlm apply)');
    expect(s).toContain('Inbox       3 suggestions to review (jlm review)');
    expect(s).toContain('In the app  1 suggested playbook, 2 rules your agents are not following (jlm ui)');
  });

  it('learning turned off, waiting for a usage limit, paused by an older service, or out of budget', () => {
    expect(words(learn({ pauseReason: 'paused by user' }))).toMatch(/Learning +off: .*jlm config set learn true/);
    expect(words(learn({ pauseReason: 'quota: limit', pausedUntil: new Date(2026, 11, 28, 14, 5).toISOString() }))).toMatch(/Learning +waiting for your agent's usage limit; it tries again at .*05/);
    expect(words(learn({ pauseReason: 'quota: limit', pausedUntil: new Date(2026, 11, 29, 3, 0).toISOString() }))).toMatch(/tries again on .*29/);
    expect(words(learn({ pauseReason: 'quota: the usage limit was reached' }))).toMatch(/Learning +paused: the usage limit was reached/);
    expect(words({ spending: { over: true, budgetUsd: 20 } })).toMatch(/Learning +stopped: this month's budget of \$20 is used up/);
    expect(words({ spending: { over: false, budgetUsd: 20 } })).not.toContain('Learning');
  });

  it('a service that has not counted yet does not look as if all were applied', () => {
    expect(words({}, { unapplied: undefined })).toContain('12 (still checking whether all are applied)');
    expect(words({ onboarded: false }, { unapplied: undefined })).toMatch(/Rules +12\n[\s\S]*Setup +not finished: jlm ui/);
  });

  it('settings that were reset, and a reading that failed', () => {
    expect(words({ configProblem: ['minQuotes', 'review'], lastScanError: 'disk full' })).toMatch(/Settings +minQuotes, review could not be read, so the default is used: .*jlm config\nSessions +the last reading of your sessions failed: disk full/);
  });
});
