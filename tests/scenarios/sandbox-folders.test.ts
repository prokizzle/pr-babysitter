// The folders that the owner opened or closed reach the agents and the check command.
import { mkdirSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'
import { expect, test } from 'vitest'
import { writer } from '../fakes/facts.js'
import { aStory, changing } from '../fakes/story.js'

test('what the owner closed is closed to the agent and to the check command', async () => {
  const s = await aStory({ settings: '[defaults]\ncheck_command = "cat ~/.config/acme/token"\n[sandbox]\nclosed = ["~/.config/acme"]\n' })
  const token = join(homedir(), '.config/acme/token')
  mkdirSync(dirname(token), { recursive: true })
  writeFileSync(token, 'decoy')
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing({ files: { 'src/a.ts': 'export const a = 2\n' }, items: { 'issue-1': ['fixed', 'Done.'] } }))
  await s.start()
  await s.passes(2)
  for (const { run } of s.agents.asked()) expect(run.denyRead).toContain(join(homedir(), '.config/acme'))
  expect(s.happened()).toEqual([])
  expect(JSON.stringify(s.w.journal.since(0))).toMatch(/token: Operation not permitted/)
})
