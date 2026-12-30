// The last rule before code reaches the base branch. Any doubt closes it.
import { dependencyLevel } from './dependencies.js'
import type { Check, PrFacts, Read, RepoProfile } from './facts.js'
import {
  blockingReviews,
  openHolds,
  openQuestions,
  unreadComments,
  waitingReviewers,
  type Known,
  type OpenWords,
} from './people.js'
import type { RepoSettings } from './settings-schema.js'
import { trust } from './trust.js'
import { writtenHolds } from './written-holds.js'

export type GateCode =
  | 'unreadable'
  | 'not_open'
  | 'draft'
  | 'conflict'
  | 'mergeable_unknown'
  | 'checks_pending'
  | 'checks_failed'
  | 'no_checks_yet'
  | 'unresolved_threads'
  | 'unread_comments'
  | 'hold'
  | 'question'
  | 'changes_requested'
  | 'bot_changes_requested'
  | 'reviewer_pending'
  | 'waits_for_pr'
  | 'dead_base'
  | 'needs_trust'
  | 'dependency_approval'
  | 'irreversible'
  | 'settling'
  | 'bot_review_pending'

export interface GateFailure {
  readonly code: GateCode
  readonly detail: string
  readonly waitsFor: 'time' | 'person' | 'checks' | 'program' | 'pr' | 'owner'
  readonly retryAt: number | null
}

export interface GateInput {
  readonly facts: PrFacts
  readonly settings: RepoSettings
  readonly profile: RepoProfile
  readonly known: Known
  // When the program first saw this head. Used when the forge gives no push time.
  readonly headSeenAt: number
  readonly irreversible: boolean
  readonly allowedIrreversible: boolean
  readonly allowedMajorUpdate: boolean
  readonly now: number
}

const MINUTE = 60_000
const RETRY_AFTER = MINUTE
// By then, missing checks are no longer just late.
const CHECKS_OVERDUE_AFTER = 60 * MINUTE

type Failures = readonly GateFailure[]

const failure = (
  code: GateCode,
  waitsFor: GateFailure['waitsFor'],
  detail: string,
  retryAt: number | null = null,
): GateFailure => ({ code, detail, waitsFor, retryAt })

const failIf = (failed: boolean, ...of: Parameters<typeof failure>): Failures =>
  failed ? [failure(...of)] : []

const READS = {
  pushes: 'the pushes',
  checks: 'the checks',
  reviews: 'the reviews',
  threads: 'the review threads',
  comments: 'the comments',
  requested: 'the review requests',
  files: 'the changed files',
  labels: 'the labels',
  dependencyUpdate: 'the dependency update',
} as const satisfies Partial<Record<keyof PrFacts, string>>
type ReadName = keyof typeof READS
const READ_NAMES = Object.keys(READS) as readonly ReadName[]

// For a read that failed, `unreadable` already stops the merge.
const listed = <T>(read: Read<readonly T[]>): readonly T[] => (read.ok ? read.value : [])

const unreadable = ({ facts, now }: GateInput): Failures =>
  READ_NAMES.flatMap((name) => {
    const read: Read<unknown> = facts[name]
    if (read.ok) return []
    const detail = `could not read ${READS[name]}: ${read.reason}`
    return [failure('unreadable', 'time', detail, now + RETRY_AFTER)]
  })

const pushedAt = (i: GateInput): number => i.facts.lastPushAt ?? i.headSeenAt
const settledAt = (i: GateInput): number =>
  Math.max(pushedAt(i), i.facts.readySince) + i.settings.settleMinutes * MINUTE

const state = ({ facts: f, now }: GateInput): Failures => [
  ...failIf(f.state !== 'open', 'not_open', 'person', `the PR is ${f.state}`),
  ...failIf(f.draft, 'draft', 'person', 'the PR is a draft'),
  ...failIf(f.mergeable === 'no', 'conflict', 'program', `conflicts with ${f.baseBranch}`),
  ...failIf(
    f.mergeable === 'unknown',
    'mergeable_unknown',
    'time',
    'the forge has not worked out yet whether it can merge',
    now + RETRY_AFTER,
  ),
]

// The branch of a PR that has ended leads nowhere, and the forge would still merge into it.
const waitsForPr = ({ facts: { basePr, baseBranch } }: GateInput): Failures => {
  if (basePr === null) return []
  if (basePr.isOpen) return [failure('waits_for_pr', 'pr', `waits for #${basePr.number}`)]
  const why = `waits for a new base: ${baseBranch} is the branch of #${basePr.number}, which has ended.`
  const what = `Change the base of this PR on the forge, or protect ${baseBranch} if it is meant to stay`
  return [failure('dead_base', 'person', `${why} ${what}`)]
}

// The summary and the list are separate reads, so either one can stop the merge.
const checksIn = (
  { facts }: GateInput,
  which: Exclude<Check['state'], 'passed'>,
  code: GateCode,
  waitsFor: GateFailure['waitsFor'],
): Failures => {
  const names = listed(facts.checks).filter((c) => c.state === which).map((c) => c.name)
  const what = names.length > 0 ? names.join(', ') : `${facts[which]} checks`
  return failIf(facts[which] > 0 || names.length > 0, code, waitsFor, `${which}: ${what}`)
}

const checks = (i: GateInput): Failures => [
  ...checksIn(i, 'failed', 'checks_failed', 'program'),
  ...checksIn(i, 'pending', 'checks_pending', 'checks'),
]

