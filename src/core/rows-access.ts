// Rows 1 to 7 of the table in decide.ts: whether the program may do anything with this PR now.
import {
  discard,
  failureOf,
  forge,
  PERSON_RETRY_AFTER,
  wait,
  waitForPerson,
  type DecideInput,
  type Row,
} from './decision.js'
import type { GateCode } from './merge-gate.js'
import { openDecision } from './rows-calls.js'
import { signature } from './skip-gate.js'
import { trust } from './trust.js'
import { changesToMake } from './work.js'

// Row 1
export const notOpen: Row = ({ i }) =>
  i.facts.state === 'open' ? null : discard(`the PR is ${i.facts.state}`)

// Row 2
export const pausedOrDraft: Row = ({ i }) => {
  if (i.paused) return wait('the owner to resume', null, null)
  return i.facts.draft ? wait('the author, because the PR is a draft') : null
}

// With auto-merge on, the forge merges by itself, also while the Mac sleeps. A merge queue changes nothing here.
export const mayBeArmed = ({ settings }: DecideInput): boolean =>
  settings.merge === 'auto' && settings.mergeWhen === 'anytime'
export const isArmed = ({ facts }: DecideInput): boolean => facts.armed || facts.autoMerge !== null
// If nobody knows how our own arming ended, one in the owner's name may be it.
const isArmedByUs = ({ facts: { autoMerge }, known, profile }: DecideInput): boolean =>
  autoMerge !== null &&
  (known.ourArmings.has(autoMerge.at) ||
    (known.armingUnfinished && autoMerge.by.login === profile.viewer))
// Armed without auto-merge is how a PR in a merge queue looks. The profile is not asked, because it only knows
// the queue of the default branch.
export const isQueued = ({ facts }: DecideInput): boolean => facts.armed && facts.autoMerge === null
const isQueuedByUs = (i: DecideInput): boolean => isQueued(i) && i.history.queuedHead === i.facts.headSha
// Adding a PR to the queue is the merge itself, so only an owner who wants no merge takes it out again.
const settingsAllow = (i: DecideInput): boolean =>
  isQueued(i) ? i.settings.merge !== 'never' : mayBeArmed(i)
// The forge waits for the first two by itself. The next row about comments settles the last one.
const FINE_WHILE_ARMED: readonly GateCode[] = [
  'checks_pending',
  'mergeable_unknown',
  'unreadable',
  'unread_comments',
]

// Row 3
export const mustDisarm: Row = (c) => {
  const { i, gate } = c
  if (!isArmed(i)) return null
  const disarm = (why: string) => forge({ type: 'disarm' }, `turns auto-merge off: ${why}`)
  const hold = failureOf(c, 'hold')
  if (hold !== undefined) return disarm(hold.detail)
  if (!isArmedByUs(i) && !isQueuedByUs(i)) return null
  if (!settingsAllow(i)) return disarm('the settings no longer allow it')
  // The gate does not know a request outside a thread, so the forge would merge without the change.
  const [change] = changesToMake(i)
  if (change !== undefined) return disarm(`${change.author.login} asked for a change`)
  const open = openDecision(i)
  if (open !== null) return disarm(open)
  const failure = gate.find((g) => !FINE_WHILE_ARMED.includes(g.code))
  return failure === undefined ? null : disarm(failure.detail)
}

// Row 4
export const jobRunning: Row = ({ i: { history } }) =>
  history.runningJob === null ? null : wait(`the running job ${history.runningJob.kind}`)

// Row 5
export const pushedWork: Row = ({ i: { history } }) =>
  history.work?.state === 'pushed'
    ? {
        action: { type: 'work', workId: history.work.id, step: 'answer' },
        reason: 'the work is pushed, and its comments get their answers',
      }
    : null

// Row 6
export const wrongWorktree: Row = ({ i: { facts, history, watchOnly } }) => {
  const { workspace, work, last } = history
  if (work?.state === 'dropped') return discard('its work was dropped')
  if (workspace === null) return null
  if (workspace.headSha !== facts.headSha) return discard('the PR has a new head')
  if (workspace.baseBranch !== facts.baseBranch) return discard('the PR has a new base branch')
  if (workspace.isSpent) return discard('its worktree is of no use any more')
  const hasChanged = last !== null && last.signature !== signature(facts)
  return watchOnly && hasChanged ? discard('the PR changed, and it is only watched') : null
}

// Row 7
export const notTrusted: Row = (c) => {
  const { facts, settings, known, now } = c.i
  const answer = trust(facts, settings.dependencyUpdates, known.ourPushes)
  if (answer.trusted) return null
  const isKnown = facts.pushes.ok && facts.reviews.ok && facts.dependencyUpdate.ok
  const unread = isKnown ? undefined : failureOf(c, 'unreadable')
  return unread === undefined
    ? waitForPerson(answer.needs, now + PERSON_RETRY_AFTER)
    : wait(unread.detail, unread.retryAt)
}
