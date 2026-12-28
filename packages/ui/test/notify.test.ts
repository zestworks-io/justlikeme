import { describe, it, expect } from 'vitest';
import { notificationFor } from '../src/notify';

describe('notificationFor', () => {
  it("announces a usage-limit wait with when it goes on, not a pause of the user's own", () => {
    const until = new Date(Date.now() + 3 * 3_600_000).toISOString();
    const n = notificationFor({ type: 'notify', kind: 'paused', job: 'learn', reason: 'quota: usage limit reached', until })!;
    expect(n.title).toBe('Learning is waiting');
    expect(n.body).toMatch(/^Your agent's usage limit is reached\. It tries again .+\.$/);
    expect(notificationFor({ type: 'notify', kind: 'paused', job: 'learn', reason: 'paused by user' })).toBeNull();
  });
  it('says which agent is signed out or gone, and where to see the next step', () => {
    expect(notificationFor({ type: 'notify', kind: 'signed-out', agent: 'codex', reason: 'not-logged-in' })).toEqual({
      title: "Learning can't run",
      body: 'Codex is signed out. Open JustLikeMe, then Agents, to see how to sign in.',
    });
    expect(notificationFor({ type: 'notify', kind: 'signed-out', agent: 'claude', reason: 'not-installed' })!.body).toMatch(/^Claude Code was not found\./);
  });
  it('reminds with counts only, and of nothing when nothing waits', () => {
    expect(notificationFor({ type: 'notify', kind: 'waiting', decisions: 3, unapplied: 1 })).toEqual({ title: 'Waiting for you in JustLikeMe', body: '3 decisions waiting · 1 rule not applied yet' });
    expect(notificationFor({ type: 'notify', kind: 'waiting', decisions: 1, unapplied: 0 })!.body).toBe('1 decision waiting');
    expect(notificationFor({ type: 'notify', kind: 'waiting', decisions: 0, unapplied: 0 })).toBeNull();
  });
  it('stays quiet for routine learning runs and other events', () => {
    expect(notificationFor({ type: 'notify', kind: 'run', job: 'learn', run: { status: 'done' } })).toBeNull();
    expect(notificationFor({ type: 'scan' })).toBeNull();
  });
});
