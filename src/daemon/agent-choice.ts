// Which agents may do a job, in the order in which they are tried, and what the owner hears if one cannot be used.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import { chooseAgents, inOrder, standingsOf, type AgentsNow } from '../core/agent-order.js'
import { mayUse, usesFor } from '../core/agent-use.js'
import type { JobKind } from '../core/history.js'
import type { AgentResult } from '../core/ports.js'
import { retryDelay } from '../core/schedule.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import { createAgentChecks, type AgentChecks } from './agent-checks.js'
import { keyOfLogin, keyOfService, LAST_FOR_MS, noteRefusal } from './agent-problems.js'
import { createAgentRuns, type JobOfRun } from './agent-runs.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import type { Clock } from './clock.js'
import type { Problems } from './problems.js'

const NO_AGENT = 'no agent'

// Whose work a second opinion is about.
const AUTHORS: Partial<Readonly<Record<JobKind, readonly JobKind[]>>> = { check_decision: ['decide'], review_change: ['change', 'refactor'] }

// A wait of which the next one is longer. A run that went well ends the row of them.
const WAITED = 'job.waited'
const waited = z.object({ retryAt: z.number() })
// Longer than the longest gap.
const REMEMBERED_MS = 24 * 60 * 60 * 1000

const doneBy = z.object({ agent: z.string(), kind: z.string(), problem: z.string() })

const authorOf = (journal: Journal, repo: string, pr: number, { kind, problem }: JobRequest): string | null => {
  const kinds: readonly string[] = AUTHORS[kind] ?? []
  const jobs = journal.timeline(repo, pr).filter((e) => e.type === 'job.done').flatMap((e) => doneBy.safeParse(e.data).data ?? [])
  return jobs.findLast((j) => j.problem === problem && kinds.includes(j.kind))?.agent ?? null
}

export type Refusal = Extract<AgentResult, { ok: false }>['why'] & ('login' | 'unavailable')

export interface AgentChoice extends Pick<AgentChecks, 'isReady' | 'toCheck' | 'checkAgain'> {
  // Only those that the owner lets do this. Empty: there is none, and the owner was told.
  candidates(repo: string, pr: number, request: JobRequest): readonly AgentTarget[]
  // A run said so, although the check before it passed. The next ones come before it for a while.
  refused(target: AgentTarget, why: Refusal, detail: string): void
  // Whether a run said so not long ago.
  hasRefused(target: AgentTarget): boolean
  // How any run ended. It decides who does the next jobs. `why` null: it gave an answer.
  hasRun(agent: string, why: string | null, job: JobOfRun): void
  // A run gave an answer.
  hasWorked(target: AgentTarget): void
  // No agent could be used for a job of this PR. An agent serves all PRs, so all of them wait, each time longer.
  // Gives until when.
  noneFound(repo: string, pr: number): number
  // The end of that wait. In the past: agents can be tried now.
  retryAt(): number
  // Who does the work now, and why.
  now(): AgentsNow
}

export interface ChoiceDeps {
  readonly journal: Journal
  readonly problems: Problems
  readonly clock: Clock
  global(): GlobalSettings
}

// How often in a row there was no agent, and until when that is waited for.
const createWaits = (journal: Journal, clock: Clock) => {
  const row = () => {
    const events = journal.since(clock.now() - REMEMBERED_MS, [WAITED, 'job.done'])
    return events.slice(events.findLastIndex((e) => e.type === 'job.done') + 1)
  }
  return {
    retryAt: () => waited.safeParse(row().at(-1)?.data).data?.retryAt ?? 0,
    noneFound: (repo: string, pr: number): number => {
      const retryAt = clock.now() + retryDelay(row().length + 1)
      journal.append({ at: clock.now(), repo, pr, type: WAITED, actionId: null, reason: 'no agent can be used now', data: { retryAt } })
      return retryAt
    },
  }
}

