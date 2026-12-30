import { describe, expect, test } from 'vitest'
import { checkedReadings, groupFor, readCommentsJobs } from '../../src/core/comment-groups.js'
import type { Comment, PrFacts, Reading } from '../../src/core/facts.js'
import type { Known } from '../../src/core/people.js'
import { aComment, aKnown, aPr, aReading, bot, NOW, read, stranger, unreadable, writer } from '../fakes/facts.js'

const by = (id: string, author: Comment['author'], over: Partial<Comment> = {}) => aComment({ id, author, body: `words of ${author.login}`, ...over })
const COMMENTS = [
  by('a', writer('rita')), by('b', stranger('sam')), by('c', writer('olga')), by('d', stranger('tim')), by('e', stranger('sam')), by('f', bot('lint')),
  by('g', writer('owner'), { markerId: 'ours-1' }),
]
const facts = (comments: readonly Comment[] = COMMENTS): PrFacts => aPr({ comments: read(comments) })
const known = (over: Partial<Known> = {}) => aKnown({ ours: new Set(['ours-1']), ...over })
const idsOf = (input: unknown) => (input as { comments: { id: string }[] }).comments.map((c) => c.id)

describe('comments are read in groups', () => {
  test('one for all people with write access, and one for each other author', () => {
    const jobs = readCommentsJobs(facts(), known())
    expect(jobs.map((j) => idsOf(j.input))).toEqual([['a', 'c'], ['b', 'e'], ['d']])
    expect(jobs[0]).toMatchObject({ kind: 'read_comments', tier: 'cheap', vendor: 'any', attempt: 1, input: { comments: [{ id: 'a', version: 'v1' }, { id: 'c' }] } })
    expect(new Set(jobs.map((j) => j.problem)).size).toBe(3)
  })
  test('only what is unread, and nothing when the comments cannot be read', () => {
    expect(readCommentsJobs(facts(), known({ readings: [aReading({ commentId: 'a' }), aReading({ commentId: 'd' })] })).map((j) => idsOf(j.input))).toEqual([['c'], ['b', 'e']])
    expect(readCommentsJobs(aPr({ comments: unreadable() }), known())).toEqual([])
  })
  test('a second try is another attempt', () => {
    const [job] = readCommentsJobs(facts(), known())
    expect(readCommentsJobs(facts(), known(), new Map([[job?.problem ?? '', 1]]))[0]?.attempt).toBe(2)
  })
})

describe('what a job gets to see', () => {
  const readings = [
    aReading({ commentId: 'a', kind: 'hold', quote: 'wait' }), aReading({ commentId: 'b', kind: 'hold', quote: 'no' }), aReading({ commentId: 'd', kind: 'question', quote: 'why' }),
  ]
  test('its comments, the earlier ones of the same group, and of others only who waits since when', () => {
    const group = groupFor(facts(), known({ readings }), [{ id: 'c', version: 'v1' }])
    expect(group.asked.map((c) => c.id)).toEqual(['c'])
    expect(group.earlier.map((c) => c.id)).toEqual(['a'])
    expect(group.outside).toEqual([
      { id: 'b', author: 'sam', at: NOW - 3_600_000, kind: 'hold' }, { id: 'd', author: 'tim', at: NOW - 3_600_000, kind: 'question' },
    ])
    expect(JSON.stringify(group)).not.toMatch(/words of (sam|tim|lint|owner)/)
  })
  test('for an author without write access, only their own', () => {
    const group = groupFor(facts(), known({ readings }), [{ id: 'e', version: 'v1' }])
    expect(group.earlier.map((c) => c.id)).toEqual(['b'])
    expect(group.outside.map((o) => o.id)).toEqual(['a', 'd'])
  })
  test('a request that mixes groups, or names what is not there, is refused', () => {
    const ask = (...ids: readonly string[]) => () => groupFor(facts(), known(), ids.map((id) => ({ id, version: 'v1' })))
    expect(ask('a', 'b')).toThrow('more than one group')
    expect(ask('b', 'd')).toThrow('more than one group')
    expect(ask('x')).toThrow('no longer there')
    expect(ask()).toThrow('no comment')
    expect(() => groupFor(facts(), known(), [{ id: 'a', version: 'v0' }])).toThrow('no longer there')
    expect(() => groupFor(aPr({ comments: unreadable() }), known(), [{ id: 'a', version: 'v1' }])).toThrow('no longer there')
  })
})

describe('readings are checked against the comment', () => {
  const asked = [aComment({ id: 'a', body: 'Please wait\n  for #12 first.' })]
  const checked = (...readings: readonly Partial<Reading>[]) =>
    checkedReadings({ asked, earlier: [aComment({ id: 'z' })], outside: [] }, readings.map((r) => aReading({ commentId: 'a', quote: 'wait', ...r })))
  const HOLD = [{ commentId: 'a', version: 'v1', kind: 'hold', quote: 'Please wait for #12 first.', settles: [], waitsForPr: null }]
  test('one that fits is kept', () => {
    const reading = { kind: 'hold', quote: 'wait for #12', settles: ['z'], waitsForPr: 12 } as const
    expect(checked(reading)).toEqual([aReading({ commentId: 'a', ...reading })])
  })
  test('no reading, a quote that is not there, or two readings count as a hold', () => {
    expect(checked()).toEqual(HOLD)
    expect(checked({ kind: 'none', quote: 'go ahead' })).toEqual(HOLD)
    expect(checked({ kind: 'none', quote: ' ' })).toEqual(HOLD)
    expect(checked({ kind: 'none' }, { kind: 'hold' })).toEqual(HOLD)
  })
  test('readings of other comments are ignored', () =>
    expect(checked({}, { commentId: 'b', kind: 'none' }, { commentId: 'z', kind: 'none' })).toEqual([aReading({ commentId: 'a', quote: 'wait' })]))
  test('the version is that of the comment that was shown', () => expect(checked({ version: 'v9' })).toMatchObject([{ version: 'v1' }]))
  test('it can only settle what was shown, and only wait for a PR that the comment names', () => {
    expect(checked({ settles: ['z', 'unknown', 'a'] })).toMatchObject([{ settles: ['z'] }])
    expect([1, 2, 123].map((waitsForPr) => checked({ waitsForPr })[0]?.waitsForPr)).toEqual([null, null, null])
  })
  test('a long comment that counts as a hold is quoted in short', () => {
    const [hold] = checkedReadings({ asked: [aComment({ body: 'x'.repeat(5000) })], earlier: [], outside: [] }, [])
    expect(hold?.quote.length).toBeLessThan(400)
  })
})
