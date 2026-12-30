// What agents may cost, and how many run at once.
import { expect, test } from 'vitest'
import { writer } from '../fakes/facts.js'
import { after, aStory, changing } from '../fakes/story.js'

test('a second pass over a PR that did not change starts no job', async () => {
  const s = await aStory()
  s.says(writer('rita'), 'wait for me', { id: 'issue-1', means: 'hold' })
  await s.start()
  await s.passes(1)
  expect(s.jobs()).toEqual(['read_comments'])
  s.engine()?.wake('a/app', 'all')
  await s.passes(120)
  expect(s.jobs()).toEqual(['read_comments'])
})

test('two PRs of one repo need an agent, and the second gets its own when the first is done', async () => {
  const s = await aStory({ prs: [7, 8] })
  const gate = Promise.withResolvers<void>()
  const change = (pr: number) => changing({ files: { 'src/a.ts': `${pr}\n` }, message: `fix: of ${pr}`, items: { [`issue-${pr}`]: ['fixed', 'Done.'] } })
  for (const pr of [7, 8]) s.says(writer('rita'), 'Please.', { id: `issue-${pr}`, means: 'change', pr })
  s.agents.willDo('change', after(gate.promise, change(7)), change(8))
  await s.start()
  while (!s.jobs().includes('change')) await s.passesMeanwhile(0)
  await s.passesMeanwhile(3)
  expect(s.jobs().filter((j) => j === 'change')).toHaveLength(1)
  expect(s.line(8)).toContain('waits for an agent')
  const before = s.fake.factsOf('a/app', 8)
  gate.resolve()
  await s.idle()
  await s.idle()
  expect(s.jobs().filter((j) => j === 'change')).toHaveLength(2)
  expect(s.fake.factsOf('a/app', 8).baseSha).toBe(before.baseSha)
  await s.passes(2)
  expect(s.happened()).toEqual(expect.arrayContaining(['#7 push fix: of 7', '#8 push fix: of 8']))
})

test('at the limit of the day the PR waits, the owner is told once, and the next day it goes on', async () => {
  const s = await aStory({ settings: '[defaults]\nsandbox = false\ndaily_limit_usd = 0.4\n' })
  s.says(writer('rita'), 'Please.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing({ files: { 'src/a.ts': '2\n' }, message: 'fix: it', items: { 'issue-1': ['fixed', 'Done.'] } }))
  await s.start()
  await s.passes(60)
  expect(s.jobs()).toEqual(['read_comments'])
  expect(s.events('limit.reached')).toMatchObject([{ pr: 7 }])
  expect(s.line()).toContain('waits for an agent')
  await s.passes(12 * 60)
  expect(s.happened()).toContain('push fix: it')
}, 60_000)
