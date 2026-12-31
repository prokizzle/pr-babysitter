import { describe, expect, test } from 'vitest'
import type { Comment, PrFacts, Reading } from '../../src/core/facts.js'
import {
  blockingReviews,
  finishedThreads,
  openChanges,
  openHolds,
  openQuestions,
  resolutionKey,
  UNREADABLE,
  unreadComments,
  waitingReviewers,
  type Known,
} from '../../src/core/people.js'
import {
  aComment,
  aKnown,
  aPr,
  aReading,
  aReview,
  aThread,
  bot,
  MINUTE,
  NOW,
  read,
  stranger,
  unreadable,
  writer,
} from '../fakes/facts.js'

const ids = (items: readonly { id: string }[]) => items.map((i) => i.id)
const commentIds = (items: readonly { commentId: string }[]) => items.map((i) => i.commentId)
const withComments = (...comments: readonly Comment[]) => aPr({ comments: read(comments) })

const ASKED_AT = NOW - 60 * MINUTE
// One comment read as `kind`, then a later one that says it settles the first.
const asked = (kind: Reading['kind'], over: Partial<Comment> = {}, reading: Partial<Reading> = {}) => ({
  comment: aComment({ id: 'first', at: ASKED_AT, ...over }),
  reading: aReading({ commentId: 'first', kind, ...reading }),
})
const settledBy = (kind: Reading['kind'], reply: Partial<Comment>, first: Partial<Comment> = {}) => {
  const { comment, reading } = asked(kind, first)
  return {
    f: withComments(comment, aComment({ id: 'reply', at: ASKED_AT + 1, ...reply })),
    k: aKnown({
      ours: new Set(['ours-1']),
      readings: [reading, aReading({ commentId: 'reply', settles: ['first'] })],
    }),
  }
}

test('the default PR has nothing open', () => {
  const [f, k] = [aPr(), aKnown()]
  expect(unreadComments(f, k)).toEqual([])
  expect(openHolds(f, k)).toEqual([])
  expect(openQuestions(f, k)).toEqual([])
  expect(openChanges(f, k)).toEqual({ act: [], listOnly: [] })
  expect(finishedThreads(f, k)).toEqual([])
  expect(blockingReviews(f, 'person')).toEqual([])
  expect(blockingReviews(f, 'bot')).toEqual([])
  expect(waitingReviewers(f)).toEqual([])
})

describe('unread comments', () => {
  const ours = new Set(['ours-1'])
  test.each<[string, Partial<Comment>, number]>([
    ['a person', {}, 1],
    ['the owner, without a marker', { author: writer('owner') }, 1],
    ['a marker that we did not store', { markerId: 'other' }, 1],
    ['a stored marker', { markerId: 'ours-1' }, 0],
    ['a bot', { author: bot('lint') }, 0],
  ])('%s', (_, over, count) =>
    expect(unreadComments(withComments(aComment(over)), aKnown({ ours }))).toHaveLength(count))

  test('a comment is read once, until it is edited', () => {
    const k = aKnown({ readings: [aReading()] })
    expect(unreadComments(withComments(aComment()), k)).toEqual([])
    expect(ids(unreadComments(withComments(aComment({ version: 'v2' })), k))).toEqual(['issue-1'])
  })
})

