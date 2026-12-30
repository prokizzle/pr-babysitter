// Tells of a problem once, until it is over.
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

export interface Problems {
  // `key` says which problem it is, also if its words change.
  report(key: string, pr: number | null, reason: string): void
  isOver(key: string): void
}

export const createProblems = (repo: string, journal: Journal, clock: Clock, log: Log): Problems => {
  let told: ReadonlySet<string> = new Set()
  return {
    report: (key, pr, reason) => {
      if (told.has(key)) return
      const say = (text: string) => log(logSafe(`${repo}${pr === null ? '' : `#${pr}`}: ${text}`))
      say(reason)
      try {
        journal.append({ at: clock.now(), repo, pr, type: 'repo.problem', actionId: null, reason, data: null })
        told = new Set([...told, key])
      } catch (error) {
        // The journal itself can be the problem. The next check tries again.
        say(`this could not be journaled: ${reasonOf(error)}`)
      }
    },
    isOver: (key) => {
      told = new Set([...told].filter((k) => k !== key))
    },
  }
}
