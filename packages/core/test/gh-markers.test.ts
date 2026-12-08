import { expect, it } from 'vitest';
import { getSetting, openDb, setSetting } from '../src/db.js';
import { removeExclusion, scan } from '../src/indexer.js';

it('re-including a repository forgets which of its pull requests were read', () => {
  const db = openDb(':memory:');
  setSetting(db, 'gh-pr:acme/web#1', '2026-12-01T00:00:00Z');
  setSetting(db, 'gh-pr:acme/web2#1', '2026-12-01T00:00:00Z');
  setSetting(db, 'gh-pr:acme_web#1', '2026-12-01T00:00:00Z');
  removeExclusion(db, 'project', 'github:acme/web');
  expect(getSetting(db, 'gh-pr:acme/web#1')).toBeUndefined();
  expect(getSetting(db, 'gh-pr:acme/web2#1')).toBeDefined();
  expect(getSetting(db, 'gh-pr:acme_web#1')).toBeDefined();
});

it('a window reaching further back forgets which pull requests were read', async () => {
  const db = openDb(':memory:');
  await scan(db, { sources: [], since: '2026-11-01T00:00:00Z' });
  setSetting(db, 'gh-pr:acme/web#1', '2026-12-01T00:00:00Z');
  await scan(db, { sources: [], since: '2026-11-01T00:00:00Z' });
  expect(getSetting(db, 'gh-pr:acme/web#1')).toBeDefined();
  await scan(db, { sources: [], since: '2026-09-01T00:00:00Z' });
  expect(getSetting(db, 'gh-pr:acme/web#1')).toBeUndefined();
});
