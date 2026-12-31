// The program's memory. After a crash it says what was done, so that nothing is done twice.
import type { DatabaseSync } from 'node:sqlite'
import { z } from 'zod'
import { emptyHistory, type JournalEvent, type PrHistory } from '../core/history.js'
import { redact } from '../shared/redact.js'
import { isDamage, openFile } from './schema.js'
import { decodeEvent, decodeHistory, encodeEventData, encodeHistory, refuseSecret } from './stored.js'
import { createTransactions, type Transactions } from './transactions.js'

export type Intent = Omit<JournalEvent, 'id' | 'at' | 'actionId'> & { readonly id: string }

export interface ActionResult {
  readonly ok: boolean
  readonly detail: string
  readonly data?: unknown
}

export interface Journal {
  // Secrets are taken out of the type, reason and data. A repo or action ID that holds one is refused.
  append(e: Omit<JournalEvent, 'id'>): JournalEvent
  // new: go ahead. unfinished: it was started before, and may have happened. done: do not do it again.
  intend(a: Intent): 'new' | 'unfinished' | 'done'
  // Adds the event `<type>.done` or `<type>.failed`. A failed action can be intended again.
  complete(id: string, result: ActionResult): void
  // The latest intent of each action that has no result.
  unfinished(): readonly JournalEvent[]
  // Throws if what is stored is damaged.
  history(repo: string, pr: number): PrHistory
  // Synchronous. A throw undoes everything. Listeners hear of the events after the commit.
  transaction<T>(f: () => T): T
  // Secrets are taken out of free text and job data. An ID, SHA, version or key that holds one is refused.
  update(repo: string, pr: number, patch: Partial<PrHistory>): void
  timeline(repo: string, pr: number): readonly JournalEvent[]
  // The PRs that were open when last seen, or that still have a worktree or work.
  unsettledPrs(repo: string): readonly number[]
  // The time itself is included.
  since(at: number, types?: readonly string[]): readonly JournalEvent[]
  // A repo that holds a secret is refused.
  addSpend(repo: string, day: string, usd: number, estimated: boolean): void
  spend(repo: string, day: string): { readonly usd: number; readonly estimated: boolean }
  onEvent(f: (e: JournalEvent) => void): () => void
  close(): void
}

const EVENT = 'e.id, e.at, e.repo, e.pr, e.type, e.action_id AS "actionId", e.reason, e.data'
const actionState = z.enum(['unfinished', 'done', 'failed'])

const eventLog = (db: DatabaseSync, { transaction, publish }: Transactions) => {
  const insert = db.prepare(
    'INSERT INTO events (at, repo, pr, type, action_id, reason, data) VALUES (?, ?, ?, ?, ?, ?, ?)',
  )
  const byId = db.prepare(`SELECT ${EVENT} FROM events e WHERE id = ?`)
  const ofPr = db.prepare(`SELECT ${EVENT} FROM events e WHERE repo = ? AND pr = ? ORDER BY id`)
  const after = db.prepare(`SELECT ${EVENT} FROM events e WHERE at >= ? ORDER BY id`)
  const afterOfType = db.prepare(
    `SELECT ${EVENT} FROM events e
     WHERE at >= ? AND type IN (SELECT value FROM json_each(?)) ORDER BY id`,
  )
  // An event `pr.seen` opens a PR, and `pr.merged` or `pr.closed` ends it. A damaged history says nothing here.
  const unsettled = db.prepare(
    `SELECT pr FROM (
       SELECT pr, type, max(id) FROM events
       WHERE repo = ?1 AND pr IS NOT NULL AND type IN ('pr.seen', 'pr.merged', 'pr.closed') GROUP BY pr
     ) WHERE type = 'pr.seen'
     UNION
     SELECT pr FROM pr_history
     WHERE repo = ?1 AND CASE WHEN json_valid(history)
       THEN coalesce(history ->> '$.workspace', history ->> '$.work') IS NOT NULL ELSE 0 END
     ORDER BY pr`,
  )
  return {
    unsettledPrs: (repo: string) => unsettled.all(repo).map((row) => Number(row['pr'])),
    append: (e: Omit<JournalEvent, 'id'>): JournalEvent =>
      transaction(() => {
        refuseSecret('repo', e.repo)
        refuseSecret('action ID', e.actionId)
        const texts = [redact(e.type), e.actionId, redact(e.reason), encodeEventData(e.data)]
        const { lastInsertRowid } = insert.run(e.at, e.repo, e.pr, ...texts)
        // Read back, so that an event that cannot be read is never stored.
        const stored = decodeEvent(byId.get(lastInsertRowid) ?? {})
        publish(stored)
        return stored
      }),
    timeline: (repo: string, pr: number) => ofPr.all(repo, pr).map(decodeEvent),
    since: (at: number, types?: readonly string[]) =>
      (types === undefined ? after.all(at) : afterOfType.all(at, JSON.stringify(types))).map(decodeEvent),
  }
}

type Append = Journal['append']

