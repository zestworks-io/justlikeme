import { describe, expect, it } from 'vitest';
import { AppUpdates, UPDATE_REQUEST } from '../src/appupdate.js';

describe('AppUpdates', () => {
  it('asks the app on one line, and follows what it answers, whole lines only', () => {
    const wrote: string[] = [];
    const u = new AppUpdates((l) => wrote.push(l));
    expect(u.state).toEqual({ state: 'unavailable' });
    expect(u.request()).toEqual({ state: 'checking' });
    expect(wrote).toEqual([`${UPDATE_REQUEST}\n`]);
    u.read('quit\nupdate {"state":"rea');
    expect(u.state).toEqual({ state: 'checking' });
    u.read('dy","version":"0.3.0"}\nupdate not json\n');
    expect(u.state).toEqual({ state: 'ready', version: '0.3.0' });
  });
});
