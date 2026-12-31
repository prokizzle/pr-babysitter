// A program that starts again, or a PR that ends, while an agent has unfinished or finished work for it.
import { expect, test } from 'vitest'
import { writer } from '../fakes/facts.js'
import { after, aStory, changing } from '../fakes/story.js'

const A = 'src/a.ts'

const asked = async () => {
  const s = await aStory({ settings: '[defaults]\nsandbox = false\n' })
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  return s
}
const USE_2 = changing({ files: { [A]: 'export const a = 2\n' }, message: 'fix: use 2', items: { 'issue-1': ['fixed', 'Done.'] } })

test('finished work that was not pushed is checked and used after a restart, and not done again', async () => {
  const s = await asked()
  s.agents.willDo('change', USE_2)
  await s.start()
  while (s.events('job.done').length < 2) await s.passesMeanwhile(0)
  await s.stop()
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['read_comments', 'change'])
  expect(s.happened().slice(0, 2)).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.'])
})

test('a running job that nobody knows is forgotten at the start', async () => {
  const s = await aStory()
  s.journal.update('a/app', 7, { runningJob: { kind: 'change', jobId: 'gone' } })
  await s.start()
  await s.passes(1)
  expect(s.history().runningJob).toBeNull()
  expect(s.happened()).toEqual(['merge'])
})

test('a PR that is closed while an agent works loses its worktree only after the agent has ended', async () => {
  const s = await asked()
  const isDone = Promise.withResolvers<void>()
  s.agents.willDo('change', after(isDone.promise, USE_2))
  await s.start()
  while (!s.jobs().includes('change')) await s.passesMeanwhile(0)
  s.fake.change('a/app', 7, { state: 'closed' })
  await s.passesMeanwhile(2)
  expect(s.w.worktrees()).toHaveLength(1)
  isDone.resolve()
  await s.passes(2)
  expect(s.happened()).toEqual([])
  expect(s.w.worktrees()).toEqual([])
})