describe('holds', () => {
  test('names the person, the words and the comment', () => {
    const { comment, reading } = asked('hold', {}, { quote: 'wait for Friday' })
    expect(openHolds(withComments(comment), aKnown({ readings: [reading] }))).toEqual([
      { by: 'rita', quote: 'wait for Friday', commentId: 'first' },
    ])
  })

  test('a reading of a bot comment or of our own is not a hold', () => {
    const k = aKnown({ ours: new Set(['ours-1']), readings: [asked('hold').reading] })
    const authors = [{ author: bot('lint') }, { markerId: 'ours-1' }]
    for (const over of authors)
      expect(openHolds(withComments(asked('hold', over).comment), k)).toEqual([])
  })

  test.each<[string, Partial<Comment>, boolean]>([
    ['the same person', {}, true],
    ['someone with write access', { author: writer('wim') }, true],
    ['a stranger', { author: stranger('sam') }, false],
    ['a bot with write access', { author: { ...bot('lint'), canWrite: true } }, false],
    ['our own comment', { markerId: 'ours-1' }, false],
    ['an earlier comment', { at: ASKED_AT - 1 }, false],
    ['a comment of the same moment', { at: ASKED_AT }, false],
    ['a comment that was edited and not read again', { version: 'v2' }, false],
  ])('a reply that settles it, by %s', (_, reply, settled) => {
    const { f, k } = settledBy('hold', reply)
    expect(openHolds(f, k)).toHaveLength(settled ? 0 : 1)
  })

  test('the same person settles it without write access', () => {
    const author = stranger('sam')
    const { f, k } = settledBy('hold', { author }, { author })
    expect(openHolds(f, k)).toEqual([])
  })

  test('a later comment that does not name it leaves it open', () => {
    const { f, k } = settledBy('hold', {})
    const readings = k.readings.map((r) => ({ ...r, settles: ['another'] }))
    expect(commentIds(openHolds(f, { ...k, readings }))).toEqual(['first'])
  })

  test('words edited after the reply are not settled by it', () => {
    const edited = (at: number) => {
      const version = new Date(at).toISOString()
      const { f, k } = settledBy('hold', { at: ASKED_AT + MINUTE }, { version })
      return openHolds(f, { ...k, readings: k.readings.map((r) => (r.commentId === 'first' ? { ...r, version } : r)) })
    }
    expect(edited(ASKED_AT)).toEqual([])
    expect(edited(ASKED_AT + 2 * MINUTE)).toHaveLength(1)
  })

  test('it ends when the PR it waits for has merged', () => {
    const { comment, reading } = asked('hold', {}, { waitsForPr: 5 })
    const open = (merged: readonly number[]) =>
      openHolds(withComments(comment), aKnown({ readings: [reading], mergedPrs: new Set(merged) }))
    expect(open([])).toHaveLength(1)
    expect(open([6])).toHaveLength(1)
    expect(open([5])).toEqual([])
  })

  const LATER = ASKED_AT + 1
  test.each<[string, PrFacts['autoMerge'], Partial<Known>, boolean]>([
    ['by a person', { at: LATER, by: writer('wim') }, {}, true],
    ['by a person before the hold', { at: ASKED_AT, by: writer('wim') }, {}, false],
    ['by a bot', { at: LATER, by: bot('armer') }, {}, false],
    ['by us', { at: LATER, by: writer('wim') }, { ourArmings: new Set([LATER]) }, false],
    ['while our own arming is unfinished', { at: LATER, by: writer('wim') }, { armingUnfinished: true }, false],
  ])('auto-merge turned on %s', (_, autoMerge, over, settled) => {
    const { comment, reading } = asked('hold')
    const f = { ...withComments(comment), autoMerge }
    expect(openHolds(f, aKnown({ readings: [reading], ...over }))).toHaveLength(settled ? 0 : 1)
  })

  test('a hold edited after a person turned auto-merge on stays open', () => {
    const open = (editedAt: number) => {
      const version = new Date(editedAt).toISOString()
      const { comment, reading } = asked('hold', { version }, { version })
      const f = { ...withComments(comment), autoMerge: { at: ASKED_AT + MINUTE, by: writer('wim') } }
      return openHolds(f, aKnown({ readings: [reading] }))
    }
    expect(open(ASKED_AT)).toEqual([])
    expect(commentIds(open(ASKED_AT + 2 * MINUTE))).toEqual(['first'])
  })
})

describe('questions', () => {
  test('stay open until answered', () => {
    const { comment, reading } = asked('question', {}, { quote: 'which one?' })
    expect(openQuestions(withComments(comment), aKnown({ readings: [reading] }))).toEqual([
      { by: 'rita', quote: 'which one?', commentId: 'first' },
    ])
  })
  test('are settled by the same people as holds', () => {
    const open = (reply: Partial<Comment>) => {
      const { f, k } = settledBy('question', reply)
      return openQuestions(f, k)
    }
    expect(open({ author: writer('wim') })).toEqual([])
    expect(open({ author: stranger('sam') })).toHaveLength(1)
  })
  test('are settled by the program’s stored decision, not by its comment', () => {
    const { f, k } = settledBy('question', { markerId: 'ours-1' })
    expect(openQuestions(f, k)).toHaveLength(1)
    expect(openQuestions(f, { ...k, settledByProgram: new Map([['first', 'v1']]) })).toEqual([])
  })
  test('open again when edited after the program answered', () => {
    const { comment, reading } = asked('question', { version: 'v2' }, { version: 'v2' })
    const open = (answered: string) =>
      openQuestions(
        withComments(comment),
        aKnown({ readings: [reading], settledByProgram: new Map([['first', answered]]) }),
      )
    expect(commentIds(open('v1'))).toEqual(['first'])
    expect(open('v2')).toEqual([])
  })
  test('are not settled by auto-merge', () => {
    const { comment, reading } = asked('question')
    const f = { ...withComments(comment), autoMerge: { at: NOW, by: writer('wim') } }
    expect(openQuestions(f, aKnown({ readings: [reading] }))).toHaveLength(1)
  })
})

