// A failed read must never look like "nothing there", and no row may act on what stands in for it.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { actionOn, on, type Situation } from '../fakes/decide.js'
import {
  aComment, aReading, aReview, aThread, bot, HEAD, MINUTE, NOW, read, unreadable, writer,
} from '../fakes/facts.js'

const armedAt = NOW - 30 * MINUTE
const ARMED: Partial<PrFacts> = { armed: true, autoMerge: { at: armedAt, by: writer('owner') } }
const OURS: Situation = { history: { ourArmings: new Set([armedAt]) }, settings: { mergeWhen: 'anytime' } }
const BOT_REVIEW: Partial<PrFacts> = {
  reviews: read([aReview({ author: bot('lint'), vote: 'changes_requested' })]),
}
const DEPENDENCY: Partial<PrFacts> = {
  author: bot('updates'),
  pushes: read([{ by: bot('updates'), sha: HEAD }]),
  dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to: '4.2.0' }] }),
}

describe('failed reads', () => {
  const READS = ['pushes', 'checks', 'reviews', 'threads', 'comments', 'requested', 'files', 'dependencyUpdate'] as const
  const soon = {
    type: 'none', outcome: 'blocked', waitsFor: expect.stringContaining('could not read'), retryAt: NOW + MINUTE,
  }

  test.each(READS)('without the %s nothing is done, and it looks again after a minute', (name) => {
    expect(actionOn({ facts: { [name]: unreadable() } })).toEqual(soon)
    expect(actionOn({ facts: { [name]: unreadable() }, ...OURS, rest: { jobs: { allowed: false, retryAt: null } } })).toEqual(soon)
  })
  test.each(READS)('without the %s auto-merge stays on', (name) =>
    expect(actionOn({ facts: { ...ARMED, [name]: unreadable() }, ...OURS })).toEqual(soon))

  const row19 = (s: Situation) => expect(on(s)).toMatchObject({ row: 19, action: soon })
  test('row 3 passes over them', () => row19({ facts: { ...ARMED, comments: unreadable() } }))
  test('row 8 passes over them', () => row19({ facts: { comments: unreadable() } }))
  test('row 12 passes over them', () => {
    const facts = { ...DEPENDENCY, reviews: read([aReview()]) }
    row19({ facts: { ...facts, dependencyUpdate: unreadable() } })
    row19({ facts: { ...facts, pushes: unreadable() } })
    row19({ facts: { comments: unreadable() } })
  })
  test('row 14 starts no change while threads are unknown', () => {
    // The thread of this comment could be resolved.
    const inThread = { id: 'inline-1', threadId: null }
    const history = { readings: [aReading({ commentId: 'inline-1', kind: 'change' })] }
    row19({ facts: { threads: unreadable(), comments: read([aComment(inThread)]) }, history })
    row19({ facts: { threads: unreadable(), comments: read([aComment({ ...inThread, author: bot('lint') })]) } })
    row19({ facts: { threads: unreadable(), mergeable: 'no' } })
    row19({ facts: { threads: unreadable(), failed: 1 } })
  })
  test('row 15 passes over them', () =>
    row19({ facts: { threads: read([aThread()]), comments: unreadable() } }))
  test('row 16 passes over them', () => {
    row19({ facts: { reviews: unreadable() } })
    row19({ facts: { ...BOT_REVIEW, threads: unreadable() } })
    row19({ facts: { ...BOT_REVIEW, comments: unreadable() } })
  })
})
