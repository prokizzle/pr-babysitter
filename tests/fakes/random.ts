// Random PRs, and ways to give one a reason not to merge.
import * as fc from 'fast-check'
import type { PrFacts } from '../../src/core/facts.js'
import type { GateInput } from '../../src/core/merge-gate.js'
import { DEPENDENCY_UPDATES, MERGE_TIMES, MERGES } from '../../src/core/settings-schema.js'
import {
  aComment, aGateInput, aKnown, aPr, aProfile, aReading, aReview, aThread, bot, MINUTE, NOW, OLD_HEAD, HEAD,
  read, someSettings, stranger, unreadable, writer,
} from './facts.js'

const actor = fc.constantFrom(writer('olga'), writer('rita'), stranger('sam'), bot('lint'), bot('updates'))
const time = fc.integer({ min: 0, max: 120 }).map((minutes) => NOW - minutes * MINUTE)
const check = fc.constant({ name: 'test', state: 'passed', runId: null, attempt: null, link: null } as const)
const review = fc
  .record({ author: actor, vote: fc.constantFrom('approved', 'commented', 'changes_requested'), sha: fc.constantFrom(HEAD, OLD_HEAD), at: time })
  .map(aReview)

const facts: fc.Arbitrary<PrFacts> = fc
  .record({
    fromFork: fc.boolean(),
    mergeable: fc.constantFrom('yes', 'yes', 'no', 'unknown'),
    reviewDecision: fc.constantFrom('approved', 'changes_requested', 'required', 'none'),
    armed: fc.boolean(),
    author: actor,
    lastPushAt: fc.option(time),
    readySince: time,
    checks: fc.array(check, { maxLength: 3 }).map(read),
    total: fc.nat(3),
    reviews: fc.array(review, { maxLength: 3 }).map(read),
    dependencyUpdate: fc.constantFrom(null, { changes: [{ name: 'left', from: '1.0.0', to: '1.1.0' }] }).map(read),
  })
  .map(aPr)

// Every setting but `alwaysStop`, which keeps its defaults.
export const gateInputs: fc.Arbitrary<GateInput> = fc
  .record({
    facts,
    settings: fc
      .record({
        merge: fc.constantFrom(...MERGES),
        mergeWhen: fc.constantFrom(...MERGE_TIMES),
        waitForReviewers: fc.boolean(),
        dependencyUpdates: fc.constantFrom(...DEPENDENCY_UPDATES),
        settleMinutes: fc.nat(20),
        botReviewWaitMinutes: fc.nat(60),
      })
      .map(someSettings),
    profile: fc.record({ runsChecksOnPrs: fc.boolean(), recentPrsHadChecks: fc.boolean() }).map(aProfile),
    allowedIrreversible: fc.boolean(),
    allowedMajorUpdate: fc.boolean(),
  })
  .map(aGateInput)

const failing = (state: 'failed' | 'pending') => ({ name: 'lint', state, runId: null, attempt: null, link: null })
export type Spoil = (i: GateInput) => GateInput
const change = (over: Partial<PrFacts>, known = aKnown()): Spoil => (i) => ({ ...i, known, facts: { ...i.facts, ...over } })
const said = { comments: read([aComment()]) }

export const SPOILERS: readonly (readonly [string, Spoil])[] = [
  ['an open hold', change(said, aKnown({ readings: [aReading({ kind: 'hold' })] }))],
  ['an unread comment', change(said)],
  ['an unresolved thread', change({ threads: read([aThread()]) })],
  ['a pending check', change({ checks: read([failing('pending')]) })],
  ['a failed check', change({ checks: read([failing('failed')]) })],
  ['a base that waits for its own PR', change({ basePr: { number: 5, isOpen: true } })],
  ['a base whose PR has ended', change({ basePr: { number: 5, isOpen: false } })],
  ['a title that asks to wait', change({ title: 'WIP: x' })],
  ['a label that asks to wait', change({ labels: read(['hold']) })],
  ['a description that asks to wait', change({ body: 'Do not merge', dependencyUpdate: read(null) })],
  ['a pending count', change({ pending: 1 })],
  ['a failed count', change({ failed: 1 })],
  ...(['pushes', 'checks', 'reviews', 'threads', 'comments', 'requested', 'files', 'dependencyUpdate', 'labels'] as const).map(
    (name) => [`a failed read of ${name}`, change({ [name]: unreadable() })] as const,
  ),
]
