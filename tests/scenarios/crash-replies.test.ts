// The program is killed after each step of two changes that others asked for: while an agent works, between its answer
// and its commit, before and after the push, and between two replies.
import { test } from 'vitest'
import { bot, writer } from '../fakes/facts.js'
import { killedAfterEachStep, LONG } from '../fakes/killed.js'
import { aStory, changing, type Story } from '../fakes/story.js'

const A = 'src/a.ts'

// A person asks for a change outside a thread, and a bot in one.
const comments = async (): Promise<Story> => {
  const s = await aStory()
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.says(bot('lint'), 'Name it b.', { id: 'inline-2', inThread: true })
  s.agents.usually('change', async (run) => {
    const isBot = run.prompt.includes('Name it b.')
    const id = isBot ? 'inline-2' : 'issue-1'
    return changing({ files: { [A]: isBot ? 'export const b = 2\n' : 'export const a = 2\n' }, message: isBot ? 'fix: name it b' : 'fix: use 2', items: { [id]: ['fixed', 'Done.'] } })(run)
  })
  return s
}

test('a kill after any step of a change with replies repeats nothing and leaves nothing out', () =>
  killedAfterEachStep(comments, [
    'push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.',
    'push fix: name it b', 'reply to inline-2: Fixed in <sha>. Done.', 'resolve thread-inline-2', 'merge',
  ]), LONG)
