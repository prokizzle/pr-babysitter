import { describe, expect, test } from 'vitest'
import type { PrFacts, Review } from '../../src/core/facts.js'
import { trust } from '../../src/core/trust.js'
import { aPr, aReview, bot, HEAD, NOW, OLD_HEAD, read, stranger, unreadable, writer } from '../fakes/facts.js'

const NONE: ReadonlySet<string> = new Set()
type Rule = Parameters<typeof trust>[1]
const RULES: readonly Rule[] = ['minor', 'all', 'approve']
const trusted = (facts: Partial<PrFacts>, rule: Rule = 'minor', ourPushes = NONE) =>
  trust(aPr(facts), rule, ourPushes).trusted

test('a same-repo PR by an author with write access is trusted', () =>
  expect(trust(aPr(), 'approve', NONE)).toEqual({ trusted: true }))

test('the answer says what is needed', () =>
  expect(trust(aPr({ fromFork: true }), 'minor', NONE)).toEqual({
    trusted: false,
    needs: `an approval of ${HEAD} by a person with write access`,
  }))

describe.each<[string, Partial<PrFacts>]>([
  ['a fork', { fromFork: true }],
  ['an author without write access', { author: stranger('sam') }],
])('%s', (_, facts) => {
  const approve = aReview()
  test.each<[string, readonly Review[], boolean]>([
    ['no review', [], false],
    ['an approval of the current commit', [approve], true],
    ['an approval of an older commit', [aReview({ sha: OLD_HEAD })], false],
    ['an approval by a stranger', [aReview({ author: stranger('zoe') })], false],
    ['an approval by a bot', [aReview({ author: { ...bot('lint'), canWrite: true } })], false],
    ['a comment-only review', [aReview({ vote: 'commented' })], false],
    ['an approval, then a comment-only review', [approve, aReview({ vote: 'commented', at: NOW })], true],
    ['an approval that was taken back', [approve, aReview({ vote: 'changes_requested', at: NOW })], false],
  ])('%s', (_, reviews, expected) => expect(trusted({ ...facts, reviews: read(reviews) })).toBe(expected))

  test('unreadable reviews', () => {
    const answer = trust(aPr({ ...facts, reviews: unreadable('timed out') }), 'all', NONE)
    expect(answer).toEqual({
      trusted: false,
      needs: `an approval of ${HEAD} by a person with write access (could not read the reviews: timed out)`,
    })
  })
})

describe('a dependency update', () => {
  const update: Partial<PrFacts> = {
    author: bot('updates'),
    pushes: read([{ by: bot('updates'), sha: HEAD }]),
    dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to: '4.2.0' }] }),
  }
  const pushedBy = (...by: readonly PrFacts['author'][]): Partial<PrFacts> => ({
    ...update,
    pushes: read([...by.map((b, i) => ({ by: b, sha: `push-${i}` })), { by: bot('updates'), sha: HEAD }]),
  })

  test('is trusted without an approval under minor and all, not under approve', () =>
    expect(RULES.map((rule) => trusted(update, rule))).toEqual([true, true, false]))
  test('needs an approval of the current commit under approve', () => {
    expect(trusted({ ...update, reviews: read([aReview()]) }, 'approve')).toBe(true)
    expect(trusted({ ...update, reviews: read([aReview({ sha: OLD_HEAD })]) }, 'approve')).toBe(false)
  })
  test('stays an update when a bot or the program pushed to it', () => {
    expect(trusted(pushedBy(bot('other')), 'approve')).toBe(false)
    expect(trusted(pushedBy(writer('owner')), 'approve', new Set(['push-0']))).toBe(false)
    expect(trusted(pushedBy(stranger('sam')), 'minor', new Set(['push-0']))).toBe(true)
  })
  test('follows the rules of every other person who pushed to it', () => {
    expect(RULES.map((rule) => trusted(pushedBy(writer('wim')), rule))).toEqual([true, true, true])
    expect(RULES.map((rule) => trusted(pushedBy(stranger('sam')), rule))).toEqual([false, false, false])
    expect(trusted(pushedBy(writer('wim'), stranger('sam')))).toBe(false)
  })
  test('from a fork is never trusted without an approval', () =>
    expect(RULES.map((rule) => trusted({ ...update, fromFork: true }, rule))).toEqual([false, false, false]))
  test('needs an approval when it is unknown who pushed', () => {
    const facts = { ...update, pushes: unreadable() }
    expect(RULES.map((rule) => trusted(facts, rule))).toEqual([false, false, false])
    expect(trusted({ ...facts, reviews: read([aReview()]) })).toBe(true)
  })
  test('that could not be read needs an approval, also when its author can write', () =>
    expect(RULES.map((rule) => trusted({ dependencyUpdate: unreadable() }, rule))).toEqual([false, false, false]))
})

test('unreadable pushes do not matter when the author’s own access decides', () =>
  expect(trusted({ pushes: unreadable() })).toBe(true))
