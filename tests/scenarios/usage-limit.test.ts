// The usage limit of an agent's subscription is reached. The work waits or goes to the other agent.
import { expect, test } from 'vitest'
import { failedWith } from '../fakes/agent.js'
import { writer } from '../fakes/facts.js'
import { aStory, changing } from '../fakes/story.js'

const ASKED = { files: { 'src/a.ts': 'export const a = 2\n' }, message: 'fix: use 2', items: { 'issue-1': ['fixed', 'Done.'] } } as const

test.each([0, 0.3])('a plain request stays a plain request, and is done when the limit is over: the refused runs cost %s', async (usd) => {
  const s = await aStory()
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', ...Array.from({ length: 4 }, () => failedWith('unavailable', usd)), changing(ASKED))
  await s.start()
  await s.passes(90)
  expect(s.jobs()).toEqual(['read_comments', 'change', 'change', 'change', 'change', 'change'])
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})
test('the other agent does it if there is one', async () => {
  const s = await aStory({ settings: '[defaults]\nsandbox = false\n[[agent]]\nname = "claude"\nuse = "everything"\n[[agent]]\nname = "codex"\nuse = "everything"\n' })
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', failedWith('unavailable', 0.3), changing(ASKED))
  await s.start()
  await s.passes(10)
  expect(s.agents.asked().map((a) => a.agent).slice(1, 3)).toEqual(['claude', 'codex'])
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})
