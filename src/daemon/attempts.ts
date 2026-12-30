// Starts and ends an action in the journal, and says how long a failed one has to wait.
import { z } from 'zod'
import type { PrHistory } from '../core/history.js'
import { retryDelay } from '../core/schedule.js'
import { failureLine, nameOf } from '../core/status.js'
import type { Ended, RepoContext } from './context.js'
import type { Look } from './look.js'

const MINUTE = 60_000
// The forge says that the merge is done, so only a person or time can change something.
const AFTER_MERGE = 15 * MINUTE
// Longer than the forge needs to show a merge.
const SHOWS_WITHIN = 30 * MINUTE
const NOT_MERGED = `blocked: the merge was handed to the forge, but the PR is still open. The forge probably took it out of \
its merge queue. Look there for the reason, then queue it yourself or push a new commit`

export type Next = 'again' | Ended

export const blocked = (line: string, retryAt: number | null): Ended =>
  ({ outcome: 'blocked', retryAt, line, needsOwner: false, stuck: null })
// An action that failed. It is tried again, but nobody knows whether that helps.
export const afterFailure = (line: string, retryAt: number): Ended => ({ ...blocked(line, retryAt), stuck: 'blocked' })

const failureData = z.object({ headSha: z.string(), delays: z.boolean() })

interface Failures {
  readonly count: number
  readonly detail: string
  // When it may be tried again.
  readonly retryAt: number
}

// From the journal, so that neither a restart nor a wake makes the program try too early. A `disarm` gives the next
// merge a new ID, so the failures of a merge count for its head.
export const failuresOf = ({ journal, clone }: RepoContext, { decision, facts, id }: Look): Failures | null => {
  const name = nameOf(decision.action)
  const failed = journal.timeline(clone.repo, facts.number).filter((e) => {
    const data = failureData.safeParse(e.data)
    // The review of a change is a job with the ID of its step.
    const isOurs = e.type === `${name}.failed` || e.type === 'job.failed'
    if (!isOurs || !data.success || !data.data.delays) return false
    return name === 'merge' ? data.data.headSha === facts.headSha : e.actionId === id
  })
  const last = failed.at(-1)
  if (last === undefined) return null
  return { count: failed.length, detail: last.reason, retryAt: last.at + retryDelay(failed.length) }
}

// What a done action has to wait for. An action that is done never runs again. The forge can take a PR out of its merge
// queue, or a person can, and only a person knows which of the two it was.
const afterwards = ({ journal, clock, clone: { repo } }: RepoContext, pr: number, id: string, name: string): Ended => {
  const now = clock.now()
  const waiting = `waits for the forge to show what ${name.replaceAll('_', ' ')} did`
  if (name !== 'merge') return blocked(waiting, now + MINUTE)
  const done = journal.timeline(repo, pr).findLast((e) => e.type === 'merge.done' && e.actionId === id)
  if (done === undefined || now - done.at < SHOWS_WITHIN) return blocked(waiting, now + AFTER_MERGE)
  return { ...afterFailure(NOT_MERGED, now + AFTER_MERGE), needsOwner: true }
}

export interface Attempt {
  // Journals the start. Something else than null means that the action must not start.
  begin(data: object, patch?: Partial<PrHistory>, result?: Partial<PrHistory>): Ended | null
  done(detail: string, patch: Partial<PrHistory>): void
  // Without a delay it can run again at once, if the core decides so.
  failed(detail: string, patch?: Partial<PrHistory>, delays?: boolean): Ended
}

export const attempt = (ctx: RepoContext, look: Look, failures: Failures | null): Attempt => {
  const { journal, clock, clone: { repo } } = ctx
  const { facts: { number: pr, headSha }, decision: { action, reason }, id } = look
  const name = nameOf(action)
  return {
    begin: (data, patch = {}, result = {}) => {
      const state = journal.transaction(() => {
        const intent = journal.intend({ id, repo, pr, type: name, reason, data: { headSha, ...data } })
        if (intent === 'done') return intent
        // If the journal cannot take the result, it says so now and not after the action.
        const before = journal.history(repo, pr)
        journal.update(repo, pr, result)
        journal.update(repo, pr, { ...before, ...patch })
        return intent
      })
      return state === 'done' ? afterwards(ctx, pr, id, name) : null
    },
    done: (detail, patch) =>
      journal.transaction(() => {
        journal.complete(id, { ok: true, detail, data: { headSha } })
        journal.update(repo, pr, patch)
      }),
    failed: (detail, patch = {}, delays = true) => {
      journal.transaction(() => {
        journal.complete(id, { ok: false, detail, data: { headSha, delays } })
        journal.update(repo, pr, patch)
      })
      const retryAt = clock.now() + retryDelay((failures?.count ?? 0) + 1)
      return afterFailure(failureLine(name, detail), retryAt)
    },
  }
}
