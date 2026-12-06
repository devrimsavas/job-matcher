// SQLite database layer. One file on disk (data/jobmatcher.db), opened once at
// startup. The schema is defined in full up front — including the auth tables
// (users / login_tokens / sessions) that step 2 (magic-link login) will use —
// so the data model is complete from the start rather than grown ad hoc.
//
// better-sqlite3 is synchronous, which matches the store's synchronous API, so
// callers don't have to become async.
import Database from 'better-sqlite3';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';

// Until magic-link login lands (step 2), everything belongs to one implicit user
// so the app keeps working exactly as before. Step 4 threads the real user id in.
export const DEFAULT_USER_ID = 'default';

export type DB = Database.Database;

let db: DB | null = null;

export function getDb(): DB {
  if (!db) throw new Error('DB not initialised — call initDb() first');
  return db;
}

export function initDb(): DB {
  const dir = process.env.DATA_DIR ?? './data';
  mkdirSync(dir, { recursive: true });
  db = new Database(join(dir, 'jobmatcher.db'));
  db.pragma('journal_mode = WAL'); // better concurrency; safe for a single-process server
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(d: DB): void {
  d.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id         TEXT PRIMARY KEY,
      email      TEXT UNIQUE NOT NULL,
      created_at TEXT NOT NULL,
      min_score  INTEGER NOT NULL DEFAULT 50
    );

    CREATE TABLE IF NOT EXISTS skills (
      user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id      TEXT NOT NULL,
      label   TEXT NOT NULL,
      aliases TEXT NOT NULL,            -- JSON string[]
      grp     TEXT,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS profile (
      user_id   TEXT PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      name      TEXT NOT NULL DEFAULT '',
      skill_ids TEXT NOT NULL DEFAULT '[]'  -- JSON string[]
    );

    CREATE TABLE IF NOT EXISTS saved (
      user_id  TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id       TEXT NOT NULL,
      data     TEXT NOT NULL,           -- JSON SavedJob
      saved_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    );

    CREATE TABLE IF NOT EXISTS searches (
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      id         TEXT NOT NULL,
      data       TEXT NOT NULL,         -- JSON SavedSearch
      created_at TEXT NOT NULL,
      PRIMARY KEY (user_id, id)
    );

    -- Auth tables — populated in step 2 (magic-link login).
    CREATE TABLE IF NOT EXISTS login_tokens (
      token      TEXT PRIMARY KEY,
      email      TEXT NOT NULL,
      expires_at TEXT NOT NULL,
      used       INTEGER NOT NULL DEFAULT 0
    );

    CREATE TABLE IF NOT EXISTS sessions (
      id         TEXT PRIMARY KEY,
      user_id    TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at TEXT NOT NULL
    );
  `);

  // add last_login to users if an older DB predates it
  const ucols = d.prepare('PRAGMA table_info(users)').all() as Array<{ name: string }>;
  if (!ucols.some((c) => c.name === 'last_login')) d.exec('ALTER TABLE users ADD COLUMN last_login TEXT');
}