const actionLog = (db: DatabaseSync, { transaction }: Transactions, append: Append, now: () => number) => {
  const stateOf = db.prepare('SELECT state FROM actions WHERE id = ?')
  const start = db.prepare(
    `INSERT INTO actions (id, state, event_id) VALUES (?, 'unfinished', ?)
     ON CONFLICT (id) DO UPDATE SET state = excluded.state, event_id = excluded.event_id`,
  )
  const finish = db.prepare('UPDATE actions SET state = ? WHERE id = ?')
  const open = `SELECT ${EVENT} FROM actions a JOIN events e ON e.id = a.event_id WHERE a.state = 'unfinished'`
  const openOne = db.prepare(`${open} AND a.id = ?`)
  const openAll = db.prepare(`${open} ORDER BY e.id`)
  return {
    intend: ({ id, repo, pr, type, reason, data }: Intent) =>
      transaction(() => {
        const row = stateOf.get(id)
        const state = row === undefined ? 'failed' : actionState.parse(row['state'])
        if (state !== 'failed') return state
        const event = append({ at: now(), repo, pr, type, actionId: id, reason, data })
        start.run(id, event.id)
        return 'new'
      }),
    complete: (id: string, { ok, detail, data }: ActionResult) =>
      transaction(() => {
        const row = openOne.get(id)
        if (row === undefined) throw new Error(`The action ${id} was not started, or has already ended`)
        const { repo, pr, type } = decodeEvent(row)
        const state = ok ? 'done' : 'failed'
        finish.run(state, id)
        append({ at: now(), repo, pr, type: `${type}.${state}`, actionId: id, reason: detail, data })
      }),
    unfinished: () => openAll.all().map(decodeEvent),
  }
}

const historyStore = (db: DatabaseSync, { transaction }: Transactions) => {
  const read = db.prepare('SELECT history FROM pr_history WHERE repo = ? AND pr = ?')
  const write = db.prepare(
    `INSERT INTO pr_history (repo, pr, history) VALUES (?, ?, ?)
     ON CONFLICT (repo, pr) DO UPDATE SET history = excluded.history`,
  )
  const history = (repo: string, pr: number): PrHistory => {
    const row = read.get(repo, pr)
    if (row === undefined) return emptyHistory()
    return decodeHistory(String(row['history']), `The stored history of ${repo}#${pr} is damaged`)
  }
  return {
    history,
    update: (repo: string, pr: number, patch: Partial<PrHistory>) =>
      transaction(() => {
        refuseSecret('repo', repo)
        const problem = `The new history of ${repo}#${pr} cannot be stored`
        write.run(repo, pr, encodeHistory({ ...history(repo, pr), ...patch }, problem))
      }),
  }
}

const spendingLog = (db: DatabaseSync) => {
  const add = db.prepare(
    `INSERT INTO spending (repo, day, usd, estimated) VALUES (?, ?, ?, ?)
     ON CONFLICT (repo, day) DO UPDATE
     SET usd = usd + excluded.usd, estimated = max(estimated, excluded.estimated)`,
  )
  const read = db.prepare('SELECT usd, estimated FROM spending WHERE repo = ? AND day = ?')
  return {
    addSpend: (repo: string, day: string, usd: number, estimated: boolean): void => {
      if (!Number.isFinite(usd) || usd < 0) throw new Error(`${usd} is not an amount of money`)
      refuseSecret('repo', repo)
      add.run(repo, day, usd, estimated ? 1 : 0)
    },
    spend: (repo: string, day: string) => {
      const row = read.get(repo, day)
      return { usd: Number(row?.['usd'] ?? 0), estimated: row?.['estimated'] === 1 }
    },
  }
}

type OnDamage = (error: Error) => void

// Tells of a damaged file, whichever method finds it. The caller gets the error all the same.
const watched = (journal: Journal, onDamage: OnDamage): Journal => {
  const watch = <A extends unknown[], R>(f: (...args: A) => R) => (...args: A): R => {
    try {
      return f(...args)
    } catch (error) {
      if (isDamage(error)) onDamage(error)
      throw error
    }
  }
  return {
    append: watch(journal.append),
    intend: watch(journal.intend),
    complete: watch(journal.complete),
    unfinished: watch(journal.unfinished),
    history: watch(journal.history),
    transaction: <T>(f: () => T): T => watch(() => journal.transaction(f))(),
    update: watch(journal.update),
    timeline: watch(journal.timeline),
    unsettledPrs: watch(journal.unsettledPrs),
    since: watch(journal.since),
    addSpend: watch(journal.addSpend),
    spend: watch(journal.spend),
    onEvent: journal.onEvent,
    close: journal.close,
  }
}

// `now` is for tests and for an engine with its own clock. `onDamage` can be called more than once.
export const openJournal = (path: string, now: () => number = Date.now, onDamage: OnDamage = () => {}): Journal => {
  const { db, damaged } = openFile(path, now())
  const transactions = createTransactions(db)
  const events = eventLog(db, transactions)
  if (damaged !== null)
    events.append({
      at: now(),
      repo: '',
      pr: null,
      type: 'program.problem',
      actionId: null,
      reason: `The journal was damaged. It is now ${damaged.movedTo}, and a new one was started.`,
      data: damaged,
    })
  const journal: Journal = {
    ...events,
    ...actionLog(db, transactions, events.append, now),
    ...historyStore(db, transactions),
    ...spendingLog(db),
    transaction: transactions.transaction,
    onEvent: transactions.onEvent,
    close: () => {
      if (db.isOpen) db.close()
    },
  }
  return watched(journal, onDamage)
}
