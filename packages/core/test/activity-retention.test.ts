import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { openDb } from '../src/db.js';
import { finishRun, listRuns, pruneRuns, startRun } from '../src/runs.js';
import { useTempHome } from './helpers/home.js';

const home = useTempHome('jlm-retention-');

/** A finished run that started at `at`. */
function runAt(db: ReturnType<typeof openDb>, at: string, status: 'done' | 'running' = 'done') {
  const r = startRun(db, 'learn', { startedAt: at });
  if (status === 'done') finishRun(db, r.id, { status: 'done' });
  return r;
}

describe('Activity retention', () => {
  const now = new Date('2026-12-20T12:00:00Z');

  it('deletes runs older than the setting, with their folders and leftover folders of old versions', () => {
    const db = openDb(':memory:');
    const old = runAt(db, '2026-08-01T10:00:00.000Z');
    const recent = runAt(db, '2026-11-25T10:00:00.000Z');
    const stray = join(home.root(), 'jlm', 'runs', '2026-07-01T06-01-24-818Z-test-web-12a11c');
    mkdirSync(stray, { recursive: true });
    expect(pruneRuns(db, 90, now)).toBe(1);
    expect(listRuns(db, 10).map((r) => r.id)).toEqual([recent.id]);
    expect(existsSync(join(home.root(), 'jlm', 'runs', old.id))).toBe(false);
    expect(existsSync(join(home.root(), 'jlm', 'runs', recent.id))).toBe(true);
    expect(existsSync(stray)).toBe(false);
  });

  it("keeps this month's runs whatever the setting (the monthly spending counts them), one running now, and everything at 0", () => {
    const db = openDb(':memory:');
    const thisMonth = runAt(db, '2026-12-01T10:00:00.000Z');
    const going = runAt(db, '2026-12-05T10:00:00.000Z', 'running');
    runAt(db, '2026-11-01T10:00:00.000Z');
    const stuck = runAt(db, '2026-09-01T10:00:00.000Z', 'running');
    expect(pruneRuns(db, 0, now)).toBe(0);
    // Still marked running from months back: a crash left it, it goes too.
    expect(pruneRuns(db, 7, now)).toBe(2);
    expect(listRuns(db, 10).map((r) => r.id).sort()).toEqual([going.id, thisMonth.id].sort());
    expect(listRuns(db, 10).some((r) => r.id === stuck.id)).toBe(false);
  });
});
