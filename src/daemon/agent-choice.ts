// Which agents may do a job, in the order in which they are tried, and what the owner hears if one cannot be used.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import { mayUse } from '../core/agent-use.js'
import type { JobKind } from '../core/history.js'
import type { AgentResult } from '../core/ports.js'
import { retryDelay } from '../core/schedule.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import { canCheckSee, keyOfAgent, keyOfLogin, keyOfService, LAST_FOR_MS, noteCheck, noteRefusal } from './agent-problems.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { agentClient } from './plugin-clients.js'
import type { PluginHandle } from './plugin-host.js'
import { keyOf, openEvents, type Problems } from './problems.js'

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

export interface AgentChoice {
  // Only those that the owner lets do this. Empty: there is none, and the owner was told.
  candidates(repo: string, pr: number, request: JobRequest): readonly AgentTarget[]
  // Whether it is up and logged in. The owner is told once if not, and once when it is again.
  isReady(target: AgentTarget, handle: PluginHandle): Promise<boolean>
  // Those in use with a problem that their free check can end.
  toCheck(): readonly AgentTarget[]
  // The same check, but not before a run: it also ends the problem of a login if the check had seen that too.
  checkAgain(target: AgentTarget, handle: PluginHandle): Promise<void>
  // A run said so, although the check before it passed. The owner is told once, until `hasWorked` or `checkAgain`.
  refused(target: AgentTarget, why: Refusal, detail: string): void
  // Whether a run said so not long ago.
  hasRefused(target: AgentTarget): boolean
  // A run gave an answer.
  hasWorked(target: AgentTarget): void
  // No agent could be used for a job of this PR. An agent serves all PRs, so all of them wait, each time longer.
  // Gives until when.
  noneFound(repo: string, pr: number): number
  // The end of that wait. In the past: agents can be tried now.
  retryAt(): number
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

const cannotBeUsed = ({ name }: AgentTarget, why: string): string => `the agent ${name} cannot be used: ${why}`

// The free check of an agent, and which problems it begins and ends.
const createChecks = ({ journal, problems, clock }: Omit<ChoiceDeps, 'global'>): Pick<AgentChoice, 'isReady' | 'checkAgain'> => {
  // The owner knows already if a run said it before the check did.
  const unusable = (target: AgentTarget, why: string) => {
    if (!problems.isOpen(keyOfLogin(target.name))) problems.report(keyOfAgent(target.name), null, cannotBeUsed(target, why))
  }
  const openLogin = (name: string) => openEvents(journal, (repo) => repo === '').find((e) => keyOf(e) === keyOfLogin(name))
  const seen = ({ name }: AgentTarget, ok: boolean) => {
    const problem = problems.isOpen(keyOfLogin(name)) ? openLogin(name) : undefined
    if (problem !== undefined) noteCheck(journal, clock, name, problem, ok)
  }
  const isReady = async (target: AgentTarget, handle: PluginHandle): Promise<boolean> => {
    try {
      const report = await agentClient(handle).check({})
      seen(target, report.ok)
      if (report.ok) problems.isOver(keyOfAgent(target.name))
      else unusable(target, report.problems.map(({ what, fix }) => `${what}. ${fix}`).join(' '))
      return report.ok
    } catch (error) {
      seen(target, false)
      unusable(target, reasonOf(error))
      return false
    }
  }
  return {
    isReady,
    checkAgain: async (target, handle) => {
      if (!(await isReady(target, handle))) return
      const problem = openLogin(target.name)
      if (problem !== undefined && canCheckSee(journal, target.name, problem)) problems.isOver(keyOfLogin(target.name))
    },
  }
}

export const createAgentChoice = ({ journal, problems, clock, global }: ChoiceDeps): AgentChoice => {
  // A check that passes says little about a login that ended during a run, and each such run can cost its full limit.
  // Only in memory: after a restart, trying one that still refuses costs little.
  let refusals: ReadonlyMap<string, number> = new Map()
  const refusedAt = ({ name }: AgentTarget): number => refusals.get(name) ?? 0
  const hasRefused = (a: AgentTarget) => problems.isOpen(keyOfLogin(a.name)) || clock.now() - refusedAt(a) < LAST_FOR_MS
  // Of those that refused, the one that did so longest ago is first, so that each gets its turn.
  const readyFirst = (agents: readonly AgentTarget[]) =>
    [...agents.filter((a) => !hasRefused(a)), ...agents.filter(hasRefused).toSorted((a, b) => refusedAt(a) - refusedAt(b))]
  return {
    ...createWaits(journal, clock),
    candidates: (repo, pr, request) => {
      const allowed = agentsInUse(global()).filter((a) => mayUse(a.use, request.kind))
      if (allowed.length === 0)
        problems.report(NO_AGENT, null, `no agent may do the job ${request.kind}. Set \`use = "everything"\` for one in config.toml`)
      // One that only gives second opinions does not end the problem of the other jobs.
      if (allowed.some((a) => a.use === 'everything')) problems.isOver(NO_AGENT)
      if (request.vendor === 'any') return readyFirst(allowed)
      const author = authorOf(journal, repo, pr, request)
      return readyFirst([...allowed.filter((a) => a.name !== author), ...allowed.filter((a) => a.name === author)])
    },
    ...createChecks({ journal, problems, clock }),
    toCheck: () => agentsInUse(global()).filter(({ name }) => problems.isOpen(keyOfAgent(name)) || problems.isOpen(keyOfLogin(name))),
    hasRefused,
    refused: (target, why, detail) => {
      refusals = new Map([...refusals, [target.name, clock.now()]])
      noteRefusal(journal, clock, target.name, detail)
      if (why === 'login') return problems.report(keyOfLogin(target.name), null, cannotBeUsed(target, detail))
      problems.report(keyOfService(target.name), null, `the agent ${target.name} cannot be used now: ${detail.replace(/[.\s]+$/, '')}. It is tried again by itself`)
    },
    hasWorked: ({ name }) => {
      refusals = new Map([...refusals].filter(([n]) => n !== name))
      problems.isOver(keyOfLogin(name))
      problems.isOver(keyOfService(name))
    },
  }
}
