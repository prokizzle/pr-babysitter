// When to look at a repo again.
import type { PrSummary } from './facts.js'

export interface CheckTiming {
  readonly moving: boolean
  // Checks in a row that found nothing moving.
  readonly quietChecks: number
  readonly rate: { readonly remaining: number; readonly limit: number; readonly resetsAt: number }
  readonly now: number
}

const MINUTE = 60_000
const LONGEST_WAIT = 15 * MINUTE
const LONGEST_RETRY = 60 * MINUTE
const RECENT = 10 * MINUTE
const LOW = 0.2
const VERY_LOW = 0.05

type Rate = CheckTiming['rate']

// After a reset the full limit is there again, and the numbers are old.
export const isExhausted = (rate: Rate, now: number): boolean =>
  rate.resetsAt > now && rate.remaining < rate.limit * VERY_LOW

// How many milliseconds to wait.
export const nextCheck = ({ moving, quietChecks, rate, now }: CheckTiming): number => {
  const usual = moving ? MINUTE : Math.min(MINUTE * 2 ** quietChecks, LONGEST_WAIT)
  if (isExhausted(rate, now)) return rate.resetsAt - now
  if (rate.resetsAt <= now) return usual
  return rate.remaining < rate.limit * LOW ? usual * 2 : usual
}

export const isMoving = (
  prs: readonly PrSummary[],
  jobActive: boolean,
  lastChangeAt: number,
  now: number,
): boolean => jobActive || prs.some((p) => p.pending > 0) || now - lastChangeAt < RECENT

// How long to wait after so many failures in a row, the first one being 1.
export const retryDelay = (failures: number): number =>
  Math.min(MINUTE * 2 ** (failures - 1), LONGEST_RETRY)
