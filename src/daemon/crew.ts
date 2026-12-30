// The agents of the program: who may start, what runs, and what is left of jobs from before.
import type { DecideInput } from '../core/decision.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import { createBackground, type Background } from './background.js'
import type { Clock } from './clock.js'
import { reasonOf } from './context.js'
import { patchForLost } from './job-results.js'
import type { Jobs } from './jobs.js'
import type { SandboxFolders } from './package-caches.js'
import { logSafe } from './plugin-calls.js'
import type { Log } from './plugin-host.js'

export interface Agents {
  readonly jobs: Jobs
  // For a check command, as they are now.
  folders(): SandboxFolders
}

export interface Crew extends Pick<Background, 'taskOn' | 'start' | 'cancel' | 'stop'> {
  readonly run: Jobs['run']
  readonly folders: Agents['folders']
  mayStart(repo: string, pr: number, settings: RepoSettings): DecideInput['jobs']
  // Ends what is left of jobs without a result. Nothing may touch a worktree before the first call has ended.
  recover(): Promise<void>
  // The PRs of the repo on which something works.
  working(repo: string): number
}

export interface CrewDeps {
  readonly journal: Journal
  readonly clock: Clock
  readonly log: Log
  global(): GlobalSettings
  // A PR has news that the forge does not show, and there may be a place for another job.
  onNews(repo: string, pr: number): void
}

export const createCrew = ({ jobs, folders }: Agents, { journal, log, global, onNews }: CrewDeps): Crew => {
  const background = createBackground({
    onEnd: ({ repo, pr }) => onNews(repo, pr),
    onError: ({ repo, pr, kind }, error) => log(logSafe(`${repo}#${pr}: ${kind} ended with an error: ${reasonOf(error)}`)),
  })
  // A job that begins has no place in `jobs` yet.
  const isFull = (repo: string): boolean => {
    const agents = background.tasks().filter((t) => t.isAgent)
    const { jobsTotal, jobsPerRepo } = global()
    return agents.length >= jobsTotal || agents.filter((t) => t.repo === repo).length >= jobsPerRepo
  }
  let recovering: Promise<void> | null = null
  const recover = async (): Promise<void> => {
    let found: readonly { readonly repo: string; readonly pr: number }[] = []
    await jobs.recover((lost) => {
      journal.update(lost.repo, lost.pr, patchForLost(journal.history(lost.repo, lost.pr), lost))
      found = [...found, lost]
    })
    for (const { repo, pr } of found) onNews(repo, pr)
  }
  return {
    ...background,
    run: (job) => jobs.run(job),
    folders,
    mayStart: (repo, pr, settings) => {
      const may = jobs.mayStart(repo, pr, settings)
      return may.allowed && isFull(repo) ? { allowed: false, retryAt: null } : may
    },
    recover: () => (recovering ??= recover().finally(() => { recovering = null })),
    working: (repo) => background.tasks().filter((t) => t.repo === repo).length,
  }
}
