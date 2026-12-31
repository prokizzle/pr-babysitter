import { describe, expect, test } from 'vitest'
import type { Comment } from '../../src/core/facts.js'
import { finishedThreads, openBotComments } from '../../src/core/people.js'
import { aComment, aKnown, aPr, aReading, aReview, aThread, bot, read, unreadable, writer } from '../fakes/facts.js'

const ids = (items: readonly { id: string }[]) => items.map((i) => i.id)

describe('comments by bots', () => {
  const lint = aComment({ id: 'first', author: bot('lint'), threadId: 'thread-1' })
  const inThread = (comment: Comment, resolved = false) =>
    aPr({ comments: read([comment]), threads: read([aThread({ resolved, comments: ['first'] })]) })

  test('are open in an unresolved thread, until this version is handled', () => {
    expect(ids(openBotComments(inThread(lint), aKnown()))).toEqual(['first'])
    expect(openBotComments(inThread(lint, true), aKnown())).toEqual([])
    const handled = new Map([['first', 'v1']])
    expect(openBotComments(inThread(lint), aKnown({ handled }))).toEqual([])
    expect(ids(openBotComments(inThread({ ...lint, version: 'v2' }), aKnown({ handled })))).toEqual(['first'])
  })
  test('are never open outside a thread, also after an edit', () => {
    const report = { ...lint, id: 'issue-1', threadId: null }
    const f = aPr({ comments: read([report]), threads: read([]) })
    expect(openBotComments(f, aKnown())).toEqual([])
    expect(openBotComments(f, aKnown({ handled: new Map([['issue-1', 'v0']]) }))).toEqual([])
  })
  test('are open as the text of a review that asks for changes, until this version is handled', () => {
    const said = aComment({ id: 'review-5', author: bot('lint') })
    const review = aReview({ id: 'review-5', author: bot('lint'), vote: 'changes_requested' })
    const f = aPr({ comments: read([said]), reviews: read([review]) })
    expect(ids(openBotComments(f, aKnown()))).toEqual(['review-5'])
    expect(openBotComments(f, aKnown({ handled: new Map([['review-5', 'v1']]) }))).toEqual([])
    expect(openBotComments({ ...f, reviews: read([{ ...review, vote: 'commented' }]) }, aKnown())).toEqual([])
    expect(openBotComments({ ...f, reviews: unreadable() }, aKnown())).toEqual([])
  })
  test('by the program itself or by a person are not meant', () => {
    expect(openBotComments(inThread({ ...lint, markerId: 'm' }), aKnown({ ours: new Set(['m']) }))).toEqual([])
    expect(openBotComments(inThread({ ...lint, author: writer('rita') }), aKnown())).toEqual([])
  })
  test('that could not be read are not guessed', () => {
    expect(openBotComments({ ...inThread(lint), threads: unreadable() }, aKnown())).toEqual([])
    expect(openBotComments({ ...inThread(lint), comments: unreadable() }, aKnown())).toEqual([])
  })
  test('outside a thread keep no thread open', () => {
    const answered = aComment({ id: 'first', threadId: 'thread-1' })
    const f = { ...inThread(answered), comments: read([answered, aComment({ author: bot('lint') })]) }
    expect(ids(finishedThreads(f, aKnown({ readings: [aReading({ commentId: 'first' })] })))).toEqual(['thread-1'])
  })
})
