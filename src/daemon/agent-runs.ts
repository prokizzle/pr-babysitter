// How the runs of each agent ended. It is in the journal, so a restart changes nothing about who does the work.
import { z } from 'zod'
import { COUNTED_FOR_MS, isAgentFault, type AgentRunEnd } from '../core/agent-order.js'
import type { Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'

const RAN = 'agent.ran'
const REFUSALS: readonly (string | null)[] = ['login', 'unavailable']

export interface JobOfRun {
  readonly repo: string
  readonly pr: number
  readonly kind: string
  readonly problem: string
}

// `why`: how it failed. null: it gave an answer.
const ran = z.object({ agent: z.string(), why: z.string().nullable(), repo: z.string(), pr: z.number(), kind: z.string(), problem: z.string() })
type Ran = z.infer<typeof ran> & { readonly at: number }

export interface AgentRuns {
  note(agent: string, why: string | null, job: JobOfRun): void
  // Those that still count, the oldest first.
  recent(): readonly AgentRunEnd[]
  // The agents whose last run for this job failed through their own fault. A refusal of the login or the service is not
  // about the job, so it is not among them.
  failedAt(job: JobOfRun): readonly string[]
  // When the login of the agent ended, if its last run found that out. null: another end, or no run.
  loginEndedAt(agent: string): number | null
}

export const createAgentRuns = (journal: Journal, clock: Clock): AgentRuns => {
  const all = (): readonly Ran[] =>
    journal.since(clock.now() - COUNTED_FOR_MS, [RAN]).flatMap((e) => {
      const { data } = ran.safeParse(e.data)
      return data === undefined ? [] : [{ ...data, at: e.at }]
    })
  const isFault = ({ why }: Ran): boolean => why !== null && isAgentFault(why)
  const isAtJob = (r: Ran): boolean => isFault(r) && !REFUSALS.includes(r.why)
  return {
    note: (agent, why, { repo, pr, kind, problem }) =>
      void journal.append({
        at: clock.now(), repo: '', pr: null, type: RAN, actionId: null,
        reason: `a run of the agent ${agent} ${why === null ? 'gave an answer' : `failed: ${why}`}`, data: { agent, why, repo, pr, kind, problem },
      }),
    recent: () => all().map((r) => ({ agent: r.agent, isFault: isFault(r), at: r.at })),
    failedAt: ({ repo, pr, kind, problem }) => {
      const runs = all().filter((r) => r.repo === repo && r.pr === pr && r.kind === kind && r.problem === problem)
      return runs.filter((r, i) => isAtJob(r) && !runs.slice(i + 1).some((later) => later.agent === r.agent)).map((r) => r.agent)
    },
    loginEndedAt: (agent) => {
      const last = all().findLast((r) => r.agent === agent)
      return last?.why === 'login' ? last.at : null
    },
  }
}
