import { expect, test } from 'vitest'
import { AGENT_USES, mayUse } from '../../src/core/agent-use.js'
import { JOB_KINDS } from '../../src/core/history.js'

test('there are three uses', () => expect(AGENT_USES).toEqual(['off', 'second-opinion', 'everything']))
test.each([
  ['off', []],
  // None of these writes anything.
  ['second-opinion', ['check_decision', 'review_change']],
  ['everything', JOB_KINDS],
] as const)('an agent for %s may do %j', (use, kinds) =>
  expect(JOB_KINDS.filter((kind) => mayUse(use, kind))).toEqual(kinds))
