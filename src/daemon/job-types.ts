// What a job is given, and how it can end.
import type { JobRequest } from '../core/actions.js'
import type { ChangedFile, PrFacts } from '../core/facts.js'
import type { Known } from '../core/people.js'
import type { Clone, Forge } from '../core/ports.js'
import type { GlobalSettings, RepoSettings } from '../core/settings-schema.js'
import type { Journal } from '../journal/journal.js'
import type { AgentTarget } from './agents.js'
import type { Clock } from './clock.js'
import type { JobOutput } from './job-answers.js'
import type { FailedWhy } from './job-run.js'
import type { OutgoingProblem } from './outgoing.js'
import type { Log, PluginHandle } from './plugin-host.js'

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
  // What the PR changed in tests and other checks before that agent resolved its conflicts.
  readonly before: readonly ChangedFile[]
  readonly signal: AbortSignal
  // Keeps the result, in the transaction that ends the job. Not called for a job that did not begin: then nothing was
  // spent, and the outcome of `run` says why.
  store(outcome: EndedJob): void
}

export type WaitsWhy = 'busy' | 'limit' | 'agents' | 'log'

// `isWorktreeGone`: it was thrown away, and only its record is left to clean up.
export type EndedJob = { readonly isWorktreeGone: boolean } & (
  | { readonly is: 'done'; readonly output: JobOutput; readonly agent: string }
  // An attempt that counts.
  | { readonly is: 'failed'; readonly why: FailedWhy; readonly detail: string }
  // The PR has to be blocked. It names the places in the output, without the secrets.
  | { readonly is: 'secret'; readonly problems: readonly OutgoingProblem[] }
  // It did not run, or not to its end, and that says nothing about the PR. `retryAt` null: when something changes.
  | { readonly is: 'waits'; readonly why: WaitsWhy; readonly detail: string; readonly retryAt: number | null }
  | { readonly is: 'cancelled' }
)

// not_ended: something of it may still run. The PR keeps its running job, and `recover` tries again.
export type JobOutcome = EndedJob | { readonly is: 'not_ended'; readonly detail: string }

export const waits = (why: WaitsWhy, detail: string, retryAt: number | null = null): EndedJob =>
  ({ is: 'waits', why, detail, retryAt, isWorktreeGone: false })
