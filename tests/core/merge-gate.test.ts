import { describe, expect, test } from 'vitest'
import type { PrFacts, Reading } from '../../src/core/facts.js'
import { mergeGate, type GateCode, type GateFailure, type GateInput } from '../../src/core/merge-gate.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'
import {
  aComment,
  aGateInput,
  aKnown,
  aPr,
  aProfile,
  aReading,
  aReview,
  aThread,
  bot,
  MINUTE,
  NOW,
  OLD_HEAD,
  read,
  someSettings,
  stranger,
  unreadable,
  writer,
} from '../fakes/facts.js'

const gate = (facts: Partial<PrFacts> = {}, over: Partial<GateInput> = {}) =>
  mergeGate(aGateInput({ facts: aPr(facts), ...over }))
const codes = (failures: readonly GateFailure[]) => failures.map((f) => f.code)
const withSettings = (over: Partial<RepoSettings>) => ({ settings: someSettings(over) })
const withoutStop = (item: keyof RepoSettings['alwaysStop']) =>
  withSettings({ alwaysStop: { ...someSettings().alwaysStop, [item]: false } })

const comments = read([aComment()])
const saying = (kind: Reading['kind']) => ({ known: aKnown({ readings: [aReading({ kind })] }) })
const NO_CHECKS: Partial<PrFacts> = { total: 0, checks: read([]) }
const NO_CI = { profile: aProfile({ runsChecksOnPrs: false, recentPrsHadChecks: false }) }
const update = (to: string): Partial<PrFacts> => ({
  author: bot('updates'),
  pushes: read([{ by: bot('updates'), sha: aPr().headSha }]),
  dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to }] }),
})
const check = (state: 'failed' | 'pending') =>
  read([{ name: 'lint', state, runId: '1', attempt: 1, link: null }])
const block = (author = writer('rita')) => read([aReview({ author, vote: 'changes_requested' })])
const request = { name: 'rita', kind: 'person', members: [], at: NOW - MINUTE } as const

test('the default PR may merge', () => expect(gate()).toEqual([]))

describe('one failure for one change', () => {
  test.each<[GateCode, GateFailure['waitsFor'], Partial<PrFacts>, Partial<GateInput>?]>([
    ['not_open', 'person', { state: 'closed' }],
    ['not_open', 'person', { state: 'merged' }],
    ['draft', 'person', { draft: true }],
    ['conflict', 'program', { mergeable: 'no' }],
    ['checks_pending', 'checks', { pending: 1 }],
    ['checks_pending', 'checks', { checks: check('pending') }],
    ['checks_failed', 'program', { failed: 1 }],
    ['checks_failed', 'program', { checks: check('failed') }],
    ['no_checks_yet', 'checks', NO_CHECKS],
    ['unresolved_threads', 'person', { threads: read([aThread(), aThread({ resolved: true })]) }],
    ['unread_comments', 'program', { comments }],
    ['hold', 'person', { comments }, saying('hold')],
    ['question', 'owner', { comments }, saying('question')],
    ['changes_requested', 'person', { reviews: block() }],
    ['changes_requested', 'person', { reviewDecision: 'changes_requested' }],
    ['bot_changes_requested', 'program', { reviews: block(bot('lint')) }],
    ['reviewer_pending', 'person', { requested: read([request]) }],
    ['waits_for_pr', 'pr', { basePr: { number: 5, isOpen: true } }],
    ['dead_base', 'person', { basePr: { number: 5, isOpen: false } }],
    ['needs_trust', 'person', { fromFork: true }],
    ['needs_trust', 'person', { author: stranger('sam') }],
    ['dependency_approval', 'person', update('4.2.0'), withSettings({ dependencyUpdates: 'approve' })],
    ['dependency_approval', 'owner', update('5.0.0')],
    ['irreversible', 'owner', {}, { irreversible: true }],
  ])('%s, waits for %s', (code, waitsFor, facts, over) =>
    expect(gate(facts, over)).toMatchObject([{ code, waitsFor }]))

  test('details name what is wrong', () => {
    const detail = (facts: Partial<PrFacts>, over?: Partial<GateInput>) => gate(facts, over).map((f) => f.detail)
    expect(detail({ comments }, saying('hold'))).toEqual(['rita asked to wait: "text"'])
    expect(detail({ basePr: { number: 5, isOpen: true } })).toEqual(['waits for #5'])
    expect(detail({ checks: check('failed') })).toEqual(['failed: lint'])
    expect(detail({ failed: 2 })).toEqual(['failed: 2 checks'])
    expect(detail({ threads: read([aThread(), aThread({ id: 'thread-2' })]) })).toEqual(['2 unresolved threads'])
  })
})

test('all failures are returned, not only the first', () => {
  const facts: Partial<PrFacts> = { draft: true, failed: 1, pending: 1, comments, threads: read([aThread()]) }
  expect(codes(gate(facts, saying('hold')))).toEqual([
    'draft',
    'checks_failed',
    'checks_pending',
    'unresolved_threads',
    'hold',
  ])
})