const missingChecks = (i: GateInput): Failures => {
  const { facts, profile, now } = i
  const count = listed(facts.checks).length
  if (facts.total > 0 && count > 0) return []
  const hasNoChecks =
    facts.total === 0 && count === 0 && !profile.runsChecksOnPrs && !profile.recentPrsHadChecks
  if (hasNoChecks && now >= settledAt(i)) return []
  // Nothing in the PR changes when checks stay away, so only time brings it back.
  const next = [settledAt(i), pushedAt(i) + CHECKS_OVERDUE_AFTER].find((at) => at > now)
  return [failure('no_checks_yet', 'checks', 'no checks have started', next)]
}

const threads = ({ facts }: GateInput): Failures => {
  const open = listed(facts.threads).filter((t) => !t.resolved).length
  const detail = open === 1 ? '1 unresolved thread' : `${open} unresolved threads`
  // The program resolves what it finished before it comes here, so the rest needs a person.
  return failIf(open > 0, 'unresolved_threads', 'person', detail)
}

const comments = ({ facts, known, settings }: GateInput): Failures => {
  const said = ({ by, quote }: OpenWords, what: string) => `${by} ${what}: "${quote}"`
  const holds = settings.alwaysStop.human_hold ? openHolds(facts, known) : []
  return [
    ...unreadComments(facts, known).map((c) =>
      failure('unread_comments', 'program', `a comment by ${c.author.login} was not read yet`),
    ),
    ...holds.map((w) => failure('hold', 'person', said(w, 'asked to wait'))),
    ...openQuestions(facts, known).map((w) => failure('question', 'owner', said(w, 'asked'))),
  ]
}

const onThePr = ({ facts, settings }: GateInput): Failures =>
  settings.alwaysStop.human_hold ? writtenHolds(facts, settings.holdLabels).map((detail) => failure('hold', 'person', detail)) : []

const changesRequested = ({ facts, settings }: GateInput): Failures => {
  const people = blockingReviews(facts, 'person')
  const bots = blockingReviews(facts, 'bot')
  // The forge says so, but no review shows it. Count it as a person's.
  const isUnexplained =
    facts.reviewDecision === 'changes_requested' && people.length + bots.length === 0
  const who = [...people.map((r) => r.author.login), ...(isUnexplained ? ['a reviewer'] : [])]
  const byPeople = who.map((name) =>
    failure('changes_requested', 'person', `${name} requested changes`),
  )
  return [
    ...(settings.alwaysStop.human_changes_requested ? byPeople : []),
    ...bots.map(({ author }) =>
      failure('bot_changes_requested', 'program', `${author.login} requested changes`),
    ),
  ]
}

const reviewers = ({ facts, settings }: GateInput): Failures =>
  settings.waitForReviewers
    ? waitingReviewers(facts).map((name) =>
        failure('reviewer_pending', 'person', `waits for a review by ${name}`),
      )
    : []

const reviewBots = (i: GateInput): Failures => {
  const { facts, profile, settings, now } = i
  const until = pushedAt(i) + settings.botReviewWaitMinutes * MINUTE
  if (now >= until) return []
  const asked = listed(facts.requested).filter((r) => r.kind === 'bot').map((r) => r.name)
  const late = [...new Set([...profile.reviewBots, ...asked])].filter(
    (bot) => !listed(facts.reviews).some((r) => r.author.login === bot && r.sha === facts.headSha),
  )
  const detail = `waits for a review by ${late.join(', ')}`
  return failIf(late.length > 0, 'bot_review_pending', 'time', detail, until)
}

const origin = ({ facts, settings, known, allowedMajorUpdate }: GateInput): Failures => {
  const { dependencyUpdates } = settings
  const level = dependencyLevel(facts, known.ourPushes)
  const answer = trust(facts, dependencyUpdates, known.ourPushes)
  if (!answer.trusted) {
    // An update from the repo's own branch is untrusted only because of the `approve` rule.
    const code = level !== 'none' && !facts.fromFork ? 'dependency_approval' : 'needs_trust'
    return [failure(code, 'person', `needs ${answer.needs}`)]
  }
  const needsPermission = level === 'major' && dependencyUpdates === 'minor' && !allowedMajorUpdate
  return failIf(
    needsPermission,
    'dependency_approval',
    'owner',
    'a major dependency update needs permission',
  )
}

const irreversible = ({ irreversible, allowedIrreversible, settings }: GateInput): Failures =>
  failIf(
    irreversible && !allowedIrreversible && settings.alwaysStop.irreversible_change,
    'irreversible',
    'owner',
    'contains a change that cannot be undone',
  )

const settling = (i: GateInput): Failures =>
  failIf(
    !(i.now >= settledAt(i)),
    'settling',
    'time',
    `less than ${i.settings.settleMinutes} minutes since the last push or since it was ready`,
    settledAt(i),
  )

// A rule whose reads failed is left out: its answer would be made up, and `unreadable` stops the merge.
const RULES: readonly {
  readonly reads: readonly ReadName[]
  readonly rule: (i: GateInput) => Failures
}[] = [
  { reads: [], rule: state },
  { reads: [], rule: waitsForPr },
  { reads: [], rule: checks },
  { reads: ['checks'], rule: missingChecks },
  { reads: ['threads'], rule: threads },
  { reads: ['comments'], rule: comments },
  { reads: [], rule: onThePr },
  { reads: ['reviews'], rule: changesRequested },
  { reads: ['reviews', 'requested'], rule: reviewers },
  { reads: ['reviews', 'requested'], rule: reviewBots },
  { reads: ['reviews', 'pushes', 'dependencyUpdate'], rule: origin },
  { reads: [], rule: irreversible },
  { reads: [], rule: settling },
]

// Every reason why the PR may not merge. Empty means that it may.
export const mergeGate = (i: GateInput): readonly GateFailure[] => [
  ...unreadable(i),
  ...RULES.filter(({ reads }) => reads.every((name) => i.facts[name].ok)).flatMap(({ rule }) =>
    rule(i),
  ),
]
