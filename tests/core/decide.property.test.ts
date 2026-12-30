import * as fc from 'fast-check'
import { expect, test } from 'vitest'
import type { Action } from '../../src/core/actions.js'
import { decide, type DecideInput } from '../../src/core/decide.js'
import type { PrHistory } from '../../src/core/history.js'
import { mergeGate } from '../../src/core/merge-gate.js'
import { openDecision } from '../../src/core/rows-calls.js'
import { trust } from '../../src/core/trust.js'
import { aHardCall, aHistory, aQuestion, aRefresh, aRound, aWork, aWorkspace } from '../fakes/decide.js'
import { NOW } from '../fakes/facts.js'
import { gateInputs, SPOILERS, type Spoil } from '../fakes/random.js'

const REFUSED = aQuestion({ state: 'answered', answer: { choice: 'reject', text: null, scope: 'once', mode: null } })
// Mostly null, so that many random PRs get past the rows about work in progress.
const rarely = <T>(...values: readonly T[]): fc.Arbitrary<T | null> =>
  fc.oneof({ weight: 8, arbitrary: fc.constant(null) }, { weight: 1, arbitrary: fc.constantFrom(...values) })
const list = <T>(...values: readonly T[]) => rarely(...values).map((v) => (v === null ? [] : [v]))

const history: fc.Arbitrary<PrHistory> = fc
  .record({
    seenBefore: fc.boolean(),
    runningJob: rarely({ kind: 'change', jobId: 'j' } as const),
    workspace: rarely(aWorkspace(), aWorkspace({ baseBranch: 'other' })),
    refreshed: rarely(...(['ok', 'not_rebased', 'conflicts', 'stopped'] as const).map((status) => aRefresh({ status }))),
    work: rarely(...(['returned', 'verified', 'reviewed', 'pushed', 'dropped'] as const).map((state) => aWork({ state }))),
    hardCalls: list(aHardCall(), aHardCall({ state: 'closed' }), aHardCall({ state: 'asked', rounds: [aRound()] }), aHardCall({ state: 'blocked' })),
    questions: list(aQuestion(), aQuestion({ state: 'closed' }), REFUSED),
  })
  .map(aHistory)

// Its share does not depend on how many ways there are to spoil a PR, or else none would merge.
const UNSPOILED: Spoil = (i) => i
const inputs: fc.Arbitrary<DecideInput> = fc
  .record({
    gate: gateInputs,
    spoil: fc.oneof({ weight: 1, arbitrary: fc.constant(UNSPOILED) }, { weight: 2, arbitrary: fc.constantFrom(...SPOILERS.map(([, spoil]) => spoil)) }),
    behindBase: fc.boolean(),
    mustBeCurrent: fc.boolean(),
    rest: fc.record({
      history,
      paused: rarely(true).map((v) => v === true),
      watchOnly: fc.boolean(),
      path: fc.constantFrom('fast' as const, 'full' as const),
      jobs: fc.constantFrom({ allowed: true } as const, { allowed: false, retryAt: NOW } as const),
    }),
  })
  .map(({ gate, spoil, behindBase, mustBeCurrent, rest }) => {
    const i = spoil(gate)
    return { ...i, facts: { ...i.facts, behindBase, mustBeCurrent }, ...rest }
  })

const isMerge = ({ action: a }: { readonly action: Action }) => a.type === 'forge' && a.action.type === 'merge'

test('nothing merges when the gate has a failure', () =>
  fc.assert(fc.property(inputs, (i) => mergeGate(i).length === 0 || !isMerge(decide(i))), { numRuns: 3000 }))

test('nothing merges while a decision is open or after a no', () =>
  fc.assert(fc.property(inputs, (i) => openDecision(i) === null || !isMerge(decide(i))), { numRuns: 3000 }))

test('nobody is asked twice at a time, or about what they said no to', () =>
  fc.assert(
    fc.property(inputs, (i) => {
      const isStopped = i.history.questions.some((q) => q.state === 'open' || q === REFUSED)
      return !isStopped || i.history.work !== null || decide(i).action.type !== 'ask'
    }),
    { numRuns: 3000 },
  ))

test('the random PRs include some that merge', async () => {
  const some = await fc.sample(inputs, { numRuns: 3000, seed: 1 })
  expect(some.some((i) => isMerge(decide(i)))).toBe(true)
})

test('nothing of an untrusted PR is run', () =>
  fc.assert(
    fc.property(inputs, (i) => {
      if (trust(i.facts, i.settings.dependencyUpdates, i.known.ourPushes).trusted) return true
      const { action } = decide(i)
      return !['refresh', 'job', 'ask'].includes(action.type) && (action.type !== 'work' || action.step === 'answer')
    }),
    { numRuns: 3000 },
  ))

test('the fast path never rebases', () =>
  fc.assert(fc.property(inputs, (i) => decide({ ...i, path: 'fast' }).action.type !== 'refresh')))
