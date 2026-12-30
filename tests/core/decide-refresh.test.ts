// Row 13: when the program rebases, and what follows from how that ended.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import type { PrHistory } from '../../src/core/history.js'
import { actionOn, aRefresh, aWorkspace, on, type Situation } from '../fakes/decide.js'
import { aComment, aReading, aThread, bot, HEAD, MINUTE, NOW, OLD_HEAD, read, unreadable, writer } from '../fakes/facts.js'

const REFRESH = { type: 'refresh' }
const MERGE = { type: 'forge', action: { type: 'merge' } }
const behind = (facts: Partial<PrFacts> = {}, history: Partial<PrHistory> = {}, over: Situation = {}): Situation =>
  ({ ...over, facts: { behindBase: true, ...facts }, history })
const FAILED = { failed: 1, checks: read([{ name: 'test', state: 'failed', runId: '1', attempt: 1, link: null }] as const) }
const NEW = { seenBefore: false }
const CONFLICT = { mergeable: 'no' } as const
const NEW_BASE = { baseSha: 'd'.repeat(40) }
const change = {
  facts: { comments: read([aComment({ author: writer('rita') })]) }, history: { readings: [aReading({ kind: 'change' })] },
}

describe('reasons to rebase', () => {
  test('being behind alone is none', () => expect(actionOn(behind())).toMatchObject(MERGE))
  test('a bot comment outside a thread is none', () =>
    expect(actionOn(behind({ comments: read([aComment({ author: bot('lint') })]) }))).toMatchObject(MERGE))
  test.each<[string, Situation]>([
    ['it is new to the program', behind({}, NEW)],
    ['it conflicts', behind(CONFLICT)],
    ['it has a failed check', behind({ ...FAILED })],
    ['a person requested a change', behind(change.facts, change.history)],
    ['a bot commented in a thread', behind({
      comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint') })]), threads: read([aThread()]),
    })],
    ['it must be current', behind({ mustBeCurrent: true })],
  ])('%s', (_, s) => {
    expect(on(s)).toMatchObject({ row: 13, action: REFRESH })
    // The forge sees a conflict, and only a rebase shows where.
    const isConflict = s.facts?.mergeable === 'no'
    expect(on({ ...s, facts: { ...s.facts, behindBase: false } })).toMatchObject(isConflict ? { row: 14, action: REFRESH } : { action: { type: expect.not.stringMatching(/^refresh$/) } })
    expect(actionOn({ ...s, rest: { path: 'fast' } })).not.toEqual(REFRESH)
    expect(actionOn({ ...s, rest: { jobs: { allowed: false, retryAt: null } } })).toEqual(REFRESH)
  })
  describe('no checks have started an hour after the last push', () => {
    const NONE = { total: 0, checks: read([]), lastPushAt: NOW - 60 * MINUTE }
    const baseSeen = (branch: string, isRefreshed: boolean) => ({ baseSeen: { branch, isRefreshed } })
    test('is one, once for each base branch', () => {
      expect(on(behind(NONE))).toMatchObject({ row: 13, action: REFRESH })
      expect(on(behind(NONE, baseSeen('main', false)))).toMatchObject({ row: 13, action: REFRESH })
      expect(on(behind(NONE, baseSeen('main', true)))).toMatchObject({ row: 19, action: { type: 'block' } })
    })
    test('is none while they can still be late, or where there never are any', () => {
      expect(on(behind({ ...NONE, lastPushAt: NOW - 59 * MINUTE }))).toMatchObject({ row: 19, action: { type: 'none' } })
      expect(on(behind(NONE, {}, { profile: { runsChecksOnPrs: false, recentPrsHadChecks: false } }))).toMatchObject({ row: 23 })
      expect(on({ facts: NONE })).toMatchObject({ row: 19, action: { type: 'block' } })
    })
    test('is none while the base belongs to another PR, and that is what the PR waits for', () => {
      const waits = (isOpen: boolean) => on(behind({ ...NONE, basePr: { number: 5, isOpen } }))
      expect(waits(true)).toMatchObject({ row: 19, action: { type: 'none', waitsFor: 'waits for #5' } })
      expect(waits(false)).toMatchObject({ row: 19, by: 'person' })
    })
  })
  test('a comment whose thread is unknown is none', () =>
    expect(on(behind({ ...change.facts, threads: unreadable() }, change.history))).toMatchObject({ row: 19 }))
})

