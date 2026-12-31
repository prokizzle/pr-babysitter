// The program is killed after each step of a fix that needs a refactor first.
import { test } from 'vitest'
import type { Ci } from '../fakes/git-forge.js'
import { killedAfterEachStep, LONG } from '../fakes/killed.js'
import { aStory, changing, diagnosing, type Story } from '../fakes/story.js'

const [A, ONE] = ['src/a.ts', 'src/one.ts']

// A check fails because of the structure of the code.
const refactor = async (): Promise<Story> => {
  const ci: Ci = (file) => ({ test: file(A)?.includes('= 2') === true ? 'passed' : 'failed' })
  const s = await aStory({ ci, settings: '[defaults]\nsandbox = false\ncheck_command = "true"\n' })
  s.agents.usually('diagnose_ci', diagnosing({ needsRefactor: true, cause: 'two files do one thing' }))
  s.agents.usually('refactor', changing({ files: { [ONE]: 'one\n' }, message: 'refactor: one file', over: { summary: 'Both files are one now.' } }))
  s.agents.usually('change', changing({ files: { [A]: 'export const a = 2\n' }, message: 'fix: count to 2' }))
  return s
}

test('a kill after any step of a refactor and its fix repeats nothing and leaves nothing out', () =>
  killedAfterEachStep(refactor, [
    'push refactor: one file, fix: count to 2',
    'note: This PR also changes the structure of the code, because no small change could solve a problem in it. Both files are one now.', 'merge',
  ]), LONG)