describe('requested changes', () => {
  const change = (over: Partial<Comment> = {}, known: Partial<Known> = {}, facts: Partial<PrFacts> = {}) => {
    const { comment, reading } = asked('change', over, over.version ? { version: over.version } : {})
    return openChanges({ ...withComments(comment), ...facts }, aKnown({ readings: [reading], ...known }))
  }

  test('start work for the author and for people with write access only', () => {
    const author = stranger('olga')
    expect(ids(change().act)).toEqual(['first'])
    expect(ids(change({ author }, {}, { author }).act)).toEqual(['first'])
    const other = change({ author: stranger('sam') })
    expect(other.act).toEqual([])
    expect(ids(other.listOnly)).toEqual(['first'])
  })
  test('end when handled, and open again after an edit', () => {
    const handled = new Map([['first', 'v1']])
    expect(change({}, { handled }).act).toEqual([])
    expect(ids(change({ version: 'v2' }, { handled }).act)).toEqual(['first'])
  })
  test('end when a later comment settles them', () => {
    const { f, k } = settledBy('change', {})
    expect(openChanges(f, k)).toEqual({ act: [], listOnly: [] })
  })
  test('end when their thread is resolved', () => {
    const inThread = (resolved: boolean) =>
      change({ threadId: 'thread-1' }, {}, { threads: read([aThread({ resolved, comments: ['first'] })]) })
    expect(inThread(true).act).toEqual([])
    expect(ids(inThread(false).act)).toEqual(['first'])
  })
  test('stay open when the threads could not be read', () =>
    expect(ids(change({ threadId: 'thread-1' }, {}, { threads: unreadable() }).act)).toEqual(['first']))
})

describe('finished threads', () => {
  const finished = (comments: readonly Comment[], known: Partial<Known> = {}, resolved = false) =>
    ids(
      finishedThreads(
        aPr({ comments: read(comments), threads: read([aThread({ resolved, comments: ids(comments) })]) }),
        aKnown(known),
      ),
    )
  const said = (kind: Reading['kind']) => ({ readings: [asked(kind).reading] })
  const first = asked('none').comment

  test('a person’s comment with nothing to do', () => {
    expect(finished([first], said('none'))).toEqual(['thread-1'])
    expect(finished([first], said('none'), true)).toEqual([])
  })
  test.each(['hold', 'question', 'change'] as const)('an open %s keeps it open until handled', (kind) => {
    expect(finished([first], said(kind))).toEqual([])
    expect(finished([first], { ...said(kind), handled: new Map([['first', 'v1']]) })).toEqual(['thread-1'])
  })
  test.each(['hold', 'question', 'change'] as const)('a settled %s does not', (kind) => {
    const readings = [asked(kind).reading, aReading({ commentId: 'reply', settles: ['first'] })]
    expect(finished([first, aComment({ id: 'reply', at: NOW })], { readings })).toEqual(['thread-1'])
  })
  test('a stranger’s request keeps it open', () =>
    expect(finished([aComment({ id: 'first', author: stranger('sam') })], said('change'))).toEqual([]))
  test('an unread comment keeps it open', () => expect(finished([first])).toEqual([]))
  test('a bot comment keeps it open until this version is handled', () => {
    const comment = aComment({ id: 'first', author: bot('lint') })
    expect(finished([comment])).toEqual([])
    expect(finished([comment], { handled: new Map([['first', 'v0']]) })).toEqual([])
    expect(finished([comment], { handled: new Map([['first', 'v1']]) })).toEqual(['thread-1'])
  })
  test('a thread without comments, or with one that was not read, is not finished', () => {
    expect(finished([])).toEqual([])
    const f = aPr({ comments: read([first]), threads: read([aThread({ comments: ['first', 'lost'] })]) })
    expect(finishedThreads(f, aKnown(said('none')))).toEqual([])
  })

  describe('after the program resolved it', () => {
    const thread = aThread({ comments: ['first', 'answer', 'more'] })
    const answer = aComment({ id: 'answer', markerId: 'ours-1', at: ASKED_AT + 1 })
    const facts = (...comments: readonly Comment[]) =>
      aPr({
        comments: read(comments),
        threads: read([{ ...thread, comments: ids(comments) }]),
      })
    const known = (resolvedOnce: readonly string[]) =>
      aKnown({
        ours: new Set(['ours-1']),
        readings: [asked('none').reading, aReading({ commentId: 'more' })],
        resolvedOnce: new Set(resolvedOnce),
      })
    const key = (f: PrFacts, comments: readonly string[]) =>
      resolutionKey({ ...thread, comments }, f, known([]))

    test('a person who reopens it without a comment keeps it open', () => {
      const f = facts(first, answer)
      expect(ids(finishedThreads(f, known([])))).toEqual(['thread-1'])
      expect(finishedThreads(f, known([key(f, ['first', 'answer'])]))).toEqual([])
    })
    test('our own reply does not change the key', () =>
      expect(key(facts(first), ['first'])).toBe(key(facts(first, answer), ['first', 'answer'])))
    test('a new comment lets it finish again', () => {
      const old = key(facts(first, answer), ['first', 'answer'])
      const f = facts(first, answer, aComment({ id: 'more', at: NOW }))
      expect(ids(finishedThreads(f, known([old])))).toEqual(['thread-1'])
    })
    test('a comment that was not read has no version in the key', () =>
      expect(key(aPr({ comments: unreadable() }), ['first'])).not.toBe(key(facts(first), ['first'])))
  })
})

