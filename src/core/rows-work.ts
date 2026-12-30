// Rows 8 to 14 and 17 of the table in decide.ts: what is left to do before the PR can merge.
import {
  block,
  failureOf,
  needsAgent,
  wait,
  waitForAgent,
  waitForPerson,
  type AgentRow,
  type DecideInput,
  type Row,
} from './decision.js'
import { assessedIrreversible } from './gate-input.js'
import { touchesRiskyPlace } from './irreversible.js'
import { openBotComments } from './people.js'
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

// Row 9
export const openQuestion: Row = ({ i: { history } }) => {
  const question = history.questions.find((q) => q.state === 'open')
  return question === undefined ? null : waitForPerson(`the owner to answer question ${question.id}`)
}

// Row 10. Rows 5 and 6 took pushed and dropped work. Nothing below may run while work is unpushed.
export const unpushedWork: Row = (c) => {
  if (c.i.history.work === null) return null
  const next = needsAgent(c, 'to finish its work')
  return 'passedOver' in next ? waitForAgent(next) : next
}

// Row 11
export const activeHardCall: AgentRow = (c) => {
  const call = c.i.history.hardCalls.find((h) => h.state !== 'applied' && h.state !== 'closed')
  return call === undefined ? null : needsAgent(c, `for a hard call: ${call.situation}`)
}

// Row 12. After row 7, a missing permission can only be the one for a major update.
// Stage B: first a block if the owner rejected a question.
export const newHardCall: AgentRow = (c) => {
  const failure = failureOf(c, 'dependency_approval') ?? failureOf(c, 'question')
  if (failure !== undefined) return needsAgent(c, `for a hard call: ${failure.detail}`)
  const { supersededBy } = c.i.facts
  return supersededBy === null
    ? null
    : needsAgent(c, `for a hard call: #${supersededBy} replaces this PR`)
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

const needsAssessment = ({ facts, settings, history, allowedIrreversible }: DecideInput): boolean =>
  settings.alwaysStop.irreversible_change &&
  !allowedIrreversible &&
  facts.files.ok &&
  touchesRiskyPlace(facts.files.value) &&
  assessedIrreversible(facts, history) === null

// Row 17. The owner is asked last, so that later fixes do not make the program ask again.
export const irreversibleChange: AgentRow = (c) => {
  const isLast = c.passedOver === null && c.gate.every((g) => g.code === 'irreversible')
  if (!isLast) return null
  const [failure] = c.gate
  if (failure !== undefined) return needsAgent(c, `because the PR ${failure.detail}`)
  return needsAssessment(c.i) ? needsAgent(c, 'to see whether a change can be undone') : null
}
