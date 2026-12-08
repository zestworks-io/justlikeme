import { describe, it, expect, afterEach } from 'vitest';
import { pathWithin, scopeLabel, setLeftOut } from '../src/types';

describe('rules scoped to a left-out repo', () => {
  afterEach(() => setLeftOut([]));
  it('say so on their scope chip, and only when every repo they name is left out', () => {
    expect(scopeLabel('project:/w/site')).toBe('Only site');
    setLeftOut(['/w/site']);
    expect(scopeLabel('project:/w/site')).toBe('Only site · left out');
    expect(scopeLabel('project:/w/site|/w/app')).toBe('site + 1 more');
    expect(scopeLabel('global')).toBe('All projects');
  });
});

describe('pathWithin', () => {
  it('matches a folder and what is inside it, with either separator, never a sibling with the same start', () => {
    expect(pathWithin('/w/client/web', '/w/client')).toBe(true);
    expect(pathWithin('/w/client', '/w/client/')).toBe(true);
    expect(pathWithin('/w/clientele', '/w/client')).toBe(false);
    expect(pathWithin('C:\\code\\app\\web', 'C:\\code\\app')).toBe(true);
    expect(pathWithin('C:\\code\\apple', 'C:\\code\\app')).toBe(false);
  });
  it('a rule naming a folder inside a left-out repo says so', () => {
    setLeftOut(['/w/site']);
    expect(scopeLabel('project:/w/site/docs')).toMatch(/left out$/);
    setLeftOut([]);
  });
});
