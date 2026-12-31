import { describe, expect, test } from 'vitest'
import { chooseModels, modelsFor, PRICES, priceOf } from '../../../src/plugins/codex/models.js'

const names = (offered: readonly string[]) => {
  const { strong, mid, cheap } = chooseModels(offered)
  return [strong?.model, mid?.model, cheap?.model]
}

describe('the model of a tier', () => {
  test.each([
    [['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna'], ['gpt-6.3-astra', 'gpt-6.2-sol', 'gpt-6-luna']],
    [['gpt-6-luna', 'gpt-6.2-sol'], ['gpt-6.2-sol', 'gpt-6.2-sol', 'gpt-6-luna']],
    // As a login with a plan of ChatGPT had it on 2026-12-31.
    [['gpt-6-luna', 'gpt-5.6-luna'], ['gpt-6-luna', 'gpt-6-luna', 'gpt-6-luna']],
    [['gpt-5.6-sol', 'gpt-5.6-terra', 'gpt-5.6-luna'], ['gpt-5.6-sol', 'gpt-5.6-sol', 'gpt-5.6-luna']],
    [['gpt-5.6-luna'], ['gpt-5.6-luna', 'gpt-5.6-luna', 'gpt-5.6-luna']],
    // The newest of a kind comes first, whatever their order in the catalog.
    [['gpt-6-astra', 'gpt-6.2-astra', 'gpt-6-sol', 'gpt-6.1-sol', 'gpt-6-luna'], ['gpt-6.2-astra', 'gpt-6.1-sol', 'gpt-6-luna']],
    [['gpt-6.3-astra'], ['gpt-6.3-astra', undefined, undefined]],
    [['gpt-9-other'], [undefined, undefined, undefined]],
    [[], [undefined, undefined, undefined]],
  ])('is the best one that the login offers: %j gives %j', (offered, expected) => {
    expect(names(offered)).toEqual(expected)
    expect((['strong', 'mid', 'cheap'] as const).map((tier) => modelsFor(tier, offered)[0])).toEqual(expected)
  })
  test('has the others of the tier behind it, the better kinds first', () => {
    const offered = ['gpt-6-luna', 'gpt-6-sol', 'gpt-x', 'gpt-6.2-sol', 'gpt-6-astra']
    expect(modelsFor('strong', offered)).toEqual(['gpt-6-astra', 'gpt-6.2-sol', 'gpt-6-sol', 'gpt-6-luna'])
    expect(modelsFor('cheap', offered)).toEqual(['gpt-6-luna'])
  })
  test('is small only if it is of the smallest kind', () => {
    expect(chooseModels(['gpt-6-luna']).strong).toEqual({ model: 'gpt-6-luna', isSmall: true })
    expect(chooseModels(['gpt-6.2-sol']).strong).toEqual({ model: 'gpt-6.2-sol', isSmall: false })
  })
})
// From https://developers.openai.com/api/docs/pricing on 2026-12-31.
test('the prices are those of the price page', () =>
  expect(PRICES).toEqual({
    'gpt-6.3-astra': { in: 8, out: 40 }, 'gpt-6.2-astra': { in: 8, out: 40 }, 'gpt-6-astra': { in: 10, out: 50 },
    'gpt-6.2-sol': { in: 2, out: 10 }, 'gpt-6.1-sol': { in: 2, out: 10 }, 'gpt-6-sol': { in: 2, out: 10 }, 'gpt-5.6-sol': { in: 5, out: 30 },
    'gpt-6-luna': { in: 0.1, out: 0.5 }, 'gpt-5.6-luna': { in: 0.2, out: 1.2 },
  }))
test('a model that is not in the table has no price', () => {
  expect(priceOf('gpt-6-luna')).toEqual({ in: 0.1, out: 0.5 })
  expect([priceOf('gpt-x'), priceOf('constructor'), priceOf(null)]).toEqual([null, null, null])
})
