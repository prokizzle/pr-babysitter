// Transactions, and the listeners that hear of an event once it is committed.
import type { DatabaseSync } from 'node:sqlite'
import type { JournalEvent } from '../core/history.js'

type Listener = (e: JournalEvent) => void

export interface Transactions {
  transaction<T>(f: () => T): T
  // Tells the listeners after the commit. Call it inside a transaction.
  publish(e: JournalEvent): void
  onEvent(f: Listener): () => void
}

const createListeners = () => {
  let listeners: readonly { readonly hear: Listener }[] = []
  let waiting: readonly JournalEvent[] = []
  let isDelivering = false

  const tell = (hear: Listener, event: JournalEvent): void => {
    try {
      hear(event)
    } catch (error) {
      // The event is stored. Its writer must not take this for a failed write.
      process.emitWarning(`A journal listener failed: ${String(error)}`)
    }
  }
  return {
    add: (hear: Listener) => {
      const entry = { hear }
      listeners = [...listeners, entry]
      return () => {
        listeners = listeners.filter((l) => l !== entry)
      }
    },
    // An event that a listener adds waits its turn, so that everyone hears the same order.
    deliver: (events: readonly JournalEvent[]): void => {
      waiting = [...waiting, ...events]
      if (isDelivering) return
      isDelivering = true
      while (waiting.length > 0) {
        const batch = waiting
        waiting = []
        for (const event of batch) for (const { hear } of listeners) tell(hear, event)
      }
      isDelivering = false
    },
  }
}

export const createTransactions = (db: DatabaseSync): Transactions => {
  const listeners = createListeners()
  let depth = 0
  let uncommitted: readonly JournalEvent[] = []

  const runInside = <T>(f: () => T, begin: string, commit: string, undo: string): T => {
    const before = uncommitted
    db.exec(begin)
    depth += 1
    try {
      const result = f()
      if (result instanceof Promise) throw new Error('A journal transaction must be synchronous')
      db.exec(commit)
      return result
    } catch (error) {
      uncommitted = before
      // SQLite has already undone everything after some errors, such as a full disk.
      if (db.isTransaction) db.exec(undo)
      throw error
    } finally {
      depth -= 1
    }
  }

  return {
    transaction: (f) => {
      if (depth > 0)
        return runInside(f, 'SAVEPOINT inner', 'RELEASE inner', 'ROLLBACK TO inner; RELEASE inner')
      const result = runInside(f, 'BEGIN IMMEDIATE', 'COMMIT', 'ROLLBACK')
      const committed = uncommitted
      uncommitted = []
      listeners.deliver(committed)
      return result
    },
    publish: (e) => {
      uncommitted = [...uncommitted, e]
    },
    onEvent: listeners.add,
  }
}
