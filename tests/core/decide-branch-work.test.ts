// Row 14: which comments by bots are work, and what happens when nobody can push to the branch.
import { expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import { actionOn, on, type Situation } from '../fakes/decide.js'
import { aComment, aReading, aThread, bot, HEAD, NOW, read, writer } from '../fakes/facts.js'

const MERGE = { type: 'forge', action: { type: 'merge', how: 'now', method: 'squash', sha: HEAD } }
const RESOLVE = { type: 'forge', action: { type: 'resolve', threadId: 'thread-1' } }
const needsAgent = { type: 'block', why: expect.stringContaining('needs an agent'), retryAt: null }
const NO_JOBS: Situation['rest'] = { jobs: { allowed: false, retryAt: NOW + 1 } }
const CHANGE: Situation = {
  facts: { comments: read([aComment({ author: writer('rita') })]) }, history: { readings: [aReading({ kind: 'change' })] },
}
const BOT_COMMENT: Partial<PrFacts> = {
  threads: read([aThread()]), comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint') })]),
}

test('a bot comment in a resolved thread is no work', () => {
  const inThread = (resolved: boolean) => ({
    threads: read([aThread({ resolved })]),
    comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint') })]),
  })
  expect(actionOn({ facts: inThread(true) })).toEqual(MERGE)
  expect(actionOn({ facts: inThread(false) })).toEqual(needsAgent)
})
test("the program's own comment is no work, also when it writes as a bot", () => {
  const comments = read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('babysitter'), markerId: 'm' })])
  expect(actionOn({ facts: { ...BOT_COMMENT, comments }, history: { ours: new Set(['m']) } })).toEqual(RESOLVE)
})
test('a bot comment outside a thread is no work and stops no merge, also when it is edited after each push', () => {
  const report = (version: string) => ({ comments: read([aComment({ author: bot('lint'), version })]) })
  expect(actionOn({ facts: report('v1') })).toEqual(MERGE)
  expect(actionOn({ facts: report('v2'), history: { handled: new Map([['issue-1', 'v1']]) } })).toEqual(MERGE)
  expect(actionOn({ facts: report('v2'), rest: NO_JOBS })).toEqual(MERGE)
})
test.each<[string, Situation]>([
  ['a conflict', { facts: { mergeable: 'no' } }],
  ['a requested change', CHANGE],
  ['a bot comment', { facts: BOT_COMMENT }],
  ['a failed check', { facts: { failed: 1 } }],
])('%s on a branch that cannot be pushed to is a problem, not a job', (_, s) => {
  const blocked = { type: 'block', why: expect.stringMatching(/^(?!.*needs an agent).*cannot be pushed to/), retryAt: null }
  const facts = { ...s.facts, canPush: false }
  expect(on({ ...s, facts })).toMatchObject({ row: 14, action: blocked })
  // No agent could help, so there is no reason to wait for one.
  expect(on({ ...s, facts, rest: NO_JOBS })).toMatchObject({ row: 14, action: blocked })
})
test('a branch that cannot be pushed to still merges when nothing is left to do', () =>
  expect(actionOn({ facts: { canPush: false } })).toEqual(MERGE))
