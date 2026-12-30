// What is left to do on a PR's branch, and whether its rebase was tried.
import type { DecideInput } from './decision.js'
import type { Comment } from './facts.js'
import type { PrHistory, Work } from './history.js'
import { openChanges } from './people.js'

type Refreshed = NonNullable<PrHistory['refreshed']>

// A new attempt is new work, so its steps are done again.
export const workId = (problem: string, job: Work['job'], attempt: number): string =>
  JSON.stringify([problem, job, attempt])

// Requests that start work. While the threads are unknown, one of them could be resolved already.
export const changesToMake = ({ facts, known }: DecideInput): readonly Comment[] =>
  facts.threads.ok ? openChanges(facts, known).act : []

// Comments by bots that were not dealt with in their current version.
export const openBotComments = ({ facts, known }: DecideInput): readonly Comment[] => {
  const { comments, threads } = facts
  if (!comments.ok || !threads.ok) return []
  const resolved = new Set(threads.value.filter((t) => t.resolved).map((t) => t.id))
  return comments.value.filter(
    (c) =>
      c.author.kind === 'bot' &&
      !(c.markerId !== null && known.ours.has(c.markerId)) &&
      known.handled.get(c.id) !== c.version &&
      !(c.threadId !== null && resolved.has(c.threadId)),
  )
}

// The summary and the list are separate reads, so either one can show it.
export const hasFailedCheck = ({ facts }: DecideInput): boolean =>
  facts.failed > 0 || (facts.checks.ok && facts.checks.value.some((c) => c.state === 'failed'))

const needsCode = (i: DecideInput): boolean =>
  hasFailedCheck(i) || changesToMake(i).length > 0 || openBotComments(i).length > 0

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

// Being behind is no reason by itself: each rebase starts all checks again.
export const shouldRebase = (i: DecideInput): boolean => {
  const { facts, history } = i
  const hasReason =
    !history.seenBefore || facts.mergeable === 'no' || facts.mustBeCurrent || needsCode(i)
  return facts.behindBase && hasReason
}

// Whether the PR cannot get on without the rebase that was left out.
export const isStuckWithoutRebase = (i: DecideInput): boolean =>
  i.facts.mergeable === 'no' || i.facts.mustBeCurrent || (!i.facts.canPush && needsCode(i))
