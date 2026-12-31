// The two rate limits of GitHub that the program needs. All programs with the same login share them.
import { z } from 'zod'
import type { Overview } from '../../protocol/forge.js'
import type { Gh } from './gh.js'

type Rate = Overview['rate']

/** Sent with the code and the time, so that the program waits and does not take it for a failure. */
export class RateLimited extends Error {
  readonly code = 'rate_limit'
  readonly resetsAt: number
  constructor(resetsAt: number) {
    super('the rate limit of GitHub is used up')
    this.resetsAt = resetsAt
  }
}

const limit = z.object({ limit: z.int(), remaining: z.int(), reset: z.int() })
const shape = z.object({ resources: z.object({ core: limit, graphql: limit }) })

/** The one that is used up, and is reset last. null: none is, or GitHub does not say. Asking for it costs nothing. */
export const usedUpLimit = async (gh: Gh): Promise<Rate | null> => {
  try {
    const { core, graphql } = (await gh.get('rate_limit', shape)).value.resources
    const [last] = [core, graphql].filter((l) => l.remaining === 0).toSorted((a, b) => b.reset - a.reset)
    return last === undefined ? null : { limit: last.limit, remaining: 0, resetsAt: last.reset * 1000 }
  } catch {
    // The failure that led here says more.
    return null
  }
}
