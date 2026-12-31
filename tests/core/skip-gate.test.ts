import { describe, expect, test } from 'vitest'
import type { PrSummary } from '../../src/core/facts.js'
import { signature, skipGate, type LastPass } from '../../src/core/skip-gate.js'
import { aPr, HEAD, MINUTE, NOW, OLD_HEAD } from '../fakes/facts.js'

const UPDATED = '2026-12-30T10:00:00Z'
const LATER = '2026-12-30T11:00:00Z'
const pr = (over: Partial<PrSummary> = {}): PrSummary => aPr({ updatedAt: UPDATED, ...over })
// The pass that saw `p`.
const passOf = (p: PrSummary, over: Partial<LastPass> = {}): LastPass => ({
  signature: signature(p),
  headSha: p.headSha,
  baseBranch: p.baseBranch,
  outcome: 'updated',
  unresolved: 0,
  retryAt: null,
  ...over,
})
const pathOf = (p: PrSummary, last: LastPass | null, now = NOW) => skipGate(p, last, now).path

test('the signature holds every field of the fingerprint and the full SHA', () =>
  expect(signature(pr({ armed: true, failed: 1, pending: 2, total: 5 }))).toMatch(
    new RegExp(`^${HEAD}\\|main\\|false\\|yes\\|none\\|true\\|1/2/5\\|[0-9a-f]{64}\\|${UPDATED}$`),
  ))

test.each<[string, Partial<PrSummary>]>([
  ['head', { headSha: OLD_HEAD }],
  ['base', { baseBranch: 'release' }],
  ['draft', { draft: true }],
  ['mergeable', { mergeable: 'unknown' }],
  ['review', { reviewDecision: 'approved' }],
  ['armed', { armed: true }],
  ['failed', { failed: 1 }],
  ['pending', { pending: 1 }],
  ['total', { total: 2 }],
  ['updated', { updatedAt: LATER }],
])('a change of %s changes the signature', (_, over) =>
  expect(signature(pr(over))).not.toBe(signature(pr())))

test('a PR that was never handled takes the full path', () =>
  expect(pathOf(pr(), null)).toBe('full'))

describe('row 1: a draft', () => {
  test('is skipped, also when it is new', () => {
    expect(skipGate(pr({ draft: true }), null, NOW)).toEqual({ path: 'skip', reason: 'not ready: draft' })
    expect(pathOf(pr({ draft: true }), passOf(pr()))).toBe('skip')
  })
})

describe('row 2: armed', () => {
  const waiting = pr({ armed: true, pending: 2, total: 3 })
  const settled = pr({ armed: true, total: 3 })

  test.each(['updated', 'refactored', 'merge-ready'] as const)('is skipped after %s', (outcome) => {
    expect(pathOf(settled, passOf(settled, { outcome }))).toBe('skip')
    expect(pathOf({ ...waiting, pending: 1 }, passOf(waiting, { outcome }))).toBe('skip')
  })
  test('a new comment takes the full path, with and without pending checks', () => {
    expect(pathOf({ ...waiting, updatedAt: LATER }, passOf(waiting))).toBe('full')
    expect(pathOf({ ...waiting, pending: 1, updatedAt: LATER }, passOf(waiting))).toBe('full')
    expect(pathOf({ ...settled, updatedAt: LATER }, passOf(settled))).toBe('full')
  })
  test.each<[string, Partial<PrSummary>]>([
    ['a new head', { headSha: OLD_HEAD }],
    ['a new base', { baseBranch: 'release' }],
    ['a failed check', { failed: 1 }],
    ['a conflict', { mergeable: 'no' }],
    ['a requested change', { reviewDecision: 'changes_requested' }],
  ])('%s falls through to the full path', (_, over) =>
    expect(pathOf({ ...waiting, ...over }, passOf(waiting))).toBe('full'))
  test('the same stuck state is not skipped as held', () => {
    const stuck = { ...waiting, failed: 1 }
    expect(pathOf(stuck, passOf(stuck))).toBe('full')
  })
  test('comments that were not read take the full path', () =>
    expect(pathOf({ ...waiting, pending: 1 }, passOf(waiting, { outcome: 'skipped' }))).toBe('full'))
  test('checks that turned green take the fast path', () =>
    expect(pathOf({ ...waiting, pending: 0 }, passOf(waiting))).toBe('fast'))
})

describe.each(['blocked', 'merge-ready'] as const)('rows 3 and 4: %s', (outcome) => {
  test('is skipped while the signature is the same, also with zero checks', () => {
    expect(pathOf(pr(), passOf(pr(), { outcome }))).toBe('skip')
    const none = pr({ total: 0 })
    expect(pathOf(none, passOf(none, { outcome }))).toBe('skip')
  })
  test('is not skipped after a change', () =>
    expect(pathOf(pr({ failed: 1 }), passOf(pr(), { outcome }))).toBe('full'))
})
test('a pass that was skipped is tried again', () =>
  expect(pathOf(pr(), passOf(pr(), { outcome: 'skipped' }))).toBe('full'))

test('row 5: zero checks take the full path', () =>
  expect(pathOf(pr({ total: 0 }), passOf(pr({ total: 0 })))).toBe('full'))

describe('row 6: the fast path', () => {
  const before = pr({ pending: 1 })
  test.each(['updated', 'refactored', 'merge-ready'] as const)('green after %s', (outcome) =>
    expect(pathOf(pr(), passOf(before, { outcome }))).toBe('fast'))
  test.each<[string, Partial<PrSummary>, Partial<LastPass>]>([
    ['a new head', { headSha: OLD_HEAD }, {}],
    ['a new base', { baseBranch: 'release' }, {}],
    ['a failed check', { failed: 1 }, {}],
    ['a pending check', { pending: 2 }, {}],
    ['a conflict', { mergeable: 'no' }, {}],
    ['a requested change', { reviewDecision: 'changes_requested' }, {}],
    ['a blocked pass', {}, { outcome: 'blocked' }],
    ['a skipped pass', {}, { outcome: 'skipped' }],
    ['unresolved comments', {}, { unresolved: 1 }],
    ['comments that were not counted', {}, { unresolved: -1 }],
  ])('row 7: %s takes the full path', (_, over, last) =>
    expect(pathOf(pr(over), passOf(before, last))).toBe('full'))
})

describe('a retry that is due', () => {
  const armed = pr({ armed: true })
  test.each<[string, PrSummary, Partial<LastPass>]>([
    ['a draft', pr({ draft: true }), {}],
    ['an armed PR', armed, {}],
    ['a blocked PR', pr(), { outcome: 'blocked' }],
    ['a merge-ready PR', pr(), { outcome: 'merge-ready' }],
  ])('turns the skip of %s into the full path', (_, p, over) => {
    const at = (retryAt: number) => pathOf(p, passOf(p, { ...over, retryAt }))
    expect(at(NOW + MINUTE)).toBe('skip')
    expect(at(NOW)).toBe('full')
    expect(at(NOW - 1)).toBe('full')
  })
  test('leaves the fast path alone', () =>
    expect(pathOf(pr(), passOf(pr({ pending: 1 }), { retryAt: NOW - 1 }))).toBe('fast'))
})
