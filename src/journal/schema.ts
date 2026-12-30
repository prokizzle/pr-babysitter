// Opens the journal's database file: creates it, checks it, and puts a damaged one aside.
import { chmodSync, closeSync, existsSync, openSync, renameSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

const SCHEMA_VERSION = 1
const OWNER_ONLY = 0o600
const BUSY_TIMEOUT_MS = 5000
// SQLite's primary result codes for a damaged file and for a file that is no database.
const DAMAGE_CODES: readonly number[] = [11, 26]

const TABLES = `
  CREATE TABLE schema_version (version INTEGER NOT NULL) STRICT;
  CREATE TABLE events (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at INTEGER NOT NULL,
    repo TEXT NOT NULL,
    pr INTEGER,
    type TEXT NOT NULL,
    action_id TEXT,
    reason TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX events_by_pr ON events (repo, pr);
  CREATE INDEX events_by_time ON events (at);
  CREATE TABLE actions (
    id TEXT PRIMARY KEY,
    state TEXT NOT NULL CHECK (state IN ('unfinished', 'done', 'failed')),
    -- The latest intent.
    event_id INTEGER NOT NULL REFERENCES events (id)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE pr_history (
    repo TEXT NOT NULL,
    pr INTEGER NOT NULL,
    history TEXT NOT NULL,
    PRIMARY KEY (repo, pr)
  ) STRICT, WITHOUT ROWID;
  CREATE TABLE spending (
    repo TEXT NOT NULL,
    day TEXT NOT NULL,
    usd REAL NOT NULL,
    estimated INTEGER NOT NULL CHECK (estimated IN (0, 1)),
    PRIMARY KEY (repo, day)
  ) STRICT, WITHOUT ROWID;
`

class DamagedFile extends Error {}

/** Whether SQLite found the file itself damaged. Only a new start repairs that. */
export const isDamage = (error: unknown): error is Error =>
  error instanceof DamagedFile ||
  (error instanceof Error &&
    'errcode' in error &&
    typeof error.errcode === 'number' &&
    DAMAGE_CODES.includes(error.errcode & 0xff))

const createTables = (db: DatabaseSync): void => {
  db.exec(`BEGIN IMMEDIATE; ${TABLES}`)
  db.prepare('INSERT INTO schema_version (version) VALUES (?)').run(SCHEMA_VERSION)
  db.exec('COMMIT')
}

const checkVersion = (db: DatabaseSync, path: string): void => {
  const hasVersion = db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'schema_version'").get()
  if (hasVersion === undefined) throw new DamagedFile('it is not a journal')
  const version = db.prepare('SELECT max(version) AS version FROM schema_version').get()?.['version']
  if (typeof version !== 'number' || version < 1) throw new DamagedFile('it has no valid version')
  if (version > SCHEMA_VERSION)
    throw new Error(
      `The journal ${path} has version ${version}, but this babysit only knows version ${SCHEMA_VERSION}. Update babysit.`,
    )
}

const checkFile = (db: DatabaseSync, path: string): void => {
  const problem = db.prepare('PRAGMA integrity_check(1)').get()?.['integrity_check']
  if (problem !== 'ok') throw new DamagedFile(String(problem))
  if (db.prepare('SELECT 1 FROM sqlite_schema').get() === undefined) createTables(db)
  else checkVersion(db, path)
}

const openChecked = (path: string): DatabaseSync => {
  // SQLite gives the files it puts beside this one the same mode.
  closeSync(openSync(path, 'a', OWNER_ONLY))
  chmodSync(path, OWNER_ONLY)
  const db = new DatabaseSync(path, { timeout: BUSY_TIMEOUT_MS })
  try {
    checkFile(db, path)
    // A commit is on the disk before it returns, so a finished action is never forgotten.
    db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = FULL')
    return db
  } catch (error) {
    db.close()
    throw error
  }
}

// The database itself goes last. After a crash in between it is still damaged, and is put aside again.
const putAside = (path: string, target: string): void => {
  for (const suffix of ['-wal', '-shm', ''])
    if (existsSync(path + suffix)) renameSync(path + suffix, target + suffix)
}

export interface OpenedFile {
  readonly db: DatabaseSync
  readonly damaged: { readonly movedTo: string; readonly detail: string } | null
}

export const openFile = (path: string, now: number): OpenedFile => {
  try {
    return { db: openChecked(path), damaged: null }
  } catch (error) {
    if (!isDamage(error)) throw error
    const movedTo = `${path}.corrupt-${now}`
    putAside(path, movedTo)
    return { db: openChecked(path), damaged: { movedTo, detail: error.message } }
  }
}
