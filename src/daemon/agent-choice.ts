// Which agents may do a job, in the order in which they are tried, and what the owner hears if one cannot be used.
import { z } from 'zod'
import type { JobRequest } from '../core/actions.js'
import { mayUse } from '../core/agent-use.js'
import type { JobKind } from '../core/history.js'
import type { GlobalSettings } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import { agentsInUse, type AgentTarget } from './agents.js'
import { reasonOf } from './context.js'
import { agentClient } from './plugin-clients.js'
import type { PluginHandle } from './plugin-host.js'
import type { Problems } from './problems.js'

const NO_AGENT = 'no agent'
const keyOfAgent = (name: string): string => `agent ${name}`
// A login that ended during a run. The check may not notice it, so only a run that goes well ends this problem.
const keyOfLogin = (name: string): string => `login of agent ${name}`

// Whose work a second opinion is about.
const AUTHORS: Partial<Readonly<Record<JobKind, readonly JobKind[]>>> = { check_decision: ['decide'], review_change: ['change', 'refactor'] }

const doneBy = z.object({ agent: z.string(), kind: z.string(), problem: z.string() })

const authorOf = (journal: Journal, repo: string, pr: number, { kind, problem }: JobRequest): string | null => {
  const kinds: readonly string[] = AUTHORS[kind] ?? []
  const jobs = journal.timeline(repo, pr).filter((e) => e.type === 'job.done').flatMap((e) => doneBy.safeParse(e.data).data ?? [])
  return jobs.findLast((j) => j.problem === problem && kinds.includes(j.kind))?.agent ?? null
}

export interface AgentChoice {
  // Only those that the owner lets do this. Empty: there is none, and the owner was told.
  candidates(repo: string, pr: number, request: JobRequest): readonly AgentTarget[]
  // Whether it is up and logged in. The owner is told once if not, and once when it is again.
  isReady(target: AgentTarget, handle: PluginHandle): Promise<boolean>
  // A run said so, although the check before it passed. The owner is told once, until `hasWorked`.
  loggedOut(target: AgentTarget, detail: string): void
  // A run gave an answer.
  hasWorked(target: AgentTarget): void
}

export const createAgentChoice = (journal: Journal, problems: Problems, global: () => GlobalSettings): AgentChoice => {
  const tell = (key: string, { name }: AgentTarget, why: string) => problems.report(key, null, `the agent ${name} cannot be used: ${why}`)
  // The owner knows already if a run said it before the check did.
  const unusable = (target: AgentTarget, why: string) => {
    if (!problems.isOpen(keyOfLogin(target.name))) tell(keyOfAgent(target.name), target, why)
  }
  return {
    candidates: (repo, pr, request) => {
      const allowed = agentsInUse(global()).filter((a) => mayUse(a.use, request.kind))
      if (allowed.length === 0)
        problems.report(NO_AGENT, null, `no agent may do the job ${request.kind}. Set \`use = "everything"\` for one in config.toml`)
      // One that only gives second opinions does not end the problem of the other jobs.
      if (allowed.some((a) => a.use === 'everything')) problems.isOver(NO_AGENT)
      if (request.vendor === 'any') return allowed
      const author = authorOf(journal, repo, pr, request)
      return [...allowed.filter((a) => a.name !== author), ...allowed.filter((a) => a.name === author)]
    },
    isReady: async (target, handle) => {
      try {
        const report = await agentClient(handle).check({})
        if (report.ok) problems.isOver(keyOfAgent(target.name))
        else unusable(target, report.problems.map(({ what, fix }) => `${what}. ${fix}`).join(' '))
        return report.ok
      } catch (error) {
        unusable(target, reasonOf(error))
        return false
      }
    },
    loggedOut: (target, detail) => tell(keyOfLogin(target.name), target, detail),
    hasWorked: ({ name }) => problems.isOver(keyOfLogin(name)),
  }
}
