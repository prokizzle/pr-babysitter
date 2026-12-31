// The program's own comments, and what a person makes of them.
import { describe, expect, test } from 'vitest'
import { unreadComments } from '../../src/core/people.js'
import { aComment, aKnown, aPr, MINUTE, NOW, read, writer } from '../fakes/facts.js'

const unread = (editedAfter: number) => {
  const at = NOW - 60 * MINUTE
  const version = new Date(at + editedAfter).toISOString()
  const comment = aComment({ author: writer('owner'), markerId: 'reply-1', at, version })
  return unreadComments(aPr({ comments: read([comment]) }), aKnown({ ours: new Set(['reply-1']) }))
}

describe('a comment of the program', () => {
  // An inline one can be sent later than it was made.
  test.each([-MINUTE, 0, 5000])('stays its own if it was last changed %d ms after it was posted', (ms) => expect(unread(ms)).toEqual([]))
  test.each([5001, MINUTE])('is a person\'s once it was edited %d ms after it was posted', (ms) => expect(unread(ms)).toHaveLength(1))
})
