import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { attemptsAt, ciProblem, commentsProblem, conflictProblem, hasAttemptsLeft, isGone, isTakenBack } from '../../src/core/problem.js'
import { aHistory } from '../fakes/decide.js'
import { aComment, aKnown, aPr, aReading, aThread, read, unreadable } from '../fakes/facts.js'

const check = (name: string, state: 'passed' | 'failed' | 'pending') => ({ name, state, runId: '1', attempt: 1, link: null })
const gone = (problem: string, facts: Partial<PrFacts>) => isGone(problem, aPr(facts))

test('a new error is a new problem, and the error itself is not in the name', () => {
  expect(ciProblem('test', 'one')).not.toBe(ciProblem('test', 'two'))
  expect(ciProblem('test', 'one')).not.toContain('one')
  expect(commentsProblem(['b', 'a'])).toBe(commentsProblem(['a', 'b']))
})
describe('a problem is over', () => {
  const ci = ciProblem('test', 'boom')
  test('when every check with that name passes', () => {
    expect(gone(ci, { checks: read([check('test', 'passed')]) })).toBe(true)
    expect(gone(ci, { checks: read([check('test', 'passed'), check('test', 'failed')]) })).toBe(false)
    expect(gone(ci, { checks: read([check('test', 'pending')]) })).toBe(false)
    expect(gone(ci, { checks: unreadable() })).toBe(false)
  })
  test('when the check no longer exists and all others have passed', () => {
    const checks = read([check('lint', 'passed')])
    expect(gone(ci, { checks })).toBe(true)
    expect(gone(ci, { checks, failed: 1 })).toBe(false)
    expect(gone(ci, { checks, pending: 1 })).toBe(false)
    expect(gone(ci, { checks: read([]), total: 0 })).toBe(false)
  })
  test('when the PR can be merged and is up to date', () => {
    expect(gone(conflictProblem('c1'), {})).toBe(true)
    expect(gone(conflictProblem('c1'), { behindBase: true })).toBe(false)
    expect(gone(conflictProblem('c1'), { mergeable: 'unknown' })).toBe(false)
  })
  test('when its comments are deleted, or their thread is resolved', () => {
    const comments = read([aComment({ id: 'a', threadId: 't' }), aComment({ id: 'b' })])
    const threads = (resolved: boolean) => read([aThread({ id: 't', resolved })])
    expect(gone(commentsProblem(['a']), { comments, threads: threads(true) })).toBe(true)
    expect(gone(commentsProblem(['a']), { comments, threads: threads(false) })).toBe(false)
    expect(gone(commentsProblem(['a', 'b']), { comments, threads: threads(true) })).toBe(false)
    expect(gone(commentsProblem(['x']), { comments })).toBe(true)
    expect(gone(commentsProblem(['x']), { comments: unreadable() })).toBe(false)
    expect(gone(commentsProblem(['x']), { threads: unreadable() })).toBe(false)
  })
  test('a name of another kind says nothing', () => {
    expect(gone('major_dependency_update', {})).toBe(false)
    expect(gone('["other"]', {})).toBe(false)
  })
})
test('a request that was taken back is over, but not one that was edited and is unread', () => {
  const problem = commentsProblem(['issue-1'])
  const facts = aPr({ comments: read([aComment()]) })
  const taken = (kind: 'change' | 'none', version = 'v1') => isTakenBack(problem, facts, aKnown({ readings: [aReading({ kind, version })] }))
  expect(taken('change')).toBe(false)
  expect(taken('none')).toBe(true)
  expect(taken('none', 'v0')).toBe(false)
  expect(isTakenBack('other', facts, aKnown())).toBe(false)
  expect(isTakenBack(problem, aPr({ comments: unreadable() }), aKnown())).toBe(false)
  expect(isTakenBack(problem, aPr({ threads: unreadable() }), aKnown())).toBe(false)
})
test('there are two attempts for each problem', () => {
  const h = aHistory({ attempts: new Map([['a', 1], ['b', 2]]) })
  expect(['a', 'b', 'c'].map((p) => [attemptsAt(h, p), hasAttemptsLeft(h, p)])).toEqual([[1, true], [2, false], [0, true]])
})
