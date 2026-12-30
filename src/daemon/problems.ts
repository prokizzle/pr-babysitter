// Tells of a problem once, until it is over. The journal knows which ones are open, so a restart changes nothing.
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

// A problem has a key in its data, and is open until an event PROBLEM_OVER with the same repo and key. Without a key it
// happened once, and is never over.
export const PROBLEMS = ['repo.problem', 'program.problem', 'config.invalid'] as const
export const PROBLEM_OVER = 'problem.over'

const keyed = z.object({ key: z.string() })
export const keyOf = ({ data }: Pick<JournalEvent, 'data'>): string | null => {
  const found = keyed.safeParse(data)
  return found.success ? found.data.key : null
}

// The first event of each problem that was open before the event `before`. The program itself is the repo ''.
export const openEvents = (journal: Journal, isWanted: (repo: string) => boolean, before = Infinity): readonly JournalEvent[] =>
  journal
    .since(0, [...PROBLEMS, PROBLEM_OVER])
    .filter((e) => isWanted(e.repo) && e.id < before)
    .reduce<readonly JournalEvent[]>((open, e) => {
      const key = keyOf(e)
      const isSame = (o: JournalEvent) => o.repo === e.repo && keyOf(o) === key
      if (key === null) return open
      if (e.type === PROBLEM_OVER) return open.filter((o) => !isSame(o))
      return open.some(isSame) ? open : [...open, e]
    }, [])

// Their keys, for one repo.
export const openProblems = (journal: Journal, repo: string, before = Infinity): ReadonlySet<string> =>
  new Set(openEvents(journal, (name) => name === repo, before).flatMap((e) => keyOf(e) ?? []))

export interface Problems {
  // `key` says which problem it is, also if its words change.
  report(key: string, pr: number | null, reason: string): void
  isOpen(key: string): boolean
  isOver(key: string): void
}

export const createProblems = (
  repo: string,
  journal: Journal,
  clock: Clock,
  log: Log,
  type: 'repo.problem' | 'program.problem' = 'repo.problem',
): Problems => {
  // null: not read yet.
  let open: ReadonlySet<string> | null = null
  const known = (): ReadonlySet<string> => (open ??= openProblems(journal, repo))
  const say = (pr: number | null, text: string) =>
    log(logSafe(`${repo === '' ? 'babysit' : repo}${pr === null ? '' : `#${pr}`}: ${text}`))
  // The journal itself can be the problem. The next check tries again.
  const safely = <T>(otherwise: T, f: () => T): T => {
    try {
      return f()
    } catch (error) {
      say(null, `the journal failed: ${reasonOf(error)}`)
      return otherwise
    }
  }
  const append = (what: string, pr: number | null, reason: string, key: string) =>
    journal.append({ at: clock.now(), repo, pr, type: what, actionId: null, reason, data: { key } })
  return {
    isOpen: (key) => safely(false, () => known().has(key)),
    report: (key, pr, reason) => {
      if (safely(false, () => known().has(key))) return
      say(pr, reason)
      safely(undefined, () => {
        append(type, pr, reason, key)
        open = new Set([...known(), key])
      })
    },
    isOver: (key) =>
      safely(undefined, () => {
        if (!known().has(key)) return
        append(PROBLEM_OVER, null, 'the problem is over', key)
        open = new Set([...known()].filter((k) => k !== key))
      }),
  }
}
