import { describe, expect, test } from 'vitest'
import type { AgentsNow } from '../../src/core/agent-order.js'
import type { AgentModels } from '../../src/core/ports.js'
import { modelNews } from '../../src/daemon/agent-models.js'
import type { AskedAgent } from '../../src/daemon/plugin-checks.js'

const PRICE = { in: 1, out: 2 }
const [LARGE, SMALL] = [{ model: 'large', isSmall: false }, { model: 'small', isSmall: true }]
const PRICES = { large: PRICE, small: PRICE }
const ALL: AgentModels = { defaults: { strong: LARGE, mid: LARGE, cheap: SMALL }, prices: PRICES }

const news = (target: Partial<AskedAgent['target']>, models: AgentModels | undefined, agent: Partial<AgentsNow['agents'][number]> = {}) => {
  const asked: AskedAgent = { target: { name: 'codex', use: 'auto', models: {}, prices: {}, command: null, ...target }, checks: [], version: null, models }
  const now = { agents: [{ name: 'codex', problem: null, isFromRun: false, ...agent }] } as unknown as AgentsNow
  return modelNews(now, [asked])
}

describe('the model of each tier', () => {
  test('is named, and is all there is to say if each has a price', () =>
    expect(news({}, ALL)).toEqual(['Codex uses these models: small for cheap, large for mid, large for strong']))
  test('is the one of the owner, if there is one', () =>
    expect(news({ models: { mid: 'small' } }, ALL)).toEqual(['Codex uses these models: small for cheap, small for mid, large for strong']))
  test('is told only for the tiers in use', () =>
    expect(news({ use: 'second-opinion' }, ALL)).toEqual(['Codex uses these models: large for mid, large for strong']))
  test('can be one that nobody can name', () =>
    expect(news({ models: { mid: 'large' } }, { defaults: {}, prices: PRICES })[0]).toBe('Codex uses these models: its own default for cheap, large for mid, its own default for strong'))
  test('is not told if Codex cannot be used, but is after a refusal during a job', () => {
    expect(news({}, ALL, { problem: 'no login' })).toEqual([])
    expect(news({}, ALL, { problem: 'a limit', isFromRun: true })).toHaveLength(1)
    expect(news({ name: 'other' }, ALL, { name: 'other' })).toEqual([])
  })
})
describe('a small model for hard work', () => {
  const small: AgentModels = { defaults: { strong: SMALL, mid: SMALL, cheap: SMALL }, prices: PRICES }
  const IS_SMALL = expect.stringContaining('babysit knows only the small model small among those that the login of Codex offers')
  test('is told, also for second opinions', () => {
    expect(news({}, small)).toEqual([expect.any(String), IS_SMALL])
    expect(news({ use: 'second-opinion' }, small)).toContainEqual(IS_SMALL)
  })
  test('is no news if the owner chose the model', () =>
    expect(news({ models: { strong: 'small' } }, small)).toHaveLength(1))
})
describe('a missing price', () => {
  const missing = (target: Partial<AskedAgent['target']>, models: AgentModels | undefined) => news(target, models).filter((l) => l.startsWith('Codex reports no dollars'))
  test('is told for the tiers in use, with what to set', () => {
    for (const models of [undefined, { defaults: {}, prices: PRICES }]) {
      expect(missing({}, models)).toEqual([expect.stringMatching(/for the tiers cheap, mid, strong\..*full job_limit_usd.*`models` and `prices`/)])
      expect(missing({ use: 'second-opinion' }, models)).toEqual([expect.stringContaining('for the tiers mid, strong.')])
    }
  })
  test('is only that of a model that the plugin does not know either', () => {
    expect(missing({ models: { mid: 'odd' } }, ALL)).toEqual([expect.stringContaining('for the tier mid.')])
    expect(missing({ models: { mid: 'constructor' } }, ALL)).toHaveLength(1)
    expect(missing({ models: { mid: 'odd' }, prices: { mid: PRICE } }, ALL)).toEqual([])
    expect(missing({ models: { mid: 'small' } }, ALL)).toEqual([])
    expect(missing({ prices: { cheap: PRICE, mid: PRICE, strong: PRICE } }, undefined)).toEqual([])
  })
})
