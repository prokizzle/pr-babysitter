// What the core cannot decide yet, or should never do.
import { afterEach, expect, test, vi } from 'vitest'
import type { Action } from '../../src/core/actions.js'
import { HEAD, MINUTE } from '../fakes/facts.js'
import { aWorld, APP } from '../fakes/engine.js'

const decided = vi.hoisted(() => ({ action: null as unknown }))
vi.mock('../../src/core/decide.js', async (original) => {
  const { decide } = await original<typeof import('../../src/core/decide.js')>()
  return { decide: (i: Parameters<typeof decide>[0]) => (decided.action === null ? decide(i) : { action: decided.action, reason: 'r', row: 14 }) }
})
afterEach(() => { decided.action = null })

test.each<Action>([
  { type: 'work', workId: 'w', step: 'push' },
  { type: 'job', job: { kind: 'change', problem: 'p', tier: 'mid', input: null, vendor: 'any', attempt: 1 } },
  { type: 'ask', question: { situation: 'product_decision', subject: null, problem: 'p', text: 't', proposal: null, patchId: null, headSha: HEAD, canBeAlways: true } },
])('an action that nothing can carry out is reported, and not left out without a word: $type', async (action) => {
  const w = aWorld()
  w.fake.addPr(APP)
  decided.action = action
  await w.start()
  expect(w.journal.since(0, ['repo.problem'])).toMatchObject([{ pr: 7, reason: expect.stringContaining(action.type) }])
  expect(w.fake.effects()).toEqual([])
})

test.each(['push', 'answer'] as const)('a watch-only repo never gets the step %s of finished work', async (step) => {
  const w = aWorld()
  w.config.saveRepos([w.watched(APP, { mode: 'watch-only' })])
  w.fake.addPr(APP)
  decided.action = { type: 'work', workId: 'w', step }
  await w.start()
  expect(w.types()).toContain(`would.${step}`)
  expect(w.journal.since(0, ['repo.problem'])).toEqual([])
})

test('a PR that never comes to rest is left until the next minute', async () => {
  const w = aWorld()
  w.fake.addPr(APP)
  w.fake.beforeCall(({ method }) => { if (method === 'facts') w.fake.moveHead(APP, 7) })
  decided.action = { type: 'refresh' }
  const e = await w.start()
  const looks = w.fake.calls('facts').length
  expect(looks).toBeLessThan(100)
  expect(e.status().repos[0]?.prs[0]?.line).toBe('keeps changing, and is looked at again')
  await w.time.pass(MINUTE)
  expect(w.fake.calls('facts').length).toBeGreaterThan(looks)
})
