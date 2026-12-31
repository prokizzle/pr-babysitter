// Runs one agent job from start to end: whether it may start, its agent, its place, its answer, its cost, and the end
// of all that it started. What a result leads to is decided elsewhere.
import type { AgentsNow } from '../core/agent-order.js'
import type { DecideInput } from '../core/decision.js'
import type { RepoSettings } from '../core/settings-schema.js'
import { createAgentChoice, type AgentChoice } from './agent-choice.js'
import { startAgent, type AgentTarget } from './agents.js'
import { reasonOf } from './context.js'
import { attemptJob, type AttemptDeps } from './job-attempt.js'
import { emptyPlaceIn, makeJobFolder, removeJobFolder } from './job-folder.js'
import { createJobLimits } from './job-limits.js'
import { createJobProblems } from './job-problems.js'
import { unfinishedJobs } from './job-record.js'
import { recoverJobs, type LostJob } from './job-recovery.js'
import { discardWorktree, prepare, worktreeFor } from './job-start.js'
import { waits, type JobDeps, type JobOutcome, type JobToRun } from './job-types.js'
import { logSafe } from './plugin-calls.js'
import { createProblems } from './problems.js'

export type { EndedJob, JobDeps, JobOutcome, JobToRun } from './job-types.js'

export interface Jobs {
  // For the decision about a PR. Tells the owner once a day if the limit is reached.
  mayStart(repo: string, pr: number, settings: RepoSettings): DecideInput['jobs']
  run(job: JobToRun): Promise<JobOutcome>
  // Has each agent with a problem, and each automatic one that nobody asked yet, say again whether it can be used, which costs nothing.
  checkAgents(): Promise<void>
  // Which agent does the work now, which one gives the second opinions, and why.
  agents(): AgentsNow
  // Ends what is left of jobs without a result. Call it before anything else after a start, and again from time to time.
  // `store` is called in the transaction that ends the job.
  recover(store: (lost: LostJob) => void): Promise<void>
}

const runIn = async (d: AttemptDeps, job: JobToRun, limitUsd: number, folder: string): Promise<JobOutcome> => {
  const worktree = worktreeFor(job)
  const { repo } = job.clone
  const candidates = d.choice.candidates(repo, job.facts.number, job.request)
  if (candidates.length === 0) return waits('agents', 'no agent may do this', d.choice.noneFound(repo, job.facts.number))
  const refused = await prepare(d.deps, job, folder, worktree)
  if (refused !== null) return refused
  return attemptJob(d, job, { cwd: worktree?.path ?? (await emptyPlaceIn(folder)), candidates, limitUsd, folder, worktree })
}

// An error here must not hold back the others, or the summary that waits for this.
const checkAgain = async ({ start = startAgent, log }: JobDeps, choice: AgentChoice, target: AgentTarget): Promise<void> => {
  try {
    const handle = start(target, log)
    try {
      await choice.checkAgain(target, handle)
    } finally {
      await handle.stop()
    }
  } catch (error) {
    log(logSafe(`The agent ${target.name} could not be checked: ${reasonOf(error)}`))
  }
}

export const createJobs = (deps: JobDeps): Jobs => {
  const { journal, clock, log } = deps
  const problems = createProblems('', journal, clock, log, 'program.problem')
  const problemsOf = createJobProblems(journal, clock, log, problems)
  const choice = createAgentChoice({ journal, problems, clock, global: deps.global })
  const limits = createJobLimits(deps)
  return {
    mayStart: (repo, pr, settings) => {
      const may = limits.mayStart(repo, pr, settings)
      const retryAt = choice.retryAt()
      return may.allowed && retryAt > clock.now() ? { allowed: false, retryAt } : may
    },
    run: async (job) => {
      if (job.signal.aborted) return { is: 'cancelled', isWorktreeGone: false }
      const place = limits.take(job.id, job.clone.repo, job.facts.number, job.settings)
      if (!place.ok) return waits(place.why, place.why === 'limit' ? 'the limit of today is reached' : 'other jobs run', place.retryAt)
      const folder = makeJobFolder()
      try {
        return await runIn({ deps, problemsOf, choice }, job, place.limitUsd, folder)
      } finally {
        limits.free(job.id)
        // Without a result, something of it may still run, and `recover` needs its mark.
        if (!unfinishedJobs(journal).some((u) => u.id === job.id)) await removeJobFolder(folder)
      }
    },
    checkAgents: async () => {
      for (const target of choice.toCheck()) await checkAgain(deps, choice, target)
    },
    agents: choice.now,
    recover: (store) =>
      recoverJobs({ journal, problemsOf, log, isRunning: limits.isRunning, discard: (path) => discardWorktree(path, log) }, store),
  }
}
