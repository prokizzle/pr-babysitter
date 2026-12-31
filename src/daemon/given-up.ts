// A job that only reads leaves the PR as it is when it fails, so the same job would be asked for again, and paid for
// again, without an end. Its failures are counted from the journal by the ID of its action, which stays the same until
// the PR or what the job is given changes. They count only for the settings and agents with which they happened.
import { z } from 'zod'
import { canonical, sha256 } from '../core/hash.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import { blocked } from './attempts.js'
import type { Ended, RepoContext } from './context.js'
import type { Look } from './look.js'

const MOST_FAILURES = 2
const BLOCKED = 'pr.blocked'

export const basisOf = (settings: RepoSettings, agents: GlobalSettings['agents']): string => sha256(canonical([settings, agents]))

// What the end of a job says about it. `failed`: why, if that says something about the job, and not only about the day or
// about the agents.
const ended = z.object({ kind: z.string(), usd: z.number(), basis: z.string(), failed: z.string().nullable() })
export type JobEnd = z.output<typeof ended>

const whyFor = (kind: string, failures: number, why: string, reason: string): string => {
  const detail = reason.replace(/[.\s]+$/, '')
  const job = `the job ${kind.replaceAll('_', ' ')}`
  const again = 'It runs again when the PR or your settings change'
  return why === 'budget'
    ? `${job} used up its limit: ${detail}. ${again}, such as job_limit_usd or the model of the agent`
    : `${job} failed ${failures} times, and that cost money: ${detail}. ${again}, such as the model of the agent`
}

// null: it may run. Otherwise the PR is blocked, which is noted once. A failure that cost nothing never counts: an agent that is down can come back at any time.
export const giveUp = ({ journal, clock, clone: { repo }, current }: RepoContext, { facts: { number: pr }, id }: Look): Ended | null => {
  const { settings, agents } = current()
  const basis = basisOf(settings, agents)
  const events = journal.timeline(repo, pr)
  const failures = events.flatMap((e) => {
    if (e.type !== 'job.failed' || e.actionId !== id) return []
    const { data } = ended.safeParse(e.data)
    return data === undefined || data.failed === null || data.usd === 0 || data.basis !== basis ? [] : [{ ...data, why: data.failed, detail: e.reason, event: e.id }]
  })
  const last = failures.at(-1)
  // With the same limit, the same would cost the same again.
  if (last === undefined || (last.why !== 'budget' && failures.length < MOST_FAILURES)) return null
  const why = whyFor(last.kind, failures.length, last.why, last.detail)
  if (!events.some((e) => e.type === BLOCKED && e.actionId === id && e.id > last.event))
    journal.append({ at: clock.now(), repo, pr, type: BLOCKED, actionId: id, reason: why, data: null })
  return { ...blocked(`blocked: ${why}`, null), needsOwner: true, stuck: 'blocked' }
}
