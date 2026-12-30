import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import { mergeGate } from '../../src/core/merge-gate.js'
import { gateInputs, SPOILERS } from '../fakes/random.js'

test.each(SPOILERS)('%s always stops the merge', (_, spoil) =>
  fc.assert(fc.property(gateInputs, (i) => mergeGate(spoil(i)).length > 0)))

test('the random PRs include some that may merge', async () => {
  const inputs = await fc.sample(gateInputs, { numRuns: 2000, seed: 1 })
  expect(inputs.some((i) => mergeGate(i).length === 0)).toBe(true)
})
