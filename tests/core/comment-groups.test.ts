import { describe, expect, test } from 'vitest'
import { checkedReadings, groupFor, readCommentsJobs, type Answered } from '../../src/core/comment-groups.js'
import type { Comment, PrFacts } from '../../src/core/facts.js'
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
  const URL = 'https://forge.example/a/app/pull/7'
  const checked = (...readings: readonly Partial<Answered>[]) =>
    checkedReadings({ asked, earlier: [aComment({ id: 'z' })], outside: [], url: URL }, readings.map((r) => ({ ...aReading({ commentId: 'a', quote: 'wait' }), isOnlyCondition: true, ...r })))
  const HOLD = [{ commentId: 'a', version: 'v1', kind: 'hold', quote: 'Please wait for #12 first.', settles: [], waitsForPr: null, isOnlyCondition: false }]
  test('one that fits is kept', () => {
    const reading = { kind: 'hold', quote: 'wait for #12', settles: ['z'], waitsForPr: 12 } as const
    expect(checked(reading)).toEqual([{ ...aReading({ commentId: 'a', ...reading }), isOnlyCondition: true }])
  })
  test('no reading, a quote that is not there, or two readings count as a hold', () => {
    expect(checked()).toEqual(HOLD)
    expect(checked({ kind: 'none', quote: 'go ahead' })).toEqual(HOLD)
    expect(checked({ kind: 'none', quote: ' ' })).toEqual(HOLD)
    expect(checked({ kind: 'none' }, { kind: 'hold' })).toEqual(HOLD)
  })
  test('readings of other comments are ignored', () =>
    expect(checked({}, { commentId: 'b', kind: 'none' }, { commentId: 'z', kind: 'none' })).toEqual([{ ...aReading({ commentId: 'a', quote: 'wait' }), isOnlyCondition: true }]))
  test('the version is that of the comment that was shown', () => expect(checked({ version: 'v9' })).toMatchObject([{ version: 'v1' }]))
  test('it can only settle what was shown, and only wait for a PR that the comment names', () => {
    expect(checked({ settles: ['z', 'unknown', 'a'] })).toMatchObject([{ settles: ['z'] }])
    expect([1, 2, 123].map((waitsForPr) => checked({ waitsForPr })[0]?.waitsForPr)).toEqual([null, null, null])
  })
  const waits = (body: string, isOnlyCondition = true) =>
    checkedReadings(
      { asked: [aComment({ id: 'a', body })], earlier: [], outside: [], url: URL },
      [{ ...aReading({ commentId: 'a', kind: 'hold', quote: body, waitsForPr: 12 }), isOnlyCondition }],
    )[0]?.waitsForPr
  test.each([
    'after #12', '#12', '(#12)', 'wait for **#12**.', 'after https://forge.example/a/app/pull/12', 'see [#12](https://forge.example/a/app/pull/12/files)', '#12, really #12!',
    'https://forge.example/A/App/pull/12#issuecomment-99',
  ])('it can wait for a PR of this repo: %s', (body) => expect(waits(body)).toBe(12))
  test.each([
    'after acme/api#12', 'after api#12', 'after https://forge.example/acme/api/pull/12', 'after https://forge.example/a/app/pull/123', 'after 12 hours', 'after #120',
    'wait for #12 and #13', 'after #12 and acme/api#13', 'after #12 and acme/api#12', 'after #12 and https://forge.example/acme/api/pull/3', 'after #12 and PROJ-13',
    'after #12 and acme/api/pull/13', 'after #12 and https://status.example/',
  ])('it waits until a person ends it if the comment is not only about one PR of this repo: %s', (body) => expect(waits(body)).toBeNull())
  test('it waits on if the agent saw another condition', () => expect(waits('wait until #12 is merged and the migration has run', false)).toBeNull())
  test('a long comment takes no time', () => {
    const start = performance.now()
    for (const part of ['#1', 'A', 'https://', '/1', 'a/b#', ' #']) waits(part.repeat(65_536 / part.length))
    expect(performance.now() - start).toBeLessThan(1000)
  })
  test('a long comment that counts as a hold is quoted in short', () => {
    const [hold] = checkedReadings({ asked: [aComment({ body: 'x'.repeat(5000) })], earlier: [], outside: [], url: URL }, [])
    expect(hold?.quote.length).toBeLessThan(400)
  })
})
