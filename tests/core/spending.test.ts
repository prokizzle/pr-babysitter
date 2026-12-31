import { describe, expect, test } from 'vitest'
import type { AgentResult } from '../../src/core/ports.js'
import { globalSettings, parseOwnerConfig } from '../../src/core/settings.js'
import type { GlobalSettings, RepoSettings } from '../../src/core/settings-schema.js'
import { costOf, jobLimit, mayStartJob, nextLocalDay } from '../../src/core/spending.js'
import { localDay } from '../../src/core/summary.js'
import { actionOn, aWork } from '../fakes/decide.js'
import { NOW, someSettings } from '../fakes/facts.js'

const parsed = parseOwnerConfig('', [])
if (!parsed.ok) throw new Error(parsed.errors.join('\n'))
const GLOBAL: GlobalSettings = globalSettings(parsed.value)
const result = (over: Partial<Pick<AgentResult, 'usd' | 'tokens' | 'price'>>): AgentResult => ({ ok: true, output: null, usd: null, tokens: null, ...over })

describe('what a job cost', () => {
  const PRICE = { in: 2, out: 10 }
  const TOKENS = { in: 500_000, out: 100_000 }
  test('dollars that the agent reports are used as they are', () =>
    expect(costOf(result({ usd: 0.12, tokens: TOKENS }), PRICE, 5)).toEqual({ usd: 0.12, estimated: false }))
  test('tokens use the prices for a million of them', () =>
    expect(costOf(result({ tokens: TOKENS }), PRICE, 5)).toEqual({ usd: 2, estimated: true }))
  test('without a price of the owner, the one that the agent reports for its model counts', () => {
    const own = result({ tokens: TOKENS, price: { in: 4, out: 20 } })
    expect(costOf(own, null, 5)).toEqual({ usd: 4, estimated: true })
    expect(costOf(own, PRICE, 5)).toEqual({ usd: 2, estimated: true })
    expect(costOf(result({ tokens: TOKENS, price: null }), null, 5)).toEqual({ usd: 5, estimated: true })
    expect(costOf(result({ price: PRICE }), null, 5)).toEqual({ usd: 5, estimated: true })
  })
  test('a plugin that knows that no model was asked says so', () =>
    expect(costOf({ ok: false, why: 'login', detail: '', usd: 0, tokens: null }, PRICE, 5)).toEqual({ usd: 0, estimated: false }))
  test.each([
    ['there is no price', result({ tokens: TOKENS }), null],
    ['nothing was reported', result({}), PRICE],
    ['a failed job says nothing', { ok: false, why: 'time', detail: '', usd: null, tokens: null } as const, PRICE],
    ['the login ended at an unknown point of the run', { ok: false, why: 'login', detail: '', usd: null, tokens: null } as const, PRICE],
  ])('the full limit of the job counts when %s', (_, r, price) =>
    expect(costOf(r, price, 5)).toEqual({ usd: 5, estimated: true }))
})

describe('whether a job may start', () => {
  const may = (over: Partial<Parameters<typeof mayStartJob>[0]> = {}, limits: Partial<RepoSettings> = {}) =>
    mayStartJob({ runningTotal: 0, runningInRepo: 0, prBusy: false, global: GLOBAL, spentToday: 0, limits: someSettings(limits), ...over })
  test('it may when there is room and money', () => {
    expect(may()).toEqual({ ok: true })
    expect(may({ runningTotal: 1, spentToday: 24.99 })).toEqual({ ok: true })
  })
  test.each([{ runningTotal: 2 }, { runningInRepo: 1 }, { prBusy: true }])('not while others run: %j', (over) =>
    expect(may(over)).toEqual({ ok: false, why: 'busy' }))
  test('not at the daily limit, which lasts longer than another job', () => {
    expect(may({ spentToday: 25 })).toEqual({ ok: false, why: 'limit' })
    expect(may({ spentToday: 26, prBusy: true })).toEqual({ ok: false, why: 'limit' })
    expect(may({}, { dailyLimitUsd: 0 })).toEqual({ ok: false, why: 'limit' })
  })
  test('at the limit, finished work is still pushed', () =>
    expect(actionOn({ history: { work: aWork({ state: 'reviewed' }) }, rest: { jobs: { allowed: false, retryAt: NOW + 1 } } })).toMatchObject({ type: 'work', step: 'push' }))
})

test('the limit of a job is its own, or what is left of today', () => {
  const limits = someSettings({ jobLimitUsd: 5, dailyLimitUsd: 25 })
  expect([0, 20, 22, 25, 30].map((spent) => jobLimit(limits, spent))).toEqual([5, 5, 3, 0, 0])
})

describe('the next day of the owner', () => {
  const at = (iso: string, zone = 'Europe/Zurich') => new Date(nextLocalDay(Date.parse(iso), zone)).toISOString()
  test('begins at midnight there', () => {
    expect(at('2026-12-30T12:00:00Z')).toBe('2026-12-30T23:00:00.000Z')
    expect(at('2026-12-30T23:00:00Z')).toBe('2026-12-31T23:00:00.000Z')
  })
  test('also when the clocks change', () => {
    // 25 hours, and 23.
    expect(at('2026-10-24T22:00:00Z')).toBe('2026-10-25T23:00:00.000Z')
    expect(at('2026-03-28T23:00:00Z')).toBe('2026-03-29T22:00:00.000Z')
    expect(localDay(nextLocalDay(NOW, 'Asia/Kolkata'), 'Asia/Kolkata')).toBe('2026-12-31')
  })
})
