// Runs one agent job from start to end: whether it may start, its agent, its place, its answer, its cost, and the end
// of all that it started. What a result leads to is decided elsewhere.
import type { JobRequest } from '../core/actions.js'
import { onlyReads } from '../core/agent-use.js'
import type { DecideInput } from '../core/decision.js'
import type { ChangedFile, PrFacts } from '../core/facts.js'
import type { Known } from '../core/people.js'
import type { Clone, Forge } from '../core/ports.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import { jobLimit, nextLocalDay } from '../core/spending.js'
import { localDay } from '../core/summary.js'
import type { Journal } from '../journal/journal.js'
import { createAgentChoice } from './agent-choice.js'
import { startAgent, type AgentTarget } from './agents.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import type { JobOutput } from './job-answers.js'
import { emptyPlaceIn, logIn, makeJobFolder, markIn, removeFolder, removeJobFolder } from './job-folder.js'
import { createJobLimits } from './job-limits.js'
import { beginJob, finishJob, unfinishedJobs, type JobId } from './job-record.js'
import { recoverJobs, notEndedKey, type LostJob } from './job-recovery.js'
import { isUnsandboxed, runJob, type FailedWhy, type Ran, type Work } from './job-run.js'
import type { OutgoingProblem } from './outgoing.js'
import type { Log, PluginHandle } from './plugin-host.js'
import { createProblems } from './problems.js'
import { diagnoseInput } from './prompts/diagnose-ci.js'
import { guardWorktree } from './worktree-guard.js'

export interface JobDeps {
  readonly forge: Pick<Forge, 'saveLog'>
  readonly journal: Journal
  readonly clock: Clock
  readonly log: Log
  readonly zone: string
  // As it is now.
  global(): GlobalSettings
  // Folders of package caches, for jobs that write.
  readonly extraWritable: readonly string[]
  readonly start?: (target: AgentTarget, log: Log) => PluginHandle
}

export interface JobToRun {
  // Of the action. Each try has its own.
  readonly id: string
  readonly clone: Clone
  readonly request: JobRequest
  readonly reason: string
  readonly facts: PrFacts
  readonly known: Known
  readonly settings: RepoSettings
  // `gitFile`: what its .git was when it was made. null: there is none, and the job does not need one.
  readonly workspace: { readonly path: string; readonly gitFile: string } | null
  // The agent's own commits, for the review of a change.
  readonly diff: readonly ChangedFile[]
  readonly signal: AbortSignal
  // Keeps the result, in the transaction that ends the job. Not called for a job that did not begin: then nothing was
  // spent, and the outcome of `run` says why.
  store(outcome: EndedJob): void
}

// `isWorktreeGone`: it was thrown away, and only its record is left to clean up.
export type EndedJob = { readonly isWorktreeGone: boolean } & (
  | { readonly is: 'done'; readonly output: JobOutput; readonly agent: string }
  // An attempt that counts.
  | { readonly is: 'failed'; readonly why: FailedWhy; readonly detail: string }
  // The PR has to be blocked. It names the places in the output, without the secrets.
  | { readonly is: 'secret'; readonly problems: readonly OutgoingProblem[] }
  // It did not run, or not to its end, and that says nothing about the PR. `retryAt` null: when something changes.
  | { readonly is: 'waits'; readonly why: 'busy' | 'limit' | 'agents' | 'log'; readonly detail: string; readonly retryAt: number | null }
  | { readonly is: 'cancelled' }
)

// not_ended: something of it may still run. The PR keeps its running job, and `recover` tries again.
export type JobOutcome = EndedJob | { readonly is: 'not_ended'; readonly detail: string }

export interface Jobs {
  // For the decision about a PR. Tells the owner once a day if the limit is reached.
  mayStart(repo: string, pr: number, settings: RepoSettings): DecideInput['jobs']
  run(job: JobToRun): Promise<JobOutcome>
  // Ends what is left of jobs without a result. Call it before anything else after a start, and again from time to time.
  // `store` is called in the transaction that ends the job.
  recover(store: (lost: LostJob) => void): Promise<void>
}

const waits = (why: 'busy' | 'limit' | 'agents' | 'log', detail: string, retryAt: number | null = null): EndedJob =>
  ({ is: 'waits', why, detail, retryAt, isWorktreeGone: false })

// Files of the PR are words of its author, so nobody else's comments are read next to them.
const worktreeFor = ({ request: { kind }, workspace }: JobToRun): JobToRun['workspace'] => {
  if (workspace === null && !onlyReads(kind)) throw new Error(`the job ${kind} needs a worktree`)
  return kind === 'read_comments' ? null : workspace
}

const detailOf = (o: EndedJob): string => {
  switch (o.is) {
    case 'done':
      return `${o.agent} did it`
    case 'secret':
      return `the output holds a secret, and was dropped: ${o.problems.map((p) => `${p.where} (${p.pattern})`).join(', ')}`
    case 'cancelled':
      return 'it was cancelled'
    default:
      return o.detail
  }
}

