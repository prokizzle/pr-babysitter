// A PR that is in the forge's merge queue, and the review of a bot that says something only in its text.
import { describe, expect, test } from 'vitest'
import type { PrFacts, Reading } from '../../src/core/facts.js'
import { on, type Situation } from '../fakes/decide.js'
import { aComment, aReading, aReview, aThread, bot, HEAD, NOW, OLD_HEAD, read } from '../fakes/facts.js'

const DISARM = { type: 'forge', action: { type: 'disarm' } }
const QUEUED: Partial<PrFacts> = { armed: true, autoMerge: null }
const SETTINGS = [{}, { mergeWhen: 'anytime' }, { merge: 'admin' }] as const

const saying = (kind: Reading['kind']) => ({
  facts: { comments: read([aComment()]) }, history: { readings: [aReading({ kind })] },
})
const queued = (s: Situation, queuedHead: string | null): Situation => ({
  ...s, facts: { ...QUEUED, ...s.facts }, history: { ...s.history, queuedHead },
})

describe('a PR in the merge queue', () => {
  const requests: readonly (readonly [string, Situation])[] = [
    ['requests changes', { facts: { reviews: read([aReview({ vote: 'changes_requested' })]) } }],
    ['opens a thread', {
      facts: { threads: read([aThread()]), comments: read([aComment({ id: 'inline-1', threadId: 'thread-1' })]) },
      history: { readings: [aReading({ commentId: 'inline-1', kind: 'change' })] },
    }],
    ['asks for a change outside a thread', saying('change')],
  ]
  test.each(requests)('that the program put there leaves it when a person %s', (_, s) => {
    for (const settings of SETTINGS)
      expect(on(queued({ ...s, settings }, HEAD))).toMatchObject({ row: 3, action: DISARM })
  })
  test.each(requests)('that a person put there stays when a person %s', (_, s) => {
    expect(on(queued(s, null)).action).not.toMatchObject(DISARM)
    expect(on(queued(s, OLD_HEAD)).action).not.toMatchObject(DISARM)
  })
  test('leaves it for a hold, whoever put it there', () => {
    for (const head of [null, OLD_HEAD, HEAD])
      expect(on(queued(saying('hold'), head))).toMatchObject({ row: 3, action: DISARM })
  })
  test('stays there under every setting that merges, and leaves it when the owner no longer wants the merge', () => {
    for (const settings of SETTINGS) expect(on(queued({ settings }, HEAD))).toMatchObject({ row: 22 })
    expect(on(queued({ settings: { merge: 'never' } }, HEAD))).toMatchObject({ row: 3, action: DISARM })
    expect(on(queued({ settings: { merge: 'never' } }, null)).action).not.toMatchObject(DISARM)
  })
  test('that is not in it does not count as queued', () =>
    expect(on({ ...saying('change'), history: { ...saying('change').history, queuedHead: HEAD } })).toMatchObject({ row: 14 }))
})

describe("a bot's review that asks for changes only in its text", () => {
  const review = aReview({ id: 'review-5', author: bot('lint'), vote: 'changes_requested' })
  const facts = { reviews: read([review]), comments: read([aComment({ id: 'review-5', author: bot('lint') })]) }
  const dismiss = { type: 'forge', action: { type: 'dismiss_bot_review', reviewId: 'review-5', sha: HEAD } }

  test('is work first, and is dismissed after it was handled', () => {
    expect(on({ facts })).toMatchObject({ row: 14, action: { type: 'block' } })
    expect(on({ facts, history: { handled: new Map([['review-5', 'v1']]) } })).toMatchObject({ row: 16, action: dismiss })
    expect(on({ facts, history: { handled: new Map([['review-5', 'v0']]) } })).toMatchObject({ row: 14 })
  })
  test('is not dismissed unread when no agent may start', () =>
    expect(on({ facts, rest: { jobs: { allowed: false, retryAt: NOW } } })).toMatchObject({ row: 18 }))
  test('does not keep the review of another bot', () => {
    const other = { ...review, id: 'review-6', author: bot('style') }
    const both = { ...facts, reviews: read([review, other]) }
    expect(on({ facts: both, rest: { jobs: { allowed: false, retryAt: NOW } } }))
      .toMatchObject({ row: 16, action: { action: { reviewId: 'review-6' } } })
  })
})
