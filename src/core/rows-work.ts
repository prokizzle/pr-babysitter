// Rows 8, 10, 13 and 14 of the table in decide.ts: what is left to do before the PR can merge.
import {
  block,
  failureOf,
  job,
  needsAgent,
  wait,
  waitForAgent,
  type AgentRow,
  type Context,
  type DecideInput,
  type Decision,
  type PassedOver,
  type Row,
} from './decision.js'
import type { Work } from './history.js'
import { openBotComments } from './people.js'
import { workQuestion } from './questions.js'
import { ask } from './rows-calls.js'
import {
  changesToMake,
  hasConflict,
  hasFailedCheck,
  isStuckWithoutRebase,
  lastRefresh,
  shouldRebase,
} from './work.js'

// Row 8
export const unreadComments: AgentRow = (c) => {
  const unread = failureOf(c, 'unread_comments')
  return unread === undefined ? null : needsAgent(c, `because ${unread.detail}`)
}

const nextForWork = (c: Context, work: Work): Decision | PassedOver => {
  const step = (name: 'verify' | 'review' | 'push', reason: string): Decision =>
    ({ action: { type: 'work', workId: work.id, step: name }, reason })
  if (work.state === 'returned') return step('verify', 'the change has to pass its checks')
  // An agent can have to look at it.
  if (work.state === 'verified') return c.i.jobs.allowed ? step('review', 'the change is looked at before it is pushed') : needsAgent(c, 'to finish its work')
  if (work.then !== null) return job(c, work.then, 'to finish its work')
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
export const behindBase: Row = ({ i }) => {
  if (!shouldRebase(i)) return null
  const last = lastRefresh(i)
  const isDue = last?.status === 'stopped' && last.retryAt !== null && last.retryAt <= i.now
  if (last === null || isDue) {
    // Going on could merge a PR that the forge wants to be current.
    if (i.path === 'fast') return wait('a full pass, because the PR needs a rebase', i.now)
    return { action: { type: 'refresh' }, reason: `is behind ${i.facts.baseBranch}` }
  }
  if (last.status === 'stopped') return block(last.detail, last.retryAt)
  return last.status === 'not_rebased' && isStuckWithoutRebase(i) ? block(last.detail) : null
}

// What there is to do on the branch. null: nothing.
const workOnBranch = (i: DecideInput): string | null => {
  if (hasConflict(i)) return `for conflicts with ${i.facts.baseBranch}`
  const [change] = changesToMake(i)
  if (change !== undefined) return `for a change by ${change.author.login}`
  const [comment] = openBotComments(i.facts, i.known)
  if (comment !== undefined) return `for a comment by ${comment.author.login}`
  return hasFailedCheck(i) ? 'for a failed check' : null
}

// Row 14
export const branchWork: AgentRow = (c) => {
  const { facts } = c.i
  // A change could be for a thread that is resolved. The gate stops the PR.
  if (!facts.threads.ok) return null
  const what = workOnBranch(c.i)
  if (what === null) return null
  // The work of an agent would be lost.
  return facts.canPush ? needsAgent(c, what) : block(`needs a commit ${what}, but its branch cannot be pushed to`)
}
