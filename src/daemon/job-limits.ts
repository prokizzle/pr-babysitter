// How many jobs run, and what each may cost. A job that runs keeps what it may still cost for itself, so that two
// together cannot go over the limit of the day.
import type { DecideInput } from '../core/decision.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import { jobLimit, mayStartJob, nextLocalDay } from '../core/spending.js'
import { localDay } from '../core/summary.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'

const LONGEST_DAY_MS = 25 * 60 * 60 * 1000

interface Running {
  readonly repo: string
  readonly pr: number
  readonly limitUsd: number
}

export type Place =
  | { readonly ok: true; readonly limitUsd: number }
  | { readonly ok: false; readonly why: 'busy' | 'limit'; readonly retryAt: number | null }

export interface JobLimits {
  mayStart(repo: string, pr: number, settings: RepoSettings): DecideInput['jobs']
  // Keeps a place for the job until `free`.
  take(id: string, repo: string, pr: number, settings: RepoSettings): Place
  free(id: string): void
  isRunning(id: string): boolean
}

const dollars = (usd: number): string => `$${usd.toFixed(2)}`

export const createJobLimits = (d: { readonly journal: Journal; readonly clock: Clock; readonly zone: string; global(): GlobalSettings }): JobLimits => {
  let running: ReadonlyMap<string, Running> = new Map()

  const tellOnce = (repo: string, pr: number, spent: number, limit: number): void => {
    const now = d.clock.now()
    const day = localDay(now, d.zone)
    if (d.journal.since(now - LONGEST_DAY_MS, ['limit.reached']).some((e) => e.repo === repo && localDay(e.at, d.zone) === day)) return
    d.journal.append({ at: now, repo, pr, type: 'limit.reached', actionId: null, reason: `${dollars(spent)} of ${dollars(limit)} are spent`, data: { day } })
  }

  const look = (repo: string, pr: number, settings: RepoSettings): Place => {
    const now = d.clock.now()
    const ofRepo = [...running.values()].filter((r) => r.repo === repo)
    const spentToday = d.journal.spend(repo, localDay(now, d.zone)).usd
    const may = mayStartJob({
      runningTotal: running.size, runningInRepo: ofRepo.length, global: d.global(), spentToday, limits: settings,
      prBusy: ofRepo.some((r) => r.pr === pr) || d.journal.history(repo, pr).runningJob !== null,
    })
    if (!may.ok && may.why === 'limit') {
      tellOnce(repo, pr, spentToday, settings.dailyLimitUsd)
      return { ok: false, why: 'limit', retryAt: nextLocalDay(now, d.zone) }
    }
    const limitUsd = jobLimit(settings, spentToday + ofRepo.reduce((sum, r) => sum + r.limitUsd, 0))
    // The running jobs may leave something of it.
    return may.ok && limitUsd > 0 ? { ok: true, limitUsd } : { ok: false, why: 'busy', retryAt: null }
  }

  return {
    mayStart: (repo, pr, settings) => {
      const place = look(repo, pr, settings)
      return place.ok ? { allowed: true } : { allowed: false, retryAt: place.retryAt }
    },
    take: (id, repo, pr, settings) => {
      const place = look(repo, pr, settings)
      if (place.ok) running = new Map([...running, [id, { repo, pr, limitUsd: place.limitUsd }]])
      return place
    },
    free: (id) => { running = new Map([...running].filter(([other]) => other !== id)) },
    isRunning: (id) => running.has(id),
  }
}
