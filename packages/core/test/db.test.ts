import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { getSetting, openDb, schemaVersion, setSetting, tx, type Db, type Migration } from '../src/db.js';

describe('openDb migrations', () => {
  let dir = '';
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'jlm-db-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const version = (db: Db) => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  const v2: Migration[] = [{ version: 2, up: "CREATE TABLE notes (id TEXT PRIMARY KEY); INSERT INTO notes VALUES ('migrated');" }];

  it('creates a fresh database at the current version, with busy_timeout set', () => {
    const db = openDb(join(dir, 'jlm.db'));
    expect(version(db)).toBe(1);
    expect(db.prepare('PRAGMA busy_timeout').get()).toEqual({ timeout: 5000 });
    expect(existsSync(join(dir, 'jlm.db.bak-v1'))).toBe(false);
    db.close();
  });

  it('opens a version 1 database again without migrating or backing it up', () => {
    const file = join(dir, 'jlm.db');
    const a = openDb(file);
    setSetting(a, 'k', 'v');
    a.close();
    const b = openDb(file);
    expect(version(b)).toBe(1);
    expect(getSetting(b, 'k')).toBe('v');
    expect(readdirSync(dir).filter((n) => n.includes('.bak-'))).toEqual([]);
    b.close();
  });

  it('migrates v1 to v2 after a backup, and only once', () => {
    const file = join(dir, 'jlm.db');
    const a = openDb(file);
    setSetting(a, 'k', 'v');
    a.close();
    const b = openDb(file, { migrations: v2 });
    expect(version(b)).toBe(2);
    expect(b.prepare('SELECT id FROM notes').all()).toEqual([{ id: 'migrated' }]);
    expect(getSetting(b, 'k')).toBe('v');
    b.close();
    // The backup is the database as it was before the migration.
    const bak = new DatabaseSync(join(dir, 'jlm.db.bak-v1'), { readOnly: true });
    expect(bak.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
    expect(bak.prepare("SELECT value FROM settings WHERE key = 'k'").get()).toEqual({ value: 'v' });
    expect(bak.prepare("SELECT name FROM sqlite_master WHERE name = 'notes'").get()).toBeUndefined();
    bak.close();
    const c = openDb(file, { migrations: v2 });
    expect(c.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 1 });
    c.close();
  });

  it('runs every migration on a fresh database', () => {
    const db = openDb(join(dir, 'jlm.db'), { migrations: v2 });
    expect(version(db)).toBe(2);
    expect(db.prepare('SELECT COUNT(*) AS n FROM notes').get()).toEqual({ n: 1 });
    db.close();
  });

  it('rolls back a failing migration and leaves the version as it was', () => {
    const file = join(dir, 'jlm.db');
    openDb(file).close();
    const bad: Migration[] = [
      {
        version: 2,
        up: (db) => {
          db.exec('CREATE TABLE half (x)');
          throw new Error('boom');
        },
      },
    ];
    expect(() => openDb(file, { migrations: bad })).toThrow(/migration to schema 2 failed: boom/);
    const db = openDb(file);
    expect(version(db)).toBe(1);
    expect(db.prepare("SELECT name FROM sqlite_master WHERE name = 'half'").get()).toBeUndefined();
    db.close();
  });

  it('refuses a database written by a newer build, without touching it', () => {
    const file = join(dir, 'jlm.db');
    const raw = new DatabaseSync(file);
    raw.exec('CREATE TABLE future (x); PRAGMA user_version = 7;');
    raw.close();
    expect(() => openDb(file)).toThrow(/newer version of JustLikeMe \(schema 7; this build understands up to 1\)/);
    const again = new DatabaseSync(file, { readOnly: true });
    expect(again.prepare('PRAGMA user_version').get()).toEqual({ user_version: 7 });
    expect(again.prepare("SELECT name FROM sqlite_master WHERE name = 'settings'").get()).toBeUndefined();
    again.close();
  });

  it('rejects a migration list with a gap', () => {
    expect(() => schemaVersion([{ version: 3, up: '' }])).toThrow(/expected 2/);
  });

  it.runIf(process.platform !== 'win32')('creates the data folder owner-only and tightens a looser one', () => {
    const home = join(dir, 'home');
    const saved = process.env.JLM_HOME;
    process.env.JLM_HOME = home;
    try {
      openDb().close();
      expect(statSync(home).mode & 0o777).toBe(0o700);
      chmodSync(home, 0o755);
      openDb().close();
      expect(statSync(home).mode & 0o777).toBe(0o700);
    } finally {
      if (saved === undefined) delete process.env.JLM_HOME;
      else process.env.JLM_HOME = saved;
    }
  });
});

describe('tx', () => {
  it('can be nested: the inner call joins the outer transaction', () => {
    const db = openDb(':memory:');
    tx(db, () => {
      db.prepare("INSERT INTO settings (key, value) VALUES ('a', '1')").run();
      tx(db, () => db.prepare("INSERT INTO settings (key, value) VALUES ('b', '2')").run());
    });
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 2 });
  });

  it('rolls back everything when the outer transaction fails', () => {
    const db = openDb(':memory:');
    expect(() =>
      tx(db, () => {
        tx(db, () => db.prepare("INSERT INTO settings (key, value) VALUES ('b', '2')").run());
        throw new Error('boom');
      }),
    ).toThrow('boom');
    expect(db.prepare('SELECT COUNT(*) AS n FROM settings').get()).toEqual({ n: 0 });
  });
});
