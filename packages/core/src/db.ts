import type { DatabaseSync } from 'node:sqlite';
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { ensureJlmHome, jlmHome } from './paths.js';

export type Db = DatabaseSync;

/**
 * The schema as of version 1. It is never edited again: a change that needs more than a new nullable column, a table
 * older builds can ignore, or an index is a new entry in MIGRATIONS (see openDb). New nullable columns go in COLUMNS,
 * new tables and indexes in ADDED; both are added in place on every open.
 */
const SCHEMA = `
  CREATE TABLE files (path TEXT PRIMARY KEY, mtime REAL NOT NULL, size INTEGER NOT NULL, scanned_at TEXT NOT NULL);
  CREATE TABLE sessions (id TEXT PRIMARY KEY, agent TEXT NOT NULL, file TEXT NOT NULL, project TEXT NOT NULL, started_at TEXT, ended_at TEXT);
  CREATE TABLE evidence (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, text TEXT NOT NULL, project TEXT NOT NULL, ts TEXT NOT NULL,
    ref TEXT NOT NULL, session_id TEXT, context TEXT, created_at TEXT NOT NULL, distilled_at TEXT);
  CREATE INDEX evidence_ts ON evidence(ts);
  CREATE INDEX evidence_project ON evidence(project);
  -- Suggested rules. related_to: the combined rule this one is folded under; combines: for a combined rule, the ids it
  -- stands for (JSON); similar_to: an accepted rule the dedupe model judged this restates but could not attach it to;
  -- not_similar: accepted rules the developer said it is not the same as (JSON ids).
  CREATE TABLE candidates (
    id TEXT PRIMARY KEY, domain TEXT NOT NULL, type TEXT NOT NULL, scope TEXT NOT NULL, text TEXT NOT NULL,
    evidence_ids TEXT NOT NULL, confidence REAL NOT NULL, status TEXT NOT NULL, conflicts_with TEXT,
    promotion_of TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    related_to TEXT, combines TEXT, similar_to TEXT, not_similar TEXT);
  CREATE TABLE rules_meta (
    id TEXT PRIMARY KEY, domain TEXT NOT NULL, evidence_ids TEXT NOT NULL, confidence REAL NOT NULL, updated_at TEXT NOT NULL,
    orphan INTEGER NOT NULL DEFAULT 0, text TEXT NOT NULL DEFAULT '', type TEXT NOT NULL DEFAULT 'rule',
    scope TEXT NOT NULL DEFAULT 'global');
  CREATE TABLE runs (id TEXT PRIMARY KEY, task TEXT NOT NULL, started_at TEXT NOT NULL, status TEXT NOT NULL, record TEXT NOT NULL);
  CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE exclusions (kind TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY (kind, value));
`;

/**
 * Columns added since the schema was set (no data changes, so no version bump): added when missing on every open.
 * candidates.paths / rules_meta.paths: a rule's path limits (JSON); evidence.files: files the agent edited near a prompt (JSON);
 * candidates.imported: the file a suggestion was imported from.
 */
const COLUMNS: [table: string, column: string, type: string][] = [
  ['candidates', 'paths', 'TEXT'],
  ['candidates', 'imported', 'TEXT'],
  ['rules_meta', 'paths', 'TEXT'],
  ['evidence', 'files', 'TEXT'],
  // sessions.title: Claude Code's name for the session; files.resume: where an append-only file's next read starts (JSON).
  ['sessions', 'title', 'TEXT'],
  ['files', 'resume', 'TEXT'],
];

