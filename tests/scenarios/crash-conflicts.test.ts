// The program is killed after each step of a rebase that stops at conflicts twice.
import { test } from 'vitest'
import { killedAfterEachStep, LONG } from '../fakes/killed.js'
import { aStory, changing, type Story } from '../fakes/story.js'

const [A, TWO] = ['src/a.ts', 'pnpm-lock.yaml']

// Two commits of the PR conflict with the base branch.
const conflicts = async (): Promise<Story> => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.pushes('olga', { [TWO]: 'lock: of the PR\n' }, 'feat: second')
  await s.git.mainGets({ [A]: 'of main\n', [TWO]: 'lock: of main\n' }, 'feat: both', [7])
  s.agents.usually('change', async (run) => changing({ files: run.prompt.includes(TWO) ? { [TWO]: 'lock: of both\n' } : { [A]: 'of both\n' } })(run))
  return s
}

test('a kill after any step of a rebase with conflicts repeats nothing and leaves nothing out', () =>
  killedAfterEachStep(conflicts, ['push a rebase', 'merge']), LONG)