export const createJobs = (deps: JobDeps): Jobs => {
  const { forge, journal, clock, log, zone } = deps
  const problems = createProblems('', journal, clock, log, 'program.problem')
  const choice = createAgentChoice(journal, problems, deps.global)
  const limits = createJobLimits(deps)
  const tomorrow = () => nextLocalDay(clock.now(), zone)

  // Whether anything of the worktree has to go. What a writer left without a good answer is of no use.
  const isSpoiled = (ran: Ran, job: JobToRun): boolean => {
    if (ran.is === 'done') return false
    return !onlyReads(job.request.kind) || ran.is === 'cancelled' || ran.is === 'secret' || (ran.is === 'failed' && ran.isBroken)
  }

  const outcomeOf = (ran: Exclude<Ran, { is: 'not_ended' }>, isCut: boolean, isWorktreeGone: boolean): EndedJob => {
    if (ran.is === 'no_agent') return { ...waits('agents', 'no agent can be used now'), isWorktreeGone }
    if (ran.is !== 'failed') return { ...ran, isWorktreeGone }
    // Another day gives more, and that would have helped, so this says nothing about the problem.
    if (ran.why === 'budget' && isCut) return { ...waits('limit', ran.detail, tomorrow()), isWorktreeGone }
    return { is: 'failed', why: ran.why, detail: ran.detail, isWorktreeGone }
  }

  const discard = async (path: string): Promise<void> => {
    try {
      await removeFolder(path)
    } catch (error) {
      log(`the worktree ${path} cannot be removed: ${reasonOf(error)}`)
    }
  }

  // null: it is there. Otherwise the job cannot start.
  const saveLog = async ({ request, clone }: JobToRun, folder: string): Promise<EndedJob | null> => {
    if (request.kind !== 'diagnose_ci') return null
    const { runId } = diagnoseInput.parse(request.input)
    try {
      await forge.saveLog({ ...clone, runId, dest: logIn(folder) })
      return null
    } catch (error) {
      return waits('log', `the log of the check cannot be read: ${reasonOf(error)}`)
    }
  }

  // Before the first agent runs too: another job can have left something, or the worktree is gone.
  const refuse = async (worktree: JobToRun['workspace']): Promise<EndedJob | null> => {
    if (worktree === null) return null
    try {
      await guardWorktree(worktree.path, worktree.gitFile, [])
      return null
    } catch (error) {
      await discard(worktree.path)
      return { is: 'failed', why: 'worktree', detail: reasonOf(error), isWorktreeGone: true }
    }
  }

  const runAt = async (job: JobToRun, at: Pick<Work, 'cwd' | 'candidates' | 'limitUsd'>, folder: string, worktree: JobToRun['workspace']): Promise<JobOutcome> => {
    const { request, clone: { repo }, facts, settings } = job
    const { kind, problem, attempt } = request
    const id: JobId = { id: job.id, repo, pr: facts.number }
    let isBegun = false
    let total = 0
    const begin = () => {
      if (isBegun) return
      const isSandboxed = !isUnsandboxed(request, settings.sandbox)
      const day = localDay(clock.now(), zone)
      beginJob(journal, id, job.reason, { kind, problem, attempt, folder, worktree: worktree?.path ?? null, isSandboxed, limitUsd: at.limitUsd, day })
      isBegun = true
    }
    const spent = (usd: number, estimated: boolean) => {
      total += usd
      journal.addSpend(repo, localDay(clock.now(), zone), usd, estimated)
    }
    const look = async (paths: readonly string[]) => {
      if (worktree !== null) await guardWorktree(worktree.path, worktree.gitFile, paths)
    }
    const work: Work = {
      ...at, request, facts, known: job.known, diff: job.diff, mark: markIn(folder), log: kind === 'diagnose_ci' ? logIn(folder) : null,
      isSandboxed: settings.sandbox, extraWritable: deps.extraWritable, signal: job.signal,
    }
    const ran = await runJob(work, { choice, start: (target) => (deps.start ?? startAgent)(target, log), begin, spent, look })
    if (ran.is === 'not_ended') {
      problems.report(notEndedKey(job.id), facts.number, `a job of ${repo}#${facts.number} may still run: ${ran.detail}`)
      return ran
    }
    const isGone = isBegun && worktree !== null && isSpoiled(ran, job)
    if (isGone) await discard(worktree.path)
    const outcome = outcomeOf(ran, at.limitUsd < jobLimit(settings, 0), isGone)
    if (!isBegun) return outcome
    const data = { kind, problem, agent: outcome.is === 'done' ? outcome.agent : null, usd: total }
    finishJob(journal, id, { ok: outcome.is === 'done', detail: detailOf(outcome), data }, () => job.store(outcome))
    return outcome
  }

  const runIn = async (job: JobToRun, limitUsd: number, folder: string): Promise<JobOutcome> => {
    const worktree = worktreeFor(job)
    const candidates = choice.candidates(job.clone.repo, job.facts.number, job.request)
    if (candidates.length === 0) return waits('agents', 'no agent may do this')
    const refused = (await saveLog(job, folder)) ?? (await refuse(worktree))
    if (refused !== null) return refused
    return runAt(job, { cwd: worktree?.path ?? (await emptyPlaceIn(folder)), candidates, limitUsd }, folder, worktree)
  }

  return {
    mayStart: limits.mayStart,
    run: async (job) => {
      if (job.signal.aborted) return { is: 'cancelled', isWorktreeGone: false }
      const place = limits.take(job.id, job.clone.repo, job.facts.number, job.settings)
      if (!place.ok) return waits(place.why, place.why === 'limit' ? 'the limit of today is reached' : 'other jobs run', place.retryAt)
      const folder = makeJobFolder()
      try {
        return await runIn(job, place.limitUsd, folder)
      } finally {
        limits.free(job.id)
        // Without a result, something of it may still run, and `recover` needs its mark.
        if (!unfinishedJobs(journal).some((u) => u.id === job.id)) await removeJobFolder(folder)
      }
    },
    recover: (store) => recoverJobs({ journal, problems, log, isRunning: limits.isRunning, discard }, store),
  }
}
