// Which events are notices, for whom, and which of them only repeat an earlier one.
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import { localDay } from '../core/summary.js'
import type { Journal } from '../journal/journal.js'
import { keyOf, openProblems, PROBLEMS } from './problems.js'

const LONGEST_DAY = 26 * 60 * 60_000
// The type of the action that sends one.
export const NOTICE = 'notice'
const OWN: readonly string[] = [NOTICE, `${NOTICE}.done`, `${NOTICE}.failed`]
const BY_DEFAULT: readonly string[] = ['question.asked', 'limit.reached', 'program.problem', 'summary.ready']

const isProblem = (type: string): boolean => PROBLEMS.some((p) => p === type)

// The name under which a notifier with these events gets an event of this type. null: it does not get it.
export const nameFor = (type: string, events: readonly string[] | null): string | null => {
  const wanted = events ?? BY_DEFAULT
  if (OWN.includes(type)) return null
  if (wanted.includes(type)) return type
  return isProblem(type) && wanted.includes('program.problem') ? 'program.problem' : null
}

const decided = z.object({ action: z.string() })
// A refresh that keeps stopping goes round between these two.
const STILL_BLOCKED = ['refresh', 'block']
const ENDS = ['pr.merged', 'pr.closed']

const isStillBlocked = ({ id, repo, pr }: JournalEvent, journal: Journal): boolean => {
  if (pr === null) return false
  const earlier = journal.timeline(repo, pr).filter((e) => e.id < id)
  const last = earlier.findLastIndex((e) => e.type === 'pr.blocked')
  return last !== -1 && !earlier.slice(last).some((e) => {
    const { success, data } = decided.safeParse(e.data)
    return ENDS.includes(e.type) || (e.type === 'pr.decided' && success && !STILL_BLOCKED.includes(data.action))
  })
}

// From the journal, so that a restart does not repeat a notice.
export const isRepeat = (e: JournalEvent, journal: Journal, zone: string): boolean => {
  if (e.type === 'pr.blocked') return isStillBlocked(e, journal)
  if (e.type === 'limit.reached')
    return journal
      .since(e.at - LONGEST_DAY, [e.type])
      .some((o) => o.id < e.id && o.repo === e.repo && localDay(o.at, zone) === localDay(e.at, zone))
  const key = isProblem(e.type) ? keyOf(e) : null
  return key !== null && openProblems(journal, e.repo, e.id).has(key)
}
