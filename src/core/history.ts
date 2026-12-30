// What the program remembers about a PR. The journal stores it.
import type { JobRequest } from './actions.js'
import type { Reading } from './facts.js'
import type { Mode, Situation, StopItem } from './settings-schema.js'
import type { LastPass } from './skip-gate.js'

export const JOB_KINDS = [
  'read_comments',
  'diagnose_ci',
  'change',
  'refactor',
  'decide',
  'check_decision',
  'review_change',
  'assess_irreversible',
] as const
export const WORK_STATES = ['returned', 'verified', 'reviewed', 'pushed', 'dropped'] as const

export type JobKind = (typeof JOB_KINDS)[number]
export type WorkState = (typeof WORK_STATES)[number]

export interface JournalEvent {
  readonly id: number
  readonly at: number
  readonly repo: string
  readonly pr: number | null
  readonly type: string
  readonly actionId: string | null
  readonly reason: string
  readonly data: unknown
}

export interface Work {
  // The problem, the job and the attempt.
  readonly id: string
  readonly problem: string
  readonly job: 'change' | 'refactor'
  readonly headSha: string
  readonly state: WorkState
  readonly needsAnswer: boolean
  // The fix that follows a refactor.
  readonly then: JobRequest | null
  readonly output: unknown
}

export interface Round {
  readonly choice: string
  readonly reason: string
  readonly alternatives: readonly string[]
  readonly confidence: 'low' | 'medium' | 'high'
  readonly cannotFix: boolean
  // major_dependency_update: take it. superseded_pr: close it. null for the others.
  readonly proceed: boolean | null
  readonly verdict: { readonly agrees: boolean; readonly reason: string } | null
}

export interface HardCall {
  readonly id: string
  readonly subject: string | null
  readonly situation: Situation
  readonly problem: string
  readonly facts: string
  readonly rounds: readonly Round[]
  readonly state: 'open' | 'applied' | 'asked' | 'blocked' | 'closed'
}

export interface Answer {
  readonly choice: 'approve' | 'reject' | 'instead'
  readonly text: string | null
  readonly scope: 'once' | 'always'
  // Required for 'always'.
  readonly mode: Mode | null
}

export interface Question {
  readonly id: string
  readonly subject: string | null
  readonly situation: Situation | StopItem | 'weakened_check'
  readonly problem: string
  readonly text: string
  readonly proposal: string | null
  readonly patchId: string | null
  readonly headSha: string
  readonly canBeAlways: boolean
  readonly state: 'open' | 'answered' | 'closed'
  readonly answer: Answer | null
}

export interface Stopped {
  // The commit that could not be put on the base.
  readonly at: string
  // The commit of the base branch.
  readonly onto: string
  readonly files: readonly string[]
}

export interface PrHistory {
  readonly last: LastPass | null
  readonly seenBefore: boolean
  readonly headSeen: { readonly sha: string; readonly at: number } | null
  // The base branch, and whether the program has brought the PR up to date with it. A PR can get another one.
  readonly baseSeen: { readonly branch: string; readonly isRefreshed: boolean } | null
  // The last head of which it is known whether a person brought new commits. It stays behind `headSeen` while nobody
  // can say who pushed.
  readonly judgedHead: { readonly sha: string; readonly patchId: string | null } | null
  readonly readings: readonly Reading[]
  // IDs of the markers in the program's own comments.
  readonly ours: ReadonlySet<string>
  // Comment ID -> the version that was dealt with.
  readonly handled: ReadonlyMap<string, string>
  readonly settledByProgram: ReadonlyMap<string, string>
  readonly resolvedOnce: ReadonlySet<string>
  readonly ourArmings: ReadonlySet<number>
  readonly armingUnfinished: boolean
  readonly lastDisarmId: string | null
  // The head for which our merge was done. The forge can still have the PR in its merge queue.
  readonly queuedHead: string | null
  readonly ourPushes: ReadonlySet<string>
  readonly attempts: ReadonlyMap<string, number>
  // diagnose_ci, review_change and assess_irreversible.
  readonly results: ReadonlyMap<string, { readonly kind: JobKind; readonly output: unknown }>
  readonly runningJob: { readonly kind: JobKind; readonly jobId: string } | null
  readonly workspace: {
    readonly path: string
    readonly headSha: string
    readonly baseBranch: string
    // What its .git says, and digests of the files that it leads to, by name. They lead git to its configuration.
    readonly gitFile: string
    readonly gitLinks: ReadonlyMap<string, string>
    // The same for what git was in the middle of, from before code of others could run. null: since then, only the
    // program itself had git change it.
    readonly gitState: ReadonlyMap<string, string> | null
    // It may not be used any more, and is discarded before anything else.
    readonly isSpent: boolean
  } | null
  readonly refreshed: {
    readonly headSha: string
    readonly baseSha: string
    readonly status: 'ok' | 'not_rebased' | 'conflicts' | 'stopped'
    readonly detail: string
    readonly retryAt: number | null
    // Where git stopped at conflicts. null: it did not.
    readonly stopped: Stopped | null
  } | null
  readonly work: Work | null
  readonly hardCalls: readonly HardCall[]
  readonly questions: readonly Question[]
}

export const emptyHistory = (): PrHistory => ({
  last: null,
  seenBefore: false,
  headSeen: null,
  baseSeen: null,
  judgedHead: null,
  readings: [],
  ours: new Set(),
  handled: new Map(),
  settledByProgram: new Map(),
  resolvedOnce: new Set(),
  ourArmings: new Set(),
  armingUnfinished: false,
  lastDisarmId: null,
  queuedHead: null,
  ourPushes: new Set(),
  attempts: new Map(),
  results: new Map(),
  runningJob: null,
  workspace: null,
  refreshed: null,
  work: null,
  hardCalls: [],
  questions: [],
})
