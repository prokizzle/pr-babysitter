// A PR that conflicts with its base branch.
import { expect, test } from 'vitest'
import { aStory, changing, deciding } from '../fakes/story.js'

const LOCK = 'pnpm-lock.yaml'
const A = 'src/a.ts'

test('a conflict in a lock file is regenerated and pushed as part of the rebase', async () => {
  const s = await aStory({ files: { [LOCK]: 'lock: of the PR\n' } })
  await s.git.mainGets({ [LOCK]: 'lock: of main\n' }, 'chore: lock', [7])
  s.agents.willDo('change', changing({ files: { [LOCK]: 'lock: of both\n' }, message: 'chore: lock again' }))
  await s.start()
  await s.passes(12)
  expect(s.agents.asked()[0]?.run.prompt).toContain(LOCK)
  expect(s.git.log(7)).toEqual(['feat: change 7'])
  expect(s.git.file(7, LOCK)).toBe('lock: of both\n')
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})

test('two commits that conflict are two problems, each with its own attempts, and are pushed together', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.pushes('olga', { [LOCK]: 'lock: of the PR\n' }, 'feat: second')
  await s.git.mainGets({ [A]: 'of main\n', [LOCK]: 'lock: of main\n' }, 'feat: both', [7])
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n' } }), changing({ files: { [LOCK]: 'lock: of both\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.git.log(7)).toEqual(['feat: change 7', 'feat: second'])
  expect(s.git.file(7, A)).toBe('of both\n')
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
  expect([...s.history().attempts].filter(([p]) => p.includes('conflict')).map(([, n]) => n)).toEqual([1, 1])
})

const semantic = { hardCall: { situation: 'semantic_conflict', question: 'Which of the two?' } }

test('a semantic conflict is a hard call. Two agents decide it, and it is carried out', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  s.agents.willDo('change', changing({ over: semantic }), changing({ files: { [A]: 'of both\n' } }))
  s.agents.willDo('decide', deciding('keep both'))
  await s.start()
  await s.passes(12)
  expect(s.jobs()).toEqual(['change', 'decide', 'check_decision', 'change'])
  expect(s.agents.asked().at(-1)?.run.prompt).toContain('- keep both')
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})

test('a semantic conflict waits for the owner if the owner wants that, with the change ready', async () => {
  const s = await aStory({ settings: '[defaults]\nsandbox = false\n[autonomy.situations]\nsemantic_conflict = "ask-me"\n', files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  s.agents.willDo('change', changing({ over: semantic }), changing({ files: { [A]: 'of both\n' } }))
  s.agents.willDo('decide', deciding('keep both'))
  await s.start()
  await s.passes(5)
  expect(s.question()).toMatchObject({ situation: 'semantic_conflict' })
  expect(s.happened()).toEqual([])
  expect(s.w.worktrees()).toHaveLength(1)
  await s.answers({ choice: 'approve' })
  expect(s.happened()[0]).toBe('push a rebase')
  expect(s.git.file(7, A)).toBe('of both\n')
})

test('a file that keeps its conflict marks is not pushed', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  const lazy = changing({ files: { [A]: '<<<<<<< HEAD\nof main\n=======\nof the PR\n>>>>>>> x\n' } })
  s.agents.willDo('change', lazy, changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.agents.asked().at(-1)?.run.prompt).toContain('conflict marks')
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})
