// Checks of one repo that failed one after the other: when to tell the owner, and when to try again.
import { nextCheck } from '../core/schedule.js'
import type { RepoProblem } from '../core/status.js'
import type { Clock } from './clock.js'
import type { ForgeTrouble } from './forge-trouble.js'
import { PluginError } from './plugin-calls.js'
import type { Problems } from './problems.js'

const MINUTE = 60_000
// A Mac that wakes up without a network is no problem to tell of. So many failures in a row are, if it was awake so long.
const FAILURES_TO_REPORT = 5
const AWAKE_TO_REPORT = 15 * MINUTE

export interface Failures {
  // Gives the milliseconds until the next check.
  add(problem: RepoProblem): Promise<number>
  // A check went well.
  areOver(): Promise<void>
}

interface FailuresDeps {
  readonly clock: Clock
  readonly awakeSince: () => number
  readonly problems: Problems
  readonly trouble: ForgeTrouble
}

export const createFailures = ({ clock, awakeSince, problems, trouble }: FailuresDeps): Failures => {
  let count = 0
  let firstAt = 0
  return {
    add: async ({ what }) => {
      const now = clock.now()
      if (count === 0) firstAt = now
      count += 1
      const isLong = now - Math.max(firstAt, awakeSince()) >= AWAKE_TO_REPORT
      if (count >= FAILURES_TO_REPORT && isLong && !(await trouble.explains())) problems.report('forge', null, what)
      // Growing gaps, as for a quiet repo.
      const rate = { remaining: 1, limit: 1, resetsAt: 0 }
      return nextCheck({ moving: false, quietChecks: count - 1, rate, now: clock.now() })
    },
    areOver: async () => {
      count = 0
      problems.isOver('forge')
      await trouble.mayBeOver()
    },
  }
}

/** When the forge can be asked again, if a limit is used up. That is no failure of it. null: it is another error. */
export const resetIn = ({ cause }: Error): number | null => (cause instanceof PluginError ? cause.resetsAt : null)

/** The milliseconds until then, but never none. */
export const untilReset = (resetsAt: number, now: number): number => Math.max(MINUTE, resetsAt - now)