describe('what is not known is tried again after a minute', () => {
  const again = { waitsFor: 'time', retryAt: NOW + MINUTE }
  test('mergeable', () =>
    expect(gate({ mergeable: 'unknown' })).toMatchObject([{ code: 'mergeable_unknown', ...again }]))

  const READS = [
    'pushes', 'checks', 'reviews', 'threads', 'comments', 'requested', 'files', 'dependencyUpdate',
  ] as const
  test.each(READS)('a failed read of %s is reported once, with nothing made up', (name) => {
    const failures = gate({ [name]: unreadable('timed out') })
    expect(failures).toMatchObject([{ code: 'unreadable', ...again }])
    expect(failures[0]?.detail).toContain('timed out')
  })
  test('each failed read is named, next to failures that are known', () => {
    const failures = gate({ comments: unreadable(), reviews: unreadable(), pending: 1 })
    expect(codes(failures)).toEqual(['unreadable', 'unreadable', 'checks_pending'])
  })
  test('counts still count when the list of checks failed to load', () =>
    expect(codes(gate({ checks: unreadable(), failed: 1 }))).toEqual(['unreadable', 'checks_failed']))
  test('a request is not reported as unanswered when the reviews could not be read', () =>
    expect(codes(gate({ reviews: unreadable(), requested: read([request]) }))).toEqual(['unreadable']))
  test('a review bot is not reported as late when the reviews could not be read', () => {
    const over = { profile: aProfile({ reviewBots: ['lint'] }) }
    expect(codes(gate({ reviews: unreadable(), lastPushAt: NOW - 15 * MINUTE }, over))).toEqual(['unreadable'])
  })
})

describe('settling', () => {
  const settling = (minutes: number) => ({ code: 'settling', waitsFor: 'time', retryAt: NOW + minutes * MINUTE })
  test('after the last push', () => {
    expect(gate({ lastPushAt: NOW - 4 * MINUTE })).toMatchObject([settling(6)])
    expect(gate({ lastPushAt: NOW - 10 * MINUTE + 1 })).toHaveLength(1)
    expect(gate({ lastPushAt: NOW - 10 * MINUTE })).toEqual([])
  })
  test('after it was opened or left draft', () => {
    expect(gate({ readySince: NOW - 4 * MINUTE })).toMatchObject([settling(6)])
    expect(gate({ readySince: NOW - 10 * MINUTE })).toEqual([])
  })
  test('the later of the two counts', () =>
    expect(gate({ readySince: NOW - 4 * MINUTE, lastPushAt: NOW - 9 * MINUTE })).toMatchObject([settling(6)]))
  test('without a push time, since the head was first seen', () => {
    expect(gate({ lastPushAt: null }, { headSeenAt: NOW - 4 * MINUTE })).toMatchObject([settling(6)])
    expect(gate({ lastPushAt: null }, { headSeenAt: NOW - 10 * MINUTE })).toEqual([])
    expect(gate({}, { headSeenAt: NOW })).toEqual([])
  })
  test('a push time in the future has not settled', () =>
    expect(codes(gate({ lastPushAt: NOW + MINUTE }))).toEqual(['settling']))
  test('the time is a setting', () =>
    expect(gate({ lastPushAt: NOW - 4 * MINUTE }, withSettings({ settleMinutes: 4 }))).toEqual([]))
})

describe('review bots', () => {
  const lastPushAt = NOW - 15 * MINUTE
  const usual = { profile: aProfile({ reviewBots: ['lint'] }) }
  const requested = read([{ ...request, name: 'lint', kind: 'bot' } as const])
  const pending = { code: 'bot_review_pending', waitsFor: 'time', retryAt: NOW + 15 * MINUTE }

  test('one that usually reviews, or was asked to, is waited for', () => {
    expect(gate({ lastPushAt }, usual)).toMatchObject([pending])
    expect(gate({ lastPushAt, requested })).toMatchObject([pending])
    expect(gate({ lastPushAt, requested }, usual)).toMatchObject([{ ...pending, detail: 'waits for a review by lint' }])
  })
  test('until 30 minutes after the last push', () => {
    expect(gate({ lastPushAt: NOW - 30 * MINUTE + 1 }, usual)).toHaveLength(1)
    expect(gate({ lastPushAt: NOW - 30 * MINUTE }, usual)).toEqual([])
    expect(gate({ lastPushAt: null }, { ...usual, headSeenAt: lastPushAt })).toMatchObject([pending])
    expect(gate({ lastPushAt }, { ...usual, ...withSettings({ botReviewWaitMinutes: 15 }) })).toEqual([])
  })
  test('leaving draft does not start the wait again', () =>
    expect(gate({ lastPushAt: NOW - 30 * MINUTE, readySince: NOW - 10 * MINUTE }, usual)).toEqual([]))
  test.each(['approved', 'commented'] as const)('a review of this commit with the vote %s ends it', (vote) =>
    expect(gate({ lastPushAt, reviews: read([aReview({ author: bot('lint'), vote })]) }, usual)).toEqual([]))
  test('a request for changes ends the wait, not the block', () =>
    expect(codes(gate({ lastPushAt, reviews: block(bot('lint')) }, usual))).toEqual(['bot_changes_requested']))
  test.each([
    ['of an older commit', aReview({ author: bot('lint'), sha: OLD_HEAD })],
    ['by another bot', aReview({ author: bot('other') })],
  ])('a review %s does not', (_, review) =>
    expect(gate({ lastPushAt, reviews: read([review]) }, usual)).toMatchObject([pending]))
})

