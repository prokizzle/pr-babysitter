// The names of the problems that work, attempts, hard calls and questions are about, and whether one is over.
import { z } from 'zod'
import type { PrFacts } from './facts.js'
import { canonical, sha256 } from './hash.js'
import type { PrHistory } from './history.js'
import { openBotComments, openChanges, unreadComments, type Known } from './people.js'

export const ATTEMPTS_PER_ROUND = 2
// Changes by agents to one PR without new commits by a person. After these, the program goes round in circles.
export const MOST_CHANGES = 8
// They are counted next to the attempts, so that whatever ends those ends this count too.
export const CHANGES = JSON.stringify(['changes'])
// How many of them there were when somebody last decided about this problem. Only kept once there are too many.
const decidedKey = (problem: string): string => JSON.stringify(['decided', problem])

// The error can hold anything, so only its hash is in the name. A new error is a new problem.
export const ciProblem = (check: string, error: string): string => JSON.stringify(['ci', check, sha256(canonical(error))])
// The commit at which git stopped.
export const conflictProblem = (stoppedAt: string): string => JSON.stringify(['conflict', stoppedAt])
export const commentsProblem = (ids: readonly string[]): string => JSON.stringify(['comments', ...ids.toSorted()])

const named = z.union([
  z.tuple([z.literal('ci'), z.string(), z.string()]),
  z.tuple([z.literal('conflict'), z.string()]),
  z.tuple([z.literal('comments')], z.string()),
])

const read = (problem: string): z.output<typeof named> | null => {
  try {
    return named.parse(JSON.parse(problem))
  } catch {
    // Another kind of problem, such as a major update. The one who made it knows when it is over.
    return null
  }
}

export const isConflict = (problem: string): boolean => read(problem)?.[0] === 'conflict'
// Also one whose coverage is too low.
export const isAboutCheck = (problem: string): boolean => read(problem)?.[0] === 'ci'
// Empty for any other problem.
export const commentIdsOf = (problem: string): readonly string[] => {
  const what = read(problem)
  return what?.[0] === 'comments' ? what.slice(1) : []
}

const checkPasses = (name: string, { checks, failed, pending, total }: PrFacts): boolean => {
  if (!checks.ok) return false
  const same = checks.value.filter((c) => c.name === name)
  if (same.length > 0) return same.every((c) => c.state === 'passed')
  // The check has another name now, or is gone.
  return failed === 0 && pending === 0 && total > 0
}

const commentsAreGone = (ids: readonly string[], f: PrFacts): boolean => {
  if (!f.comments.ok || !f.threads.ok) return false
  const resolved = new Set(f.threads.value.filter((t) => t.resolved).map((t) => t.id))
  return !f.comments.value.some((c) => ids.includes(c.id) && !(c.threadId !== null && resolved.has(c.threadId)))
}

// Judged by the facts alone. What cannot be known counts as still there.
export const isGone = (problem: string, f: PrFacts): boolean => {
  const what = read(problem)
  if (what === null) return false
  switch (what[0]) {
    case 'ci':
      return checkPasses(what[1], f)
    case 'conflict':
      // The forge can merge what a rebase cannot, so it also has to be up to date.
      return f.mergeable === 'yes' && !f.behindBase
    case 'comments':
      return commentsAreGone(what.slice(1), f)
  }
}

// Whether the comments of this problem were settled since, for example by a later one that takes the request back.
export const isTakenBack = (problem: string, f: PrFacts, k: Known): boolean => {
  const what = read(problem)
  if (what?.[0] !== 'comments' || !f.comments.ok || !f.threads.ok) return false
  const { act, listOnly } = openChanges(f, k)
  const open = [...act, ...listOnly, ...openBotComments(f, k), ...unreadComments(f, k)].map((c) => c.id)
  return !what.slice(1).some((id) => open.includes(id))
}

export const attemptsAt = (h: PrHistory, problem: string): number => h.attempts.get(problem) ?? 0

type Attempts = PrHistory['attempts']

// A decision that was made before the cap did not weigh it, so only a later one allows more changes.
export const withDecision = (attempts: Attempts, problem: string): Attempts => {
  const changes = attempts.get(CHANGES) ?? 0
  return changes < MOST_CHANGES ? attempts : new Map([...attempts, [decidedKey(problem), changes]])
}

// Whether an agent may still change the PR so many times for this problem. decide: only after a new decision.
export const roomForChanges = (h: PrHistory, problem: string, count = 1): 'yes' | 'decide' | 'no' => {
  const changes = attemptsAt(h, CHANGES)
  if (changes >= MOST_CHANGES + ATTEMPTS_PER_ROUND) return 'no'
  return changes + count <= MOST_CHANGES || attemptsAt(h, decidedKey(problem)) > 0 ? 'yes' : 'decide'
}
export const tooManyChanges = (h: PrHistory): string => `${attemptsAt(h, CHANGES)} changes by agents did not finish this PR`
export const hasAttemptsLeft = (h: PrHistory, problem: string): boolean => attemptsAt(h, problem) < ATTEMPTS_PER_ROUND
