import { expect, test } from 'vitest'
import { isExhausted, isMoving, nextCheck, retryDelay } from '../../src/core/schedule.js'
import { aPr, MINUTE, NOW } from '../fakes/facts.js'

const PLENTY = { remaining: 4000, limit: 5000, resetsAt: NOW + 40 * MINUTE }
const wait = (over: Partial<Parameters<typeof nextCheck>[0]> = {}) =>
  nextCheck({ moving: false, quietChecks: 0, rate: PLENTY, now: NOW, ...over }) / MINUTE

test('a moving repo is checked every minute', () => {
  expect(wait({ moving: true })).toBe(1)
  expect(wait({ moving: true, quietChecks: 9 })).toBe(1)
})
test.each([[0, 1], [1, 2], [2, 4], [3, 8], [4, 15], [5, 15], [5000, 15]])(
  'after %i quiet checks it waits %i minutes',
  (quietChecks, minutes) => expect(wait({ quietChecks })).toBe(minutes),
)
test.each([
  ['at 20% nothing changes', 1000, 1],
  ['under 20% the wait doubles', 999, 2],
  ['at 5% the wait doubles', 250, 2],
  ['under 5% it waits for the reset', 249, 40],
  ['with nothing left it waits for the reset', 0, 40],
])('rate limit: %s', (_, remaining, minutes) =>
  expect(wait({ rate: { ...PLENTY, remaining } })).toBe(minutes))
test('the doubling also counts when moving and at the longest wait', () => {
  const rate = { ...PLENTY, remaining: 500 }
  expect(wait({ moving: true, rate })).toBe(2)
  expect(wait({ quietChecks: 5, rate })).toBe(30)
})
test('a reset that is already past does not cause a check without a wait', () =>
  expect(wait({ rate: { remaining: 0, limit: 5000, resetsAt: NOW - 1 } })).toBe(1))

const LONG_AGO = NOW - 60 * MINUTE
test('a pending check, an active job or a recent change is movement', () => {
  expect(isMoving([aPr()], false, LONG_AGO, NOW)).toBe(false)
  expect(isMoving([], false, LONG_AGO, NOW)).toBe(false)
  expect(isMoving([aPr(), aPr({ pending: 1 })], false, LONG_AGO, NOW)).toBe(true)
  expect(isMoving([aPr()], true, LONG_AGO, NOW)).toBe(true)
  expect(isMoving([aPr()], false, NOW - 10 * MINUTE + 1, NOW)).toBe(true)
  expect(isMoving([aPr()], false, NOW - 10 * MINUTE, NOW)).toBe(false)
})

test('a failed action waits 1, 2, 4, up to 60 minutes', () =>
  expect([1, 2, 3, 4, 5, 6, 7, 8, 5000].map((n) => retryDelay(n) / MINUTE)).toEqual([1, 2, 4, 8, 16, 32, 60, 60, 60]))
test('the rate limit is exhausted under 5%, until it is reset', () => {
  expect(isExhausted({ ...PLENTY, remaining: 249 }, NOW)).toBe(true)
  expect(isExhausted({ ...PLENTY, remaining: 250 }, NOW)).toBe(false)
  expect(isExhausted({ remaining: 0, limit: 5000, resetsAt: NOW }, NOW)).toBe(false)
})