describe('zero checks', () => {
  test('pass only when nothing says that the repo has checks', () => {
    expect(gate(NO_CHECKS, NO_CI)).toEqual([])
    for (const flag of ['runsChecksOnPrs', 'recentPrsHadChecks'])
      expect(codes(gate(NO_CHECKS, { profile: { ...NO_CI.profile, [flag]: true } }))).toEqual(['no_checks_yet'])
  })
  test('pass only after settling', () => {
    const early = gate({ ...NO_CHECKS, lastPushAt: NOW - 4 * MINUTE }, NO_CI)
    expect(early.find((f) => f.code === 'no_checks_yet')).toMatchObject({ retryAt: NOW + 6 * MINUTE })
    expect(codes(early)).toContain('settling')
  })
  test('count and list that disagree do not pass', () => {
    expect(codes(gate({ total: 0 }, NO_CI))).toEqual(['no_checks_yet'])
    expect(codes(gate({ checks: read([]) }, NO_CI))).toEqual(['no_checks_yet'])
  })
  test('are looked at again an hour after the push, although nothing changes', () => {
    const retryAt = (lastPushAt: number) => gate({ ...NO_CHECKS, lastPushAt })[0]?.retryAt
    expect(retryAt(NOW - 20 * MINUTE)).toBe(NOW + 40 * MINUTE)
    expect(retryAt(NOW - 60 * MINUTE)).toBeNull()
  })
})

describe('dependency updates', () => {
  const rule = (dependencyUpdates: RepoSettings['dependencyUpdates']) => withSettings({ dependencyUpdates })
  const reviews = read([aReview()])
  test('minor: small updates pass, large ones need permission', () => {
    expect(gate(update('4.2.0'))).toEqual([])
    expect(codes(gate(update('5.0.0')))).toEqual(['dependency_approval'])
    expect(gate(update('5.0.0'), { allowedMajorUpdate: true })).toEqual([])
  })
  test('all: large ones pass too', () => expect(gate(update('5.0.0'), rule('all'))).toEqual([]))
  test('approve: every one needs an approval, which permission does not replace', () => {
    expect(codes(gate(update('5.0.0'), { ...rule('approve'), allowedMajorUpdate: true }))).toEqual(['dependency_approval'])
    expect(gate({ ...update('5.0.0'), reviews }, rule('approve'))).toEqual([])
  })
  test('from a fork it needs trust', () =>
    expect(codes(gate({ ...update('4.2.0'), fromFork: true }))).toEqual(['needs_trust']))
})

describe('settings', () => {
  const stopped: Partial<PrFacts> = { comments, reviews: block(), requested: read([{ ...request, name: 'wim' }]) }
  const all = ['hold', 'changes_requested', 'reviewer_pending']
  test('each one removes only its own failure', () => {
    const left = (over: Partial<GateInput>) => codes(gate(stopped, { ...saying('hold'), ...over }))
    expect(left({})).toEqual(all)
    expect(left(withoutStop('human_hold'))).toEqual(['changes_requested', 'reviewer_pending'])
    expect(left(withoutStop('human_changes_requested'))).toEqual(['hold', 'reviewer_pending'])
    expect(left(withSettings({ waitForReviewers: false }))).toEqual(['hold', 'changes_requested'])
  })
  test('a request for changes that only the summary shows can be turned off too', () =>
    expect(gate({ reviewDecision: 'changes_requested' }, withoutStop('human_changes_requested'))).toEqual([]))
  test('a request for changes by a bot explains the summary', () =>
    expect(codes(gate({ reviewDecision: 'changes_requested', reviews: block(bot('lint')) }))).toEqual(['bot_changes_requested']))
  test('an irreversible change passes when allowed or turned off', () => {
    expect(gate({}, { irreversible: true, allowedIrreversible: true })).toEqual([])
    expect(gate({}, { irreversible: true, ...withoutStop('irreversible_change') })).toEqual([])
  })
  test('a required approval is not a failure', () => expect(gate({ reviewDecision: 'required' })).toEqual([]))
  test('admin changes nothing', () => {
    const admin = withSettings({ merge: 'admin' })
    expect(gate({}, admin)).toEqual([])
    expect(codes(gate(stopped, { ...saying('hold'), ...admin }))).toEqual(all)
    expect(codes(gate({ fromFork: true }, admin))).toEqual(['needs_trust'])
    expect(gate({ fromFork: true, reviews: read([aReview()]) }, admin)).toEqual([])
  })
})