test('the fast path leaves a rebase to a full pass and does not merge', () =>
  expect(on(behind({ mustBeCurrent: true }, {}, { rest: { path: 'fast' } }))).toMatchObject({
    row: 13, action: { type: 'none', outcome: 'blocked', retryAt: NOW },
  }))

describe('after a refresh', () => {
  const after = (refreshed: Parameters<typeof aRefresh>[0], facts: Partial<PrFacts> = {}, history: Partial<PrHistory> = {}) =>
    on(behind(facts, { ...history, refreshed: aRefresh(refreshed) }))
  const says = (retryAt: number | null) => ({ type: 'block', why: 'what the script said', retryAt })

  test.each(['ok', 'not_rebased', 'conflicts', 'stopped'] as const)('%s is no answer for another head', (status) =>
    expect(after({ status, headSha: OLD_HEAD, retryAt: NOW + MINUTE }, CONFLICT)).toMatchObject({ action: REFRESH }))
  test.each(['ok', 'not_rebased', 'conflicts', 'stopped'] as const)('%s is no answer for another base', (status) =>
    expect(after({ status, retryAt: NOW + MINUTE }, { ...CONFLICT, ...NEW_BASE })).toMatchObject({ action: REFRESH }))

  test('ok goes on', () => {
    expect(after({ status: 'ok' }, {}, NEW)).toMatchObject({ row: 23 })
    expect(after({ status: 'ok' }, { ...FAILED })).toMatchObject({ row: 14 })
  })
  test('conflicts goes on to row 14, also if the forge sees no conflict', () => {
    expect(after({ status: 'conflicts' }, CONFLICT)).toMatchObject({ row: 14 })
    expect(after({ status: 'conflicts' }, { mergeable: 'unknown' })).toMatchObject({ row: 14 })
    expect(after({ status: 'conflicts' }, {}, NEW)).toMatchObject({ row: 14 })
  })
  test('a conflict in a worktree is finished first when the base moves meanwhile', () => {
    const waiting = { workspace: aWorkspace() }
    expect(after({ status: 'conflicts' }, { ...CONFLICT, ...NEW_BASE }, waiting)).toMatchObject({ row: 14 })
    expect(after({ status: 'conflicts' }, { mergeable: 'unknown', ...NEW_BASE }, waiting)).toMatchObject({ row: 14 })
    expect(after({ status: 'ok' }, { ...CONFLICT, ...NEW_BASE }, waiting)).toMatchObject({ row: 13, action: REFRESH })
  })
  test('not_rebased goes on where a rebase is not necessary', () => {
    expect(after({ status: 'not_rebased' }, {}, NEW)).toMatchObject({ row: 23 })
    expect(after({ status: 'not_rebased' }, { ...FAILED })).toMatchObject({ row: 14 })
    expect(after({ status: 'not_rebased' }, { canPush: false }, NEW)).toMatchObject({ row: 23 })
  })
  test.each<[string, Partial<PrFacts>]>([
    ['it conflicts', CONFLICT],
    ['it must be current', { mustBeCurrent: true }],
    ['it needs a push that is impossible', { ...FAILED, canPush: false }],
  ])('not_rebased blocks when %s', (_, facts) =>
    expect(after({ status: 'not_rebased' }, facts)).toMatchObject({ row: 13, action: says(null) }))
  test('stopped blocks until it is time to try again', () => {
    expect(after({ status: 'stopped', retryAt: NOW + 1 }, {}, NEW)).toMatchObject({ row: 13, action: says(NOW + 1) })
    expect(after({ status: 'stopped', retryAt: null }, {}, NEW)).toMatchObject({ row: 13, action: says(null) })
    expect(after({ status: 'stopped', retryAt: NOW }, {}, NEW)).toMatchObject({ row: 13, action: REFRESH })
  })
  test('stopped does not matter once there is no reason to rebase', () =>
    expect(after({ status: 'stopped', retryAt: NOW + 1 })).toMatchObject({ row: 23, action: { action: { sha: HEAD } } }))
})
