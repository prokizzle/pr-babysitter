// Jobs without a result: the program ended while they ran, or not all of their processes could be ended.
import { onlyReads } from '../core/agent-use.js'
import type { JobKind } from '../core/history.js'
import type { Journal } from '../journal/journal.js'
import { endJob } from '../sandbox/end-job.js'
import { reasonOf } from './context.js'
import { markIn, removeJobFolder } from './job-folder.js'
import { notEndedKey, notStoredKey, type JobProblems } from './job-problems.js'
import { finishJob, unfinishedJobs, type BegunJob, type UnfinishedJob } from './job-record.js'
import type { Log } from './plugin-host.js'

// It is a failed attempt.
export interface LostJob {
  readonly repo: string
  readonly pr: number
  readonly kind: JobKind
  readonly problem: string
  readonly jobId: string
  readonly isWorktreeGone: boolean
}

export interface RecoveryDeps {
  readonly journal: Journal
  readonly problemsOf: JobProblems
  readonly log: Log
  isRunning(id: string): boolean
  discard(worktree: string): Promise<void>
}

const recoverOne = async (d: RecoveryDeps, { id, repo, pr }: UnfinishedJob, job: BegunJob, store: (lost: LostJob) => void): Promise<void> => {
  const { journal } = d
  const problems = d.problemsOf(repo)
  const key = notEndedKey(id)
  // A job that could not be ended was counted when that was told.
  const count = () => { if (!problems.isOpen(key)) journal.addSpend(repo, job.day, job.limitUsd, true) }
  try {
    // The same folder gives the same mark. Without a sandbox there is nothing to find its processes by.
    if (job.isSandboxed) await endJob(markIn(job.folder))
  } catch (error) {
    count()
    problems.report(key, pr, `a job of ${repo}#${pr} may still run: ${reasonOf(error)}`)
    return
  }
  // Another call can have been faster.
  if (!unfinishedJobs(journal).some((u) => u.id === id)) return
  // One that only looked changed nothing, and the worktree can hold finished work. A diagnosis had its log in it.
  const isSpoiled = job.worktree !== null && (!onlyReads(job.kind) || job.kind === 'diagnose_ci')
  if (job.worktree !== null && isSpoiled) await d.discard(job.worktree)
  const lost: LostJob = { repo, pr, kind: job.kind, problem: job.problem, jobId: id, isWorktreeGone: isSpoiled }
  finishJob(journal, { id, repo, pr }, { ok: false, detail: 'the program ended while it ran', data: { kind: job.kind, agent: null } }, () => {
    count()
    store(lost)
  })
  problems.isOver(key)
  await removeJobFolder(job.folder).catch((error: unknown) => d.log(`the folder ${job.folder} cannot be removed: ${reasonOf(error)}`))
}

// One job that cannot be finished must not stop the others. Its PR stays closed to all jobs, and it is tried again.
export const recoverJobs = async (d: RecoveryDeps, store: (lost: LostJob) => void): Promise<void> => {
  for (const unfinished of unfinishedJobs(d.journal)) {
    const { id, repo, pr, job } = unfinished
    if (d.isRunning(id)) continue
    const problems = d.problemsOf(repo)
    if (job === null) {
      problems.report(notEndedKey(id), pr, `the journal's entry for a job of ${repo}#${pr} cannot be read. The PR waits`)
      continue
    }
    try {
      await recoverOne(d, unfinished, job, store)
      problems.isOver(notStoredKey(id))
    } catch (error) {
      problems.report(notStoredKey(id), pr, `a job of ${repo}#${pr} cannot be finished, so the PR waits: ${reasonOf(error)}`)
    }
  }
}
