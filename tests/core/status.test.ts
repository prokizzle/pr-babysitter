import { expect, test } from 'vitest'
import { failureLine, statusLine } from '../../src/core/status.js'
import type { PrFacts } from '../../src/core/facts.js'
import { aRefresh, on, type Situation } from '../fakes/decide.js'
import { aComment, aPr, aReading, HEAD, MINUTE, NOW, read, stranger, unreadable } from '../fakes/facts.js'

const line = (s: Situation = {}) => statusLine(on(s), aPr(s.facts))
const asked = read([{ name: 'sam', kind: 'person' as const, members: [], at: NOW }])
const NO_JOBS = { jobs: { allowed: false, retryAt: null } } as const

test.each<[string, Situation]>([
  ['green, waits for a review by sam', { facts: { requested: asked } }],
  ['checks run, waits for checks: test', {
    facts: { pending: 1, checks: read([{ name: 'test', state: 'pending', runId: null, attempt: null, link: null }]) },
  }],
  ['green, waits for the owner to merge it', { settings: { merge: 'never' } }],
  ['green, waits for the forge to merge it', { facts: { armed: true } }],
  ['green, waits for the owner to resume', { rest: { paused: true } }],
  ['waits for the author, because the PR is a draft', { facts: { draft: true } }],
  ['green, less than 10 minutes since the last push or since it was ready', { facts: { lastPushAt: NOW - MINUTE } }],
  ['green, rita asked to wait: "text"', {
    facts: { comments: read([aComment()]) }, history: { readings: [aReading({ kind: 'hold' })] },
  }],
  ['checks fail, waits for an agent, which it needs for a failed check', { facts: { failed: 1, checks: read([{ name: 'test', state: 'failed', runId: '1', attempt: 1, link: null }]) }, rest: NO_JOBS }],
  ['conflicts, waits for an agent, which it needs for conflicts with main', {
    facts: { mergeable: 'no' }, rest: NO_JOBS,
    history: { refreshed: aRefresh({ status: 'conflicts', stopped: { at: 'a', onto: 'b', files: ['a.ts'] } }) },
  }],
  [`green, waits for an approval of ${HEAD} by a person with write access`, { facts: { author: stranger('sam') } }],
  ['green, could not read the reviews: timed out', { facts: { reviews: unreadable(), author: stranger('sam') } }],
  ['blocked: no checks have started', { facts: { total: 0, checks: read([]), lastPushAt: NOW - 60 * MINUTE } }],
  ['no checks, no checks have started', { facts: { total: 0, checks: read([]), lastPushAt: NOW - 20 * MINUTE } }],
])('%s', (words, s) => expect(line(s)).toBe(words))

test('an action is named', () => {
  const facts: Partial<PrFacts> = {}
  expect(line({ facts })).toBe('green, merge: nothing stops the merge')
  expect(line({ facts: { behindBase: true }, history: { seenBefore: false } })).toBe('green, refresh: is behind main')
})
test('a failure says what failed and that it is tried again', () =>
  expect(failureLine('dismiss_bot_review', 'no')).toBe('dismiss bot review failed and is tried again later: no'))