function ensureColumns(db: Db): void {
  for (const [table, column, type] of COLUMNS) {
    const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
    // A table a later migration creates (or dropped) is left to that migration.
    if (cols.length && !cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
  }
}

/** One schema step: takes a database at `version - 1` to `version`. Runs in a transaction with user_version. */
export interface Migration {
  version: number;
  up: string | ((db: Db) => void);
}

/**
 * Every schema change after version 1, in order (2, 3, ...). Append only: a released entry is never edited, since
 * databases already past it will not run it again.
 */
export const MIGRATIONS: readonly Migration[] = [];

/** The schema version a migration list leads to (version 1 is SCHEMA). */
export function schemaVersion(migrations: readonly Migration[] = MIGRATIONS): number {
  migrations.forEach((m, i) => {
    if (m.version !== i + 2) throw new Error(`db: migration ${i} has version ${m.version}, expected ${i + 2}`);
  });
  return 1 + migrations.length;
}

/** IMMEDIATE: takes the write lock first, so another process opening the same file waits instead of racing. */
function inTx(db: Db, fn: () => void): void {
  db.exec('BEGIN IMMEDIATE');
  try {
    fn();
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

/**
 * Tables and indexes added since the schema was set, which older builds can ignore: created when missing on every open.
 * agent_posts: what local agent sessions posted to GitHub (postKey'd command text), so a review comment an agent posted
 * with the user's login is known for one (agentwritten.ts); ts: when, to drop ones older than the scan window.
 */
const ADDED = `
  CREATE TABLE IF NOT EXISTS agent_posts (text TEXT PRIMARY KEY, ts TEXT NOT NULL);
  CREATE INDEX IF NOT EXISTS evidence_session ON evidence(session_id, ts);
  CREATE INDEX IF NOT EXISTS evidence_files_pending ON evidence(session_id) WHERE files IS NULL;
`;

/** node:sqlite, loaded lazily so the CLI can filter Node's "SQLite is experimental" warning before it fires. */
function sqlite(): typeof import('node:sqlite') {
  // `require` exists in CJS bundles (the desktop sidecar); ESM falls back to createRequire.
  const req = typeof require === 'function' ? require : createRequire(import.meta.url);
  return req('node:sqlite') as typeof import('node:sqlite');
}

/** Another program's SQLite file (an agent's session store), opened read-only. */
export function openReadOnly(file: string): Db {
  return new (sqlite().DatabaseSync)(file, { readOnly: true });
}

/** Where openDb keeps a copy of the database before migrating it from `version`. */
export const backupFile = (file: string, version: number): string => `${file}.bak-v${version}`;

/**
 * Opens (creating or migrating) JustLikeMe's database. A database at an older version is copied to
 * `<file>.bak-v<old>` and then migrated step by step; one written by a newer build is refused untouched.
 * `migrations` is a test seam.
 */
export function openDb(file: string = join(jlmHome(), 'jlm.db'), opts: { migrations?: readonly Migration[] } = {}): Db {
  const migrations = opts.migrations ?? MIGRATIONS;
  const latest = schemaVersion(migrations);
  if (file !== ':memory:') {
    // The data folder holds prompts and the daemon token: owner-only.
    if (resolve(dirname(file)) === resolve(jlmHome())) ensureJlmHome();
    else mkdirSync(dirname(file), { recursive: true });
  }
  const db = new (sqlite().DatabaseSync)(file);
  // busy_timeout: the CLI and the daemon may write at once; wait for the lock instead of failing with SQLITE_BUSY.
  db.exec('PRAGMA busy_timeout = 5000; PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');
  const { user_version: version } = db.prepare('PRAGMA user_version').get() as { user_version: number };
  if (version > latest) {
    db.close();
    throw new Error(
      `${file} was written by a newer version of JustLikeMe (schema ${version}; this build understands up to ${latest}). ` +
        'Update JustLikeMe, or move the file aside to start fresh.',
    );
  }
  try {
    // Under the write lock each step looks again: another process (the CLI beside the daemon) may have done it.
    const current = () => (db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
    if (version === 0) {
      inTx(db, () => {
        if (current() !== 0) return;
        db.exec(SCHEMA);
        db.exec('PRAGMA user_version = 1');
      });
    } else if (version < latest && file !== ':memory:') {
      const bak = backupFile(file, version);
      // A consistent copy, WAL contents included (a plain file copy could miss them), written under a name of this
      // process's own and then moved into place, so two openers never write one file.
      const tmp = `${bak}.tmp-${process.pid}`;
      if (existsSync(tmp)) rmSync(tmp);
      db.prepare('VACUUM INTO ?').run(tmp);
      renameSync(tmp, bak);
    }
    // Columns the migrations may rely on, then each step in its own transaction.
    ensureColumns(db);
    for (const m of migrations) {
      if (m.version <= Math.max(version, 1)) continue;
      try {
        inTx(db, () => {
          if (current() >= m.version) return;
          if (typeof m.up === 'string') db.exec(m.up);
          else m.up(db);
          db.exec(`PRAGMA user_version = ${m.version}`);
        });
      } catch (e) {
        throw new Error(`${file}: migration to schema ${m.version} failed: ${(e as Error).message}`, { cause: e });
      }
    }
    // Indexes and added columns change no data, so they are added in place.
    ensureColumns(db);
    db.exec(ADDED);
  } catch (e) {
    db.close();
    throw e;
  }
  return db;
}

export function getSetting(db: Db, key: string): string | undefined {
  return (db.prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined)?.value;
}
export function setSetting(db: Db, key: string, value: string): void {
  db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
}
export function deleteSetting(db: Db, key: string): void {
  db.prepare('DELETE FROM settings WHERE key = ?').run(key);
}
/** Settings whose key starts with `prefix`. */
export function settingsLike(db: Db, prefix: string): { key: string; value: string }[] {
  return db.prepare('SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?').all(prefix.length, prefix) as { key: string; value: string }[];
}

/** Text to find as typed with `LIKE ? ESCAPE '\\'`. */
export const likeEscape = (v: string): string => v.replace(/[\\%_]/g, (c) => `\\${c}`);

const depth = new WeakMap<Db, number>();

/** Runs fn inside a transaction; nested calls join the outer one. */
export function tx<T>(db: Db, fn: () => T): T {
  const d = depth.get(db) ?? 0;
  if (d > 0) {
    depth.set(db, d + 1);
    try {
      return fn();
    } finally {
      depth.set(db, d);
    }
  }
  depth.set(db, 1);
  db.exec('BEGIN');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  } finally {
    depth.set(db, 0);
  }
}