// The author of the work comes after the others. An automatic one that failed at just this job comes after each one that
// did not, also after the author: its fresh run is better than none, and after a second failure the PR is blocked. One that
// only failed at other jobs still gives the second opinion, because it can fail here once and no more.
const orderFor = (allowed: readonly AgentTarget[], failed: readonly string[], author: string | null): readonly AgentTarget[] => {
  const hasFailed = (a: AgentTarget) => a.use === 'auto' && failed.includes(a.name)
  const authorLast = [...allowed.filter((a) => a.name !== author), ...allowed.filter((a) => a.name === author)]
  return [...authorLast.filter((a) => !hasFailed(a)), ...authorLast.filter(hasFailed)]
}

// Those that refused a job not long ago.
const createRefusals = (problems: Problems, clock: Clock) => {
  // A check that passes says little about a login that ended during a run, and each such run can cost its full limit.
  // Only in memory: after a restart, trying one that still refuses costs little.
  let refusals: ReadonlyMap<string, number> = new Map()
  const refusedAt = ({ name }: AgentTarget): number => refusals.get(name) ?? 0
  const hasRefused = (a: AgentTarget) => problems.isOpen(keyOfLogin(a.name)) || clock.now() - refusedAt(a) < LAST_FOR_MS
  return {
    hasRefused,
    // Of those that refused, the one that did so longest ago is first, so that each gets its turn.
    readyFirst: (agents: readonly AgentTarget[]): readonly AgentTarget[] =>
      [...agents.filter((a) => !hasRefused(a)), ...agents.filter(hasRefused).toSorted((a, b) => refusedAt(a) - refusedAt(b))],
    note: ({ name }: AgentTarget) => { refusals = new Map([...refusals, [name, clock.now()]]) },
    forget: ({ name }: AgentTarget) => { refusals = new Map([...refusals].filter(([n]) => n !== name)) },
  }
}

export const createAgentChoice = ({ journal, problems, clock, global }: ChoiceDeps): AgentChoice => {
  const runs = createAgentRuns(journal, clock)
  const checks = createAgentChecks({ journal, problems, clock, runs, global })
  const waits = createWaits(journal, clock)
  const refusals = createRefusals(problems, clock)
  const standing = () => {
    const agents = agentsInUse(global())
    const standings = standingsOf(agents.map((a) => a.name), runs.recent(), clock.now())
    return agents.map((target, i) => ({ target, use: target.use, ...(standings[i] ?? { name: target.name, runs: 0, faults: 0, isBehind: false }) }))
  }
  return {
    retryAt: waits.retryAt,
    noneFound: (repo, pr) => {
      checks.noneFound()
      return waits.noneFound(repo, pr)
    },
    candidates: (repo, pr, request) => {
      const allowed = inOrder(standing()).map((a) => a.target).filter((a) => mayUse(a.use, request.kind))
      if (allowed.length === 0)
        problems.report(NO_AGENT, null, `no agent may do the job ${request.kind}. Set \`use = "everything"\` for one in config.toml`)
      // One that only gives second opinions does not end the problem of the other jobs.
      if (allowed.some((a) => usesFor(a.use) === 'everything')) problems.isOver(NO_AGENT)
      const author = request.vendor === 'any' ? null : authorOf(journal, repo, pr, request)
      return refusals.readyFirst(orderFor(allowed, runs.failedAt({ repo, pr, kind: request.kind, problem: request.problem }), author))
    },
    isReady: checks.isReady,
    checkAgain: checks.checkAgain,
    toCheck: checks.toCheck,
    hasRefused: refusals.hasRefused,
    refused: (target, why, detail) => {
      refusals.note(target)
      noteRefusal(journal, clock, target.name, detail)
      if (why === 'login') return checks.loggedOut(target, detail)
      problems.report(keyOfService(target.name), null, `the agent ${target.name} cannot be used now: ${detail.replace(/[.\s]+$/, '')}. It is tried again by itself`)
    },
    hasRun: runs.note,
    hasWorked: (target) => {
      refusals.forget(target)
      checks.hasWorked(target)
    },
    now: () =>
      chooseAgents(standing().map(({ target, ...a }) => {
        const found = checks.problemOf(target)
        const isRefused = found.problem === null && refusals.hasRefused(target)
        return { ...a, ...(isRefused ? { problem: `the service of ${target.name} refused its last job`, isFromRun: true } : found) }
      })),
  }
}
