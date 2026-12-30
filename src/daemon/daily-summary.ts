// Sends the daily summary at its time, or as soon as the Mac is awake after it. The journal says for which day the last
// one was, so a restart sends no second one.
import { z } from 'zod'
import type { JournalEvent } from '../core/history.js'
import { localDay, summarize, summaryDue } from '../core/summary.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'
import type { ConfigStore } from './config-store.js'
import { reasonOf } from './context.js'
import type { Engine } from './engine.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

const LOOK_EVERY_MS = 60_000
const DAY = 24 * 60 * 60_000
// The second one is of a day with nothing to report. Without it, the first merge of that day would send a summary.
const SUMMARIES = ['summary.ready', 'summary.empty']
const HEALTH = ['default_branch.red', 'default_branch.green']
const stored = z.object({ day: z.iso.date() })

export interface SummaryDeps {
  readonly journal: Journal
  readonly config: Pick<ConfigStore, 'current'>
  readonly engine: Pick<Engine, 'status' | 'checkNow'>
  readonly clock: Clock
  readonly log: Log
  readonly zone: string
}

export interface Summaries {
  // Stop the engine right after this call: a summary that is due waits for its checks.
  stop(): Promise<void>
}

const lastOf = (journal: Journal): JournalEvent | undefined => journal.since(0, SUMMARIES).at(-1)
const dayOf = (e: JournalEvent | undefined): string | null => stored.safeParse(e?.data).data?.day ?? null

const dayBefore = (day: string): string => new Date(Date.parse(day) - DAY).toISOString().slice(0, 10)

// The whole days since the last summary. Today is not over, so the next summary has it.
const daysToReport = (last: string | null, today: string): readonly string[] => {
  const yesterday = dayBefore(today)
  const first = last ?? yesterday
  let days: readonly string[] = []
  for (let day = yesterday; day >= first; day = dayBefore(day)) days = [...days, day]
  return days
}

const spentOn = ({ journal, config }: SummaryDeps, days: readonly string[]) => {
  const spent = config.current().repos.flatMap(({ repo }) => days.map((day) => journal.spend(repo, day)))
  return { usd: spent.reduce((sum, { usd }) => sum + usd, 0), estimated: spent.some((s) => s.estimated) }
}

const eventsSince = ({ journal, config, clock }: SummaryDeps, last: JournalEvent | undefined): readonly JournalEvent[] => {
  const recent = journal.since(last?.at ?? clock.now() - DAY).filter((e) => e.id > (last?.id ?? 0) && !HEALTH.includes(e.type))
  const watched = config.current().repos.map((r) => r.repo)
  // Of any age: a branch that broke last week can still be broken.
  return [...recent, ...journal.since(0, HEALTH).filter((e) => watched.includes(e.repo))]
}

const send = (deps: SummaryDeps, day: string): void => {
  const { journal, engine, clock } = deps
  const last = lastOf(journal)
  const status = engine.status()
  const today = { ...status.today, ...spentOn(deps, daysToReport(dayOf(last), day)) }
  const summary = summarize(eventsSince(deps, last), { ...status, today })
  const place = { at: clock.now(), repo: '', pr: null, actionId: null }
  if (summary === null) journal.append({ ...place, type: 'summary.empty', reason: 'there is nothing to report', data: { day } })
  else journal.append({ ...place, type: 'summary.ready', reason: summary.title, data: { ...summary, day } })
}

const sendIfDue = async (deps: SummaryDeps, signal: AbortSignal): Promise<void> => {
  const { journal, config, engine, clock, zone } = deps
  const now = clock.now()
  if (!summaryDue(now, config.current().owner.global.summaryAt, dayOf(lastOf(journal)), zone)) return
  // After a start or a sleep, nobody knows yet how the PRs are.
  await engine.checkNow()
  if (!signal.aborted) send(deps, localDay(now, zone))
}

export const startSummaries = (deps: SummaryDeps): Summaries => {
  const { clock, log } = deps
  const stopping = new AbortController()
  const { signal } = stopping
  const run = async (): Promise<void> => {
    while (!signal.aborted) {
      try {
        await sendIfDue(deps, signal)
      } catch (error) {
        if (!signal.aborted) log(logSafe(`The daily summary failed, and is tried again: ${reasonOf(error)}`))
      }
      await clock.sleep(LOOK_EVERY_MS, signal).catch(() => {})
    }
  }
  const running = run()
  return {
    stop: () => {
      stopping.abort()
      return running
    },
  }
}
