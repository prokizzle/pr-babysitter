// A PR that conflicts with its base branch.
import { expect, test } from 'vitest'
import { aStory, changing, deciding, START } from '../fakes/story.js'

const LOCK = 'pnpm-lock.yaml'
const A = 'src/a.ts'
const TEST = 'src/a.test.ts'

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

const OF_THE_PR = "test('b', () => expect(b).toBe(1))\n"
const OF_MAIN = "test('c', () => expect(c).toBe(1))\n"

test('a resolution that takes the base version of a test file asks before the tests of the PR are lost', async () => {
  const s = await aStory({ files: { [TEST]: `${START[TEST]}${OF_THE_PR}` } })
  await s.git.mainGets({ [TEST]: `${START[TEST]}${OF_MAIN}` }, 'test: c', [7])
  s.agents.willDo('change', changing({ files: { [TEST]: `${START[TEST]}${OF_MAIN}` } }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['change', 'review_change'])
  // The new diff has nothing of it, so the reviewer needs the earlier one.
  expect(s.agents.asked().at(-1)?.run.prompt).toContain(`+${OF_THE_PR}`)
  expect(s.happened()).toEqual([])
  expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining("test('b'") })
  await s.answers({ choice: 'approve' })
  expect(s.happened()[0]).toBe('push a rebase')
})

test('a resolution that drops a test file of the PR asks before it is pushed', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n', 'src/b.test.ts': OF_THE_PR } })
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n', 'src/b.test.ts': null } }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['change', 'review_change'])
  expect(s.happened()).toEqual([])
  expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining('In src/b.test.ts: deleted test file.') })
})

test('a resolution that keeps only one of the two tests of the PR asks too', async () => {
  const second = "test('d', () => expect(d).toBe(1))\n"
  const s = await aStory({ files: { [TEST]: `${START[TEST]}${OF_THE_PR}${second}` } })
  await s.git.mainGets({ [TEST]: `${START[TEST]}${OF_MAIN}` }, 'test: c', [7])
  s.agents.willDo('change', changing({ files: { [TEST]: `${START[TEST]}${OF_MAIN}${second}` } }))
  await s.start()
  await s.passes(3)
  expect(s.agents.asked().at(-1)?.run.prompt).toContain(`+${OF_THE_PR}`)
  expect(s.happened()).toEqual([])
  expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining("test('b'") })
})

test('a change of the PR to a check that is gone after the resolution is looked at, also if no test is lost', async () => {
  const CONFIG = 'vitest.config.ts'
  const s = await aStory({ main: { [CONFIG]: 'lines: 80\n' }, files: { [CONFIG]: 'lines: 90\n' } })
  await s.git.mainGets({ [CONFIG]: 'lines: 85\n' }, 'test: more', [7])
  s.agents.willDo('change', changing({ files: { [CONFIG]: 'lines: 85\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['change', 'review_change'])
  expect(s.agents.asked().at(-1)?.run.prompt).toContain('+lines: 90')
})

test('tests of the PR that the base branch has by now are not lost', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n', [TEST]: `${START[TEST]}${OF_THE_PR}` } })
  await s.git.mainGets({ [A]: 'of main\n', [TEST]: `${START[TEST]}${OF_THE_PR}` }, 'feat: other', [7])
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['change'])
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})

test('tests of the PR in a file that the base branch renamed are not lost', async () => {
  const s = await aStory({ main: { [TEST]: `${START[TEST]}${OF_MAIN}` }, files: { [A]: 'of the PR\n', [TEST]: `${START[TEST]}${OF_MAIN}${OF_THE_PR}` } })
  await s.git.mainGets({ [A]: 'of main\n', [TEST]: null, 'src/new.test.ts': `${START[TEST]}${OF_MAIN}` }, 'feat: other', [7])
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.git.file(7, 'src/new.test.ts')).toContain(OF_THE_PR)
  expect(s.question()).toBeUndefined()
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})

test('a secret in a resolution stops the rebase at once, also if a later commit would take it out again', async () => {
  const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
  const s = await aStory({ files: { [A]: 'first\n' } })
  await s.pushes('olga', { [A]: 'second\n' }, 'feat: second')
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  s.agents.willDo('change', changing({ files: { [A]: `first ${SECRET}\n` } }), changing({ files: { [A]: 'both\n' } }))
  await s.start()
  await s.passes(5)
  expect(s.happened()).toEqual([])
  expect(s.jobs()).toEqual(['change'])
  expect(s.line()).toMatch(/^blocked: .*secret.*GitHub token/)
})

test('a fix after a refactor that finished the rebase does not count the lines of the base branch as new secrets', async () => {
  const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n', 'docs/example.txt': `${SECRET}\n` }, 'docs: an example', [7])
  s.agents.willDo('change', changing({ over: { needsRefactor: 'two files do one thing' } }), changing({ files: { [A]: 'fixed\n' }, message: 'fix: both' }))
  s.agents.willDo('refactor', changing({ files: { [A]: 'of both\n' }, over: { summary: 'One file now.' } }))
  await s.start()
  await s.passes(5)
  expect(s.jobs()).toEqual(['change', 'refactor', 'change'])
  expect(s.line()).not.toContain('secret')
  expect(s.happened()).toEqual(['push fix: both', expect.stringMatching(/^note: /), 'merge'])
  expect(s.git.log(7)).toEqual(['feat: change 7', 'fix: both'])
})

test('a secret of the fix itself is still found after such a refactor', async () => {
  const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ [A]: 'of main\n', 'docs/example.txt': `${SECRET}\n` }, 'docs: an example', [7])
  s.agents.willDo('change', changing({ over: { needsRefactor: 'two files do one thing' } }), changing({ files: { [A]: `fixed ${SECRET.replaceAll('B', 'C')}\n` } }))
  s.agents.willDo('refactor', changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(5)
  expect(s.happened()).toEqual([])
  expect(s.line()).toMatch(/^blocked: .*secret.*src\/a\.ts \(GitHub token\)/)
  expect(s.line()).not.toContain('docs/example.txt')
})

test('a snapshot of the PR that is gone after the resolution is looked at too', async () => {
  const SNAPSHOT = 'src/__snapshots__/a.snap'
  const s = await aStory({ main: { [SNAPSHOT]: 'one\n' }, files: { [SNAPSHOT]: 'two\n' } })
  await s.git.mainGets({ [SNAPSHOT]: 'three\n' }, 'feat: three', [7])
  s.agents.willDo('change', changing({ files: { [SNAPSHOT]: 'three\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['change', 'review_change'])
  expect(s.agents.asked().at(-1)?.run.prompt).toContain('+two')
})
