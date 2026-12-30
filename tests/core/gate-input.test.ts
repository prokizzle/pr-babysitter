import { expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { assessmentKey, openHeadsOf, toGateInput } from '../../src/core/gate-input.js'
import type { PrHistory } from '../../src/core/history.js'
import { aHistory } from '../fakes/decide.js'
import { aPr, aProfile, aReading, HEAD, MINUTE, NOW, OLD_HEAD, read, someSettings, unreadable } from '../fakes/facts.js'

const REPO = { profile: aProfile(), openHeads: new Map([['parent', 3]]), mergedPrs: new Set([4]) }
const input = (facts: Partial<PrFacts> = {}, history: Partial<PrHistory> = {}) =>
  toGateInput(aPr(facts), aHistory(history), someSettings(), REPO, NOW)
const migration = (sql: string) =>
  read([{ path: 'db/migrations/1.sql', status: 'added', patch: `@@ -0,0 +1 @@\n+${sql}` }])
const assessed = (key: string, output: unknown, kind: 'assess_irreversible' | 'review_change' = 'assess_irreversible') =>
  ({ results: new Map([[key, { kind, output }]]) })

test('what the program remembers reaches the gate', () => {
  const history = aHistory({
    readings: [aReading()], ours: new Set(['m']), handled: new Map([['c', 'v']]), settledByProgram: new Map([['q', 'v']]),
    resolvedOnce: new Set(['t']), ourArmings: new Set([1]), armingUnfinished: true, ourPushes: new Set([HEAD]),
  })
  const { readings, ours, handled, settledByProgram, resolvedOnce, ourArmings, armingUnfinished, ourPushes } = history
  expect(toGateInput(aPr(), history, someSettings(), REPO, NOW)).toMatchObject({
    facts: aPr(), profile: REPO.profile, openHeads: REPO.openHeads, now: NOW,
    allowedIrreversible: false, allowedMajorUpdate: false,
    known: {
      readings, ours, handled, settledByProgram, resolvedOnce, ourArmings, armingUnfinished, ourPushes,
      mergedPrs: REPO.mergedPrs,
    },
  })
})

test('a head that was not seen before counts as seen now', () => {
  const at = NOW - 90 * MINUTE
  expect(input({}, { headSeen: { sha: HEAD, at } }).headSeenAt).toBe(at)
  expect(input({}, { headSeen: { sha: OLD_HEAD, at } }).headSeenAt).toBe(NOW)
  expect(input().headSeenAt).toBe(NOW)
})

test('open heads leave out forks', () =>
  expect(openHeadsOf([
    aPr({ number: 1, headBranch: 'main', fromFork: true }),
    aPr({ number: 2, headBranch: 'parent' }),
  ])).toEqual(new Map([['parent', 2]])))

test('a change is irreversible if the patterns find something', () => {
  expect(input({ files: migration('DROP TABLE users;') }).irreversible).toBe(true)
  expect(input({ files: migration('CREATE TABLE users (id int);') }).irreversible).toBe(false)
  expect(input({ files: unreadable() }).irreversible).toBe(false)
})
test('a change is irreversible if the assessment of this patch says so', () => {
  const files = migration('SELECT purge_users();')
  const says = (key: string, output: unknown, facts: Partial<PrFacts> = {}) =>
    input({ files, ...facts }, assessed(key, output)).irreversible
  expect(says('patch-1', { irreversible: true, reason: 'purges' })).toBe(true)
  expect(says('patch-1', { irreversible: false, reason: 'harmless' })).toBe(false)
  expect(says('patch-0', { irreversible: true, reason: 'purges' })).toBe(false)
  expect(says(HEAD, { irreversible: true, reason: 'purges' }, { patchId: null })).toBe(true)
  expect(says('patch-1', 'yes')).toBe(false)
  expect(input({ files }, assessed('patch-1', { irreversible: true }, 'review_change')).irreversible).toBe(false)
})
test('an assessment cannot overrule the patterns', () =>
  expect(input({ files: migration('DROP TABLE users;') }, assessed('patch-1', { irreversible: false })).irreversible).toBe(true))
test('without a patch ID the commit stands for the patch', () => {
  expect(assessmentKey(aPr())).toBe('patch-1')
  expect(assessmentKey(aPr({ patchId: null }))).toBe(HEAD)
})
