// What is left to do on a PR's branch, and whether its rebase was tried.
import { failureOf, type Context, type DecideInput } from './decision.js'
import type { Comment } from './facts.js'
import type { PrHistory, Work } from './history.js'
import { openBotComments, openChanges } from './people.js'

type Refreshed = NonNullable<PrHistory['refreshed']>

// A new attempt is new work, so its steps are done again.
export const workId = (problem: string, job: Work['job'], attempt: number): string =>
  JSON.stringify([problem, job, attempt])

// Requests that start work. While the threads are unknown, one of them could be resolved already.
export const changesToMake = ({ facts, known }: DecideInput): readonly Comment[] =>
  facts.threads.ok ? openChanges(facts, known).act : []

// The summary and the list are separate reads, so either one can show it.
export const hasFailedCheck = ({ facts }: DecideInput): boolean =>
  facts.failed > 0 || (facts.checks.ok && facts.checks.value.some((c) => c.state === 'failed'))

const needsCode = (i: DecideInput): boolean =>
  hasFailedCheck(i) || changesToMake(i).length > 0 || openBotComments(i.facts, i.known).length > 0

// The last refresh, if it still says something about this head and base.
export const lastRefresh = ({ facts, history }: DecideInput): Refreshed | null => {
  const { refreshed, workspace } = history
  if (refreshed === null || refreshed.headSha !== facts.headSha) return null
  // The conflicts in the worktree are resolved first, however far the base moves meanwhile.
  const isUnfinished = refreshed.status === 'conflicts' && workspace !== null
  return isUnfinished || refreshed.baseSha === facts.baseSha ? refreshed : null
}

export const hasConflict = (i: DecideInput): boolean =>
  i.facts.mergeable === 'no' || lastRefresh(i)?.status === 'conflicts'

// A new base branch starts no checks, and a push does. If that did not help once, it never will. The gate gives no time
// to try again once the checks are overdue. Until the PR has a base that it can merge into, it needs none.
const canStartChecks = (c: Context): boolean => {
  const { facts, history } = c.i
  const isDone = history.baseSeen?.branch === facts.baseBranch && history.baseSeen.isRefreshed
  return failureOf(c, 'no_checks_yet')?.retryAt === null && facts.basePr === null && !isDone
}

// Being behind is no reason by itself: each rebase starts all checks again.
export const shouldRebase = (c: Context): boolean => {
  const { i } = c
  const { facts, history } = i
  const hasReason =
    !history.seenBefore || facts.mergeable === 'no' || facts.mustBeCurrent || needsCode(i) || canStartChecks(c)
  return facts.behindBase && hasReason
}

// Whether the PR cannot get on without the rebase that was left out.
export const isStuckWithoutRebase = (i: DecideInput): boolean =>
  i.facts.mergeable === 'no' || i.facts.mustBeCurrent || (!i.facts.canPush && needsCode(i))
