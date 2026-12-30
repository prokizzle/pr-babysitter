// Rows 15, 16 and 18 to 23 of the table in decide.ts: the last steps before the merge, and the merge.
import {
  block,
  failureOf,
  forge,
  PERSON_RETRY_AFTER,
  wait,
  waitForAgent,
  waitForOwner,
  waitForPerson,
  type DecideInput,
  type Decision,
  type Row,
} from './decision.js'
import type { GateFailure } from './merge-gate.js'
import { blockingReviews, finishedThreads, openBotComments } from './people.js'
import { isArmed, isQueued, mayBeArmed } from './rows-access.js'

// Row 15
export const finishedThread: Row = ({ i }) => {
  const [thread] = finishedThreads(i.facts, i.known)
  return thread === undefined
    ? null
    : forge({ type: 'resolve', threadId: thread.id }, 'nothing is left to do in this thread')
}

// Row 16. Only after every thread and the text of the review were dealt with, also if row 14 was passed over.
export const botReview: Row = ({ i }) => {
  const { facts } = i
  if (!facts.reviews.ok || !facts.comments.ok || !facts.threads.ok) return null
  if (facts.threads.value.some((t) => !t.resolved)) return null
  const unhandled = new Set(openBotComments(facts, i.known).map((c) => c.id))
  const review = blockingReviews(facts, 'bot').find((r) => !unhandled.has(r.id))
  return review === undefined
    ? null
    : forge(
        { type: 'dismiss_bot_review', reviewId: review.id, sha: facts.headSha },
        `everything that ${review.author.login} asked for is done`,
      )
}

// Row 18. Also stops what the gate does not know, such as a requested change outside a thread.
export const passedOverRow: Row = (c) =>
  c.passedOver === null ? null : waitForAgent(c.passedOver)

const soonestOf = (gate: readonly GateFailure[]) =>
  gate
    .flatMap(({ detail, retryAt }) => (retryAt === null ? [] : [{ detail, retryAt }]))
    .toSorted((a, b) => a.retryAt - b.retryAt)[0]

// Row 19
export const gateFailed: Row = (c) => {
  const { gate, i } = c
  const [first] = gate
  if (first === undefined) return null
  const soonest = soonestOf(gate)
  // The other failures can come from the same gap, so nobody knows yet what the PR waits for.
  const unread = failureOf(c, 'unreadable')
  if (unread !== undefined) return wait(unread.detail, unread.retryAt)
  // The owner wants no answer posted to this question, so a person has to give one.
  const person = gate.find((g) => g.waitsFor === 'person' || g.code === 'question')
  if (person !== undefined)
    return waitForPerson(person.detail, Math.min(i.now + PERSON_RETRY_AFTER, soonest?.retryAt ?? Infinity))
  // Its checks may start only once it has another base.
  const parent = failureOf(c, 'waits_for_pr')
  if (parent !== undefined) return wait(parent.detail, soonest?.retryAt)
  // The gate gives missing checks no time to try again once they are overdue.
  const missing = failureOf(c, 'no_checks_yet')
  if (missing?.retryAt === null) return block(missing.detail, soonest?.retryAt)
  return wait(soonest?.detail ?? first.detail, soonest?.retryAt)
}

// Row 20
export const neverMerges: Row = ({ i }) =>
  i.settings.merge === 'never' ? waitForOwner('the owner to merge it', null, 'merge-ready') : null

// Row 21
export const approvalRequired: Row = ({ i: { settings, facts, now } }) =>
  settings.merge === 'auto' && settings.mergeWhen === 'awake' && facts.reviewDecision === 'required'
    ? waitForPerson('an approval that the repo requires', now + PERSON_RETRY_AFTER)
    : null

// Row 22. Adding a PR to the queue was the merge, whatever the settings.
export const alreadyArmed: Row = ({ i }) =>
  (mayBeArmed(i) && isArmed(i)) || isQueued(i) ? wait('the forge to merge it', null, 'merge-ready') : null

// Row 23
export const merge: Row<Decision> = ({ i: { settings, profile, facts } }) => {
  const how = settings.mergeWhen === 'anytime' ? 'when_allowed' : 'now'
  const method = (['squash', 'rebase'] as const).find((m) => profile.methods.includes(m)) ?? 'merge'
  return forge(
    {
      type: 'merge',
      how: settings.merge === 'admin' ? 'admin' : how,
      method,
      sha: facts.headSha,
    },
    'nothing stops the merge',
  )
}
