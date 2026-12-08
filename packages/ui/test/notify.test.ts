import { describe, it, expect } from 'vitest';
import { notificationFor } from '../src/notify';

describe('notificationFor', () => {
  it('announces paused learning with the reason', () => {
    expect(notificationFor({ type: 'notify', kind: 'paused', job: 'learn', reason: 'quota: usage limit reached' })).toEqual({
      title: 'Learning paused',
      body: 'quota: usage limit reached. Resume it from the inbox.',
    });
  });
  it('stays quiet for routine learning runs and other events', () => {
    expect(notificationFor({ type: 'notify', kind: 'run', job: 'learn', run: { status: 'done' } })).toBeNull();
    expect(notificationFor({ type: 'scan' })).toBeNull();
  });
});
