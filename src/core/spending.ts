// What agents may cost, and how many of them may run.
import type { AgentResult } from './ports.js'
import type { GlobalSettings, RepoSettings } from './settings-schema.js'
import { localDay } from './summary.js'

export interface Price {
  // US dollars for a million tokens.
  readonly in: number
  readonly out: number
}

const MILLION = 1_000_000
// Longer than any day, also one on which the clocks go back.
const LONGER_THAN_A_DAY = 26 * 60 * 60 * 1000

export const mayStartJob = (i: {
  readonly runningTotal: number
  readonly runningInRepo: number
  readonly prBusy: boolean
  readonly global: GlobalSettings
  readonly spentToday: number
  readonly limits: RepoSettings
}): { readonly ok: true } | { readonly ok: false; readonly why: 'busy' | 'limit' } => {
  // First, because it lasts until tomorrow.
  if (i.spentToday >= i.limits.dailyLimitUsd) return { ok: false, why: 'limit' }
  const isFull = i.runningTotal >= i.global.jobsTotal || i.runningInRepo >= i.global.jobsPerRepo
  return i.prBusy || isFull ? { ok: false, why: 'busy' } : { ok: true }
}

// What this job may cost at most.
export const jobLimit = ({ jobLimitUsd, dailyLimitUsd }: RepoSettings, spentToday: number): number =>
  Math.max(0, Math.min(jobLimitUsd, dailyLimitUsd - spentToday))

// What nobody knows counts as the most that it can have been, also after a login that ended: that can be in the middle of
// a run. A plugin that knows that no model was asked reports 0 dollars.
export const costOf = (r: AgentResult, price: Price | null, jobLimitUsd: number): { readonly usd: number; readonly estimated: boolean } => {
  if (r.usd !== null) return { usd: r.usd, estimated: false }
  if (r.tokens === null || price === null) return { usd: jobLimitUsd, estimated: true }
  return { usd: (r.tokens.in * price.in + r.tokens.out * price.out) / MILLION, estimated: true }
}

// When the owner's next day begins, and with it a new daily limit.
export const nextLocalDay = (now: number, zone: string): number => {
  const today = localDay(now, zone)
  let [before, after] = [now, now + LONGER_THAN_A_DAY]
  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2)
    if (localDay(middle, zone) === today) before = middle
    else after = middle
  }
  return after
}