describe('blocking reviews', () => {
  const block = aReview({ id: 'block', vote: 'changes_requested', at: ASKED_AT })
  const later = (over: Parameters<typeof aReview>[0]) => aReview({ id: 'later', at: ASKED_AT + 1, ...over })

  test('an approval clears the same person’s block, whatever the order of the list', () => {
    for (const reviews of [[block, later({})], [later({}), block]])
      expect(blockingReviews(aPr({ reviews: read(reviews) }), 'person')).toEqual([])
  })
  test.each([
    ['a comment-only review', later({ vote: 'commented' })],
    ['another person’s approval', later({ author: writer('wim') })],
  ])('%s does not', (_, review) =>
    expect(ids(blockingReviews(aPr({ reviews: read([block, review]) }), 'person'))).toEqual(['block']))
  test('a new block after an approval counts', () =>
    expect(
      ids(blockingReviews(aPr({ reviews: read([block, later({}), aReview({ ...block, id: 'again', at: NOW })]) }), 'person')),
    ).toEqual(['again']))
  test('people and bots are kept apart', () => {
    const reviews = read([block, later({ author: bot('lint'), vote: 'changes_requested' })])
    expect(ids(blockingReviews(aPr({ reviews }), 'person'))).toEqual(['block'])
    expect(ids(blockingReviews(aPr({ reviews }), 'bot'))).toEqual(['later'])
  })
})

describe('waiting reviewers', () => {
  const person = { name: 'rita', kind: 'person', members: [], at: ASKED_AT } as const
  const team = { name: 'core', kind: 'team', members: ['wim', 'olga'], at: ASKED_AT } as const
  const waiting = (reviews: PrFacts['reviews'], ...requested: Extract<PrFacts['requested'], { ok: true }>['value']) =>
    waitingReviewers(aPr({ reviews, requested: read(requested) }))

  test('people and teams wait, bots do not', () =>
    expect(waiting(read([]), person, team, { ...person, name: 'lint', kind: 'bot' })).toEqual(['rita', 'core']))
  test.each(['approved', 'changes_requested', 'commented'] as const)('a later %s review answers', (vote) => {
    expect(waiting(read([aReview({ vote, at: ASKED_AT + 1 })]), person)).toEqual([])
    expect(waiting(read([aReview({ vote, at: ASKED_AT + 1, author: stranger('wim') })]), team)).toEqual([])
  })
  test('a review before the new request, or by someone else, does not', () => {
    expect(waiting(read([aReview({ at: ASKED_AT })]), person)).toEqual(['rita'])
    expect(waiting(read([aReview({ at: NOW, author: writer('wim') })]), person)).toEqual(['rita'])
    expect(waiting(read([aReview({ at: NOW, author: writer('zoe') })]), team)).toEqual(['core'])
  })
  test('the PR’s author cannot answer for a team', () =>
    expect(waiting(read([aReview({ at: NOW, author: writer('olga'), vote: 'commented' })]), team)).toEqual(['core']))
  test('unreadable reviews answer nothing', () =>
    expect(waiting(unreadable(), person)).toEqual(['rita']))
})

describe('a failed read is never clear', () => {
  test('comments', () => {
    const [f, k] = [aPr({ comments: unreadable('timed out'), threads: read([aThread()]) }), aKnown()]
    const words = { by: 'unknown', quote: 'could not read the comments: timed out', commentId: UNREADABLE }
    expect(ids(unreadComments(f, k))).toEqual([UNREADABLE])
    expect(openHolds(f, k)).toEqual([words])
    expect(openQuestions(f, k)).toEqual([words])
    expect(openChanges(f, k).act).toEqual([])
    expect(ids(openChanges(f, k).listOnly)).toEqual([UNREADABLE])
    expect(finishedThreads(f, k)).toEqual([])
  })
  test('threads', () => expect(finishedThreads(aPr({ threads: unreadable() }), aKnown())).toEqual([]))
  test.each(['person', 'bot'] as const)('reviews by a %s', (kind) =>
    expect(blockingReviews(aPr({ reviews: unreadable() }), kind)).toMatchObject([
      { id: UNREADABLE, author: { kind }, vote: 'changes_requested' },
    ]))
  test('review requests', () =>
    expect(waitingReviewers(aPr({ requested: unreadable('timed out') }))).toEqual([
      'could not read the review requests: timed out',
    ]))
})
