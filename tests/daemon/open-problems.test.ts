// What is wrong for longer is in the status and in every summary, until it is over.
import { rmSync } from 'node:fs'
import { expect, test } from 'vitest'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import type { Engine } from '../../src/daemon/engine.js'
import { afterwards } from '../fakes/babysit.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { MINUTE, NOW } from '../fakes/facts.js'
import { ONLY_CLAUDE } from '../fakes/jobs.js'

const DAY = 24 * 60 * MINUTE
const wrong = (w: World, key: string, reason: string, repo = '', at = NOW) =>
  w.journal.append({ at, repo, pr: null, type: repo === '' ? 'program.problem' : 'repo.problem', actionId: null, reason, data: { key } })
const over = (w: World, key: string) =>
  w.journal.append({ at: NOW, repo: '', pr: null, type: 'problem.over', actionId: null, reason: 'the problem is over', data: { key } })
const reasons = (e: Engine) => e.status().problems.map((p) => p.reason)

test('the status has each one that is open, with the time at which it began', async () => {
  const w = aWorld(ONLY_CLAUDE)
  wrong(w, 'agent claude', 'the agent claude cannot be used: before', '', NOW - 5)
  over(w, 'agent claude')
  wrong(w, 'agent claude', 'the agent claude cannot be used: now', '', NOW - 3)
  wrong(w, 'no key is known to this one', 'odd', 'b/removed')
  const e = await w.start()
  expect(e.status().problems).toEqual([{ repo: '', pr: null, reason: 'the agent claude cannot be used: now', since: NOW - 3 }])
  over(w, 'agent claude')
  expect(e.status().problems).toEqual([])
})
test('an agent that the owner turned off is no problem any more', async () => {
  const w = aWorld(ONLY_CLAUDE)
  for (const key of ['agent codex', 'login of agent codex', 'service of agent codex', 'agent claude']) wrong(w, key, key)
  expect(reasons(await w.start())).toEqual(['agent claude'])
})
test('what is wrong with an automatic agent is told only for all of them together', async () => {
  const w = aWorld()
  // From the time when the owner still named them.
  for (const key of ['agent codex', 'login of agent claude', 'usable agent']) wrong(w, key, key)
  // No PR waits for an agent, and nothing is known against one.
  expect(reasons(await w.start())).toEqual([])
})
test('a refusal is shown for an hour after the last one, although the problem was told only at the first', async () => {
  const w = aWorld()
  const refused = (agent: string, at: number) =>
    w.journal.append({ at, repo: '', pr: null, type: 'agent.refused', actionId: null, reason: 'full', data: { agent } })
  wrong(w, 'service of agent claude', 'claude is full', '', NOW - DAY)
  refused('claude', NOW - DAY)
  refused('claude', NOW - 60 * MINUTE)
  refused('codex', NOW)
  const e = await w.start()
  expect(reasons(e)).toEqual([])
  refused('claude', NOW - 59 * MINUTE)
  expect(reasons(e)).toEqual(['claude is full'])
})
test('a clone that is gone is in the summary of every day, until it is back', async () => {
  const w = aWorld()
  const e = await w.start()
  rmSync(w.watched().path, { recursive: true })
  const summaries = startSummaries({ journal: w.journal, config: w.config, engine: e, clock: w.time.clock, log: () => {}, zone: 'UTC' })
  afterwards(() => summaries.stop())
  await w.time.pass(3 * DAY)
  const sent = w.journal.since(0, ['summary.ready'])
  expect(sent.length).toBeGreaterThanOrEqual(3)
  for (const { data } of sent.slice(-2)) expect(data).toMatchObject({ body: expect.stringMatching(/^babysit cannot work: a\/app: The clone .* is not there \(since 2026-12-30\)\.$/m) })
}, 60_000)
