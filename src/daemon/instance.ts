// Lets only one program run at a time.
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import type { Paths } from '../shared/paths.js'

const SQLITE_BUSY = 5
// Two that start at the same moment are in each other's way for an instant. Without some patience both would give up.
const PATIENCE_MS = 1000

const isBusy = (error: unknown): boolean =>
  error instanceof Error && 'errcode' in error && Number(error.errcode) % 256 === SQLITE_BUSY

const pidIn = (path: string): string => {
  try {
    return /^\d+$/.exec(readFileSync(path, 'utf8'))?.[0] ?? 'unknown'
  } catch {
    // The other one has only just started.
    return 'unknown'
  }
}

export interface Instance {
  release(): void
}

// Node cannot lock a file, but SQLite can. The system ends the lock with the process, also after a kill, and of two
// programs that start at the same moment only one gets it.
export const takeInstance = ({ lock, pid }: Pick<Paths, 'lock' | 'pid'>): Instance => {
  const db = new DatabaseSync(lock, { timeout: PATIENCE_MS })
  try {
    db.exec('BEGIN EXCLUSIVE')
  } catch (error) {
    db.close()
    throw isBusy(error) ? new Error(`babysit is already running (pid ${pidIn(pid)})`) : error
  }
  writeFileSync(pid, String(process.pid), { mode: 0o600 })
  return {
    release: () => {
      rmSync(pid, { force: true })
      db.close()
    },
  }
}
