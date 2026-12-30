// What a crash can leave behind that no later step may build on.
import { basename } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Forge } from '../../src/core/ports.js'
import { outputOf } from '../../src/core/work-output.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import { writer } from '../fakes/facts.js'
import { mortal } from '../fakes/mortal.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, changing } from '../fakes/story.js'

vi.mock('../../src/sandbox/end-job.js', async (original) => ({ ...(await original<object>()), endJob: vi.fn() }))
beforeEach(() => { vi.mocked(endJob).mockReset().mockResolvedValue(0) })

const A = 'src/a.ts'
const USE_2 = { files: { [A]: 'export const a = 2\n' }, message: 'fix: use 2', items: { 'issue-1': ['fixed', 'Done.'] } } as const

test('the work goes on after a crash only when the check command from before the crash has ended', async () => {
  const s = await aStory({ settings: '[defaults]\ncheck_command = "true"\n' })
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing(USE_2))
  const first = mortal(s.journal, Infinity)
  const { update } = s.journal
  const spy = vi.spyOn(s.journal, 'update').mockImplementation((repo, pr, patch) => {
    update.call(s.journal, repo, pr, patch)
    if (typeof outputOf(patch.work ?? null)?.checkFolder === 'string') first.kill()
  })
  await s.start({ journal: first.journal })
  await s.passes(0)
  expect(first.isDead()).toBe(true)
  await s.stop()
  spy.mockRestore()
  const folder = basename(mustHave(outputOf(s.history().work)?.checkFolder, 'the folder of the check command'))
  // Only that one cannot be ended. A new check command could.
  vi.mocked(endJob).mockImplementation((mark) =>
    JSON.stringify(mark).includes(folder) ? Promise.reject(new JobNotEnded('one is left')) : Promise.resolve(0))
  await s.start()
  await s.passes(3)
  expect(s.happened()).toEqual([])
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
  await s.passes(16)
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  expect(s.jobs()).toEqual(['read_comments', 'change'])
})

test('no agent works in a worktree whose rebase a crash interrupted', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  const first = mortal(s.journal, Infinity)
  const forge: Forge = {
    ...s.forge,
    workspace: async (p) => {
      const result = await s.forge.workspace(p)
      if (p.op === 'rebase') first.kill()
      return result
    },
  }
  await s.start({ journal: first.journal, forge })
  await s.passes(0)
  expect(first.isDead()).toBe(true)
  await s.stop()
  // Now nothing has to be rebased any more.
  await s.git.mainLosesLast([7])
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing(USE_2))
  await s.start()
  await s.passes(5)
  expect(s.git.log(7)).toEqual(['feat: change 7', 'fix: use 2'])
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})
