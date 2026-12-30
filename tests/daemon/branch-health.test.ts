// When the owner is told that the default branch fails, and that it no longer does.
import { expect, test } from 'vitest'
import type { Overview } from '../../src/core/ports.js'
import { noteHealth } from '../../src/daemon/branch-health.js'
import { testClock } from '../fakes/clock.js'
import { NOW } from '../fakes/facts.js'
import { journal, REPO } from '../fakes/journal.js'

type Health = NonNullable<Overview['health']>
const [A, B] = ['a'.repeat(40), 'b'.repeat(40)]
const RED = [{ workflow: 'ci', url: 'https://ci.example/1' }]
const told = (...seen: readonly Partial<Health>[]) => {
  const j = journal()
  const { clock } = testClock(NOW)
  for (const over of seen) noteHealth(j, clock, REPO, { branch: 'main', sha: A, red: [], pending: false, completed: true, ...over })
  return j.since(0).map((e) => e.reason)
}

const NEXT = { sha: B, pending: true, completed: false }
test.each<[string, Partial<Health>, readonly string[]]>([
  ['some are done', { ...NEXT, completed: true }, []],
  ['they pass', { sha: B }, ['main no longer fails']],
  ['they fail', { sha: B, red: RED }, ['main fails: ci']],
])('while the runs of the next commit are not done, nobody says that it is well again. Then %s', (_, then, words) =>
  expect(told({ red: RED }, NEXT, then)).toEqual(['main fails: ci', ...words]))
test('a commit without any run leaves it as it was', () =>
  expect(told({ red: RED }, { sha: B, completed: false })).toEqual(['main fails: ci']))
test('one workflow that failed is enough, also while others run', () =>
  expect(told({ red: RED, pending: true })).toEqual(['main fails: ci']))
