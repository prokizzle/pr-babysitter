import { expect, test } from 'vitest'
import { AGENT_USES, mayUse, mayUseTier, onlyReads } from '../../src/core/agent-use.js'
import { JOB_KINDS } from '../../src/core/history.js'
import { TIERS } from '../../src/core/settings-schema.js'

test('there are four uses', () => expect(AGENT_USES).toEqual(['auto', 'off', 'second-opinion', 'everything']))
test.each([
  ['off', []],
  // None of these writes anything.
  ['second-opinion', ['check_decision', 'review_change']],
  ['everything', JOB_KINDS],
  ['auto', JOB_KINDS],
] as const)('an agent for %s may do %j', (use, kinds) =>
  expect(JOB_KINDS.filter((kind) => mayUse(use, kind))).toEqual(kinds))

test.each([
  ['off', []], ['second-opinion', ['mid', 'strong']], ['everything', TIERS], ['auto', TIERS],
] as const)('an agent for %s uses the tiers %j', (use, tiers) =>
  expect(TIERS.filter((tier) => mayUseTier(use, tier))).toEqual(tiers))

test('only a job that changes files may write', () =>
  expect(JOB_KINDS.filter((kind) => !onlyReads(kind))).toEqual(['change', 'refactor']))
test.each(['check_decision', 'review_change', 'read_comments', 'diagnose_ci', 'decide', 'assess_irreversible'] as const)('%s only reads', (kind) =>
  expect(onlyReads(kind)).toBe(true))
