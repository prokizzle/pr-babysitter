// What the forge says about a PR and its repo. Times are epoch milliseconds unless they are text.

// A read that failed carries its reason, so that nobody can mistake it for "nothing there".
export type Read<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly reason: string }

export interface Actor {
  readonly login: string
  readonly kind: 'person' | 'bot'
  readonly canWrite: boolean
}

export interface PrSummary {
  readonly number: number
  readonly title: string
  readonly url: string
  readonly headSha: string
  readonly headBranch: string
  readonly baseBranch: string
  readonly draft: boolean
  readonly fromFork: boolean
  readonly mergeable: 'yes' | 'no' | 'unknown'
  readonly reviewDecision: 'approved' | 'changes_requested' | 'required' | 'none'
  // The forge merges it by itself: auto-merge is on, or it is in a merge queue.
  readonly armed: boolean
  readonly failed: number
  readonly pending: number
  readonly total: number
  readonly labels: Read<readonly string[]>
  readonly updatedAt: string
}

export interface Check {
  readonly name: string
  readonly state: 'passed' | 'failed' | 'pending'
  // null for a check that is not part of a run that can be started again.
  readonly runId: string | null
  readonly attempt: number | null
  readonly link: string | null
}

export interface Review {
  readonly id: string
  readonly author: Actor
  readonly vote: 'approved' | 'changes_requested' | 'commented'
  readonly sha: string
  readonly at: number
}

export interface Thread {
  readonly id: string
  readonly resolved: boolean
  readonly path: string | null
  readonly line: number | null
  // Comment IDs, oldest first.
  readonly comments: readonly string[]
}

// A PR comment, a non-empty review text or an inline comment. IDs start with their source, so they are unique.
// A review text has the ID of its review.
export interface Comment {
  readonly id: string
  readonly author: Actor
  readonly body: string
  readonly at: number
  // The edit time in ISO form, or a hash of the body for a review text.
  readonly version: string
  readonly threadId: string | null
  // Set by the forge only on the viewer's own comments.
  readonly markerId: string | null
}

export interface ReviewRequest {
  readonly name: string
  readonly kind: 'person' | 'team' | 'bot'
  readonly members: readonly string[]
  readonly at: number
}

export interface ChangedFile {
  readonly path: string
  readonly status: string
  readonly patch: string | null
}

export interface DependencyChange {
  readonly name: string
  readonly from: string | null
  readonly to: string | null
}

export interface Push {
  readonly by: Actor
  readonly sha: string
}

export interface PrFacts extends PrSummary {
  readonly state: 'open' | 'merged' | 'closed'
  readonly author: Actor
  // The description, by the author or by anybody with write access. No agent reads it.
  readonly body: string
  readonly baseSha: string
  // The PR of this repo that has the base branch as its head: the open one, or else the newest that merged or was
  // closed. null if there is none, and for a branch that stays: the default branch and the protected ones.
  readonly basePr: { readonly number: number; readonly isOpen: boolean } | null
  readonly behindBase: boolean
  readonly mustBeCurrent: boolean
  readonly canPush: boolean
  readonly patchId: string | null
  readonly lastPushAt: number | null
  readonly readySince: number
  // `at` is the forge's own time.
  readonly autoMerge: { readonly at: number; readonly by: Actor } | null
  readonly pushes: Read<readonly Push[]>
  readonly checks: Read<readonly Check[]>
  readonly reviews: Read<readonly Review[]>
  readonly threads: Read<readonly Thread[]>
  readonly comments: Read<readonly Comment[]>
  readonly requested: Read<readonly ReviewRequest[]>
  readonly files: Read<readonly ChangedFile[]>
  // A newer PR, by an author with write access, that says it replaces this one.
  readonly supersededBy: number | null
  // null: not opened by a dependency-update bot.
  readonly dependencyUpdate: Read<{ readonly changes: readonly DependencyChange[] } | null>
}

export interface RepoProfile {
  readonly viewer: string
  readonly methods: readonly ('squash' | 'rebase' | 'merge')[]
  readonly reviewBots: readonly string[]
  readonly runsChecksOnPrs: boolean
  readonly recentPrsHadChecks: boolean
  readonly mergeQueue: boolean
}

// How an agent read one version of a person's comment.
export interface Reading {
  readonly commentId: string
  readonly version: string
  readonly kind: 'hold' | 'change' | 'question' | 'none'
  readonly quote: string
  // IDs of the earlier comments that this one settles.
  readonly settles: readonly string[]
  readonly waitsForPr: number | null
}
