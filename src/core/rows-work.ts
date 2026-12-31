// Rows 8, 10 and 13 of the table in decide.ts: what is left to do before the PR can merge.
import { z } from 'zod'
import type { JobRequest } from './actions.js'
import { readCommentsJobs } from './comment-groups.js'
import {
  ask,
  block,
  bringUpToDate,
  discard,
  failureOf,
  job,
  waitForAgent,
  type AgentRow,
  type Context,
  type DecideInput,
  type Decision,
  type PassedOver,
  type Row,
} from './decision.js'
import type { Work } from './history.js'
import { roomForChanges, tooManyChanges } from './problem.js'
import { workQuestion } from './questions.js'
import { isStuckWithoutRebase, lastRefresh, shouldRebase } from './work.js'

// Row 8
export const unreadComments: AgentRow = (c) => {
  const unread = failureOf(c, 'unread_comments')
  const { facts, known, history } = c.i
  const [request] = readCommentsJobs(facts, known, history.attempts)
  return unread === undefined || request === undefined ? null : job(c, request, `because ${unread.detail}`)
}

const withComments = z.object({ comments: z.array(z.object({ id: z.string(), version: z.string() })) })

// Whether the comments that the fix has to answer are still there in the version that it was asked about.
const isStillAsked = ({ facts: { comments } }: DecideInput, { input }: JobRequest): boolean => {
  const refs = withComments.safeParse(input).data?.comments ?? []
  return refs.every((r) => comments.ok && comments.value.some((m) => m.id === r.id && m.version === r.version))
}

const nextForWork = (c: Context, work: Work): Decision | PassedOver => {
  const step = (name: 'verify' | 'review' | 'push', reason: string): Decision =>
    ({ action: { type: 'work', workId: work.id, step: name }, reason })
  if (work.state === 'returned') return step('verify', 'the change has to pass its checks')
  if (work.state === 'verified') {
    const { jobs } = c.i
    return jobs.allowed ? step('review', 'the change is looked at before it is pushed') : { passedOver: 'to finish its work', retryAt: jobs.retryAt }
  }
  if (work.then !== null) {
    if (roomForChanges(c.i.history, work.problem) !== 'yes') return discard(tooManyChanges(c.i.history))
    return isStillAsked(c.i, work.then) ? job(c, work.then, 'to finish its work') : discard('a comment that its work is for has changed')
  }
  return work.needsAnswer ? ask(c.i, workQuestion(c.i.facts, c.i.history, work)) : step('push', 'the change is finished')
}

// Row 10. Rows 5 and 6 took pushed and dropped work. Nothing below may run while work is unpushed.
export const unpushedWork: Row = (c) => {
  const { work } = c.i.history
  if (work === null) return null
  const next = nextForWork(c, work)
  return 'passedOver' in next ? waitForAgent(next) : next
}

// Row 13
export const behindBase: Row = (c) => {
  const { i } = c
  if (!shouldRebase(c)) return null
  const last = lastRefresh(i)
  const isDue = last?.status === 'stopped' && last.retryAt !== null && last.retryAt <= i.now
  if (last === null || isDue) {
    return bringUpToDate(i, `is behind ${i.facts.baseBranch}`)
  }
  if (last.status === 'stopped') return block(last.detail, last.retryAt)
  return last.status === 'not_rebased' && isStuckWithoutRebase(i) ? block(last.detail) : null
}
