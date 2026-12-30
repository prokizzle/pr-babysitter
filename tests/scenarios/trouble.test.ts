// Things that go wrong while an agent's work is on its way, and how the PR still gets on.
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { beforeEach, expect, test, vi } from 'vitest'
import type { Forge, WorkspaceRequest, WorkspaceResult } from '../../src/core/ports.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import { failedWith } from '../fakes/agent.js'
import { aComment, read, writer } from '../fakes/facts.js'
import { mortal } from '../fakes/mortal.js'
import { after, aStory, changing, diagnosing, reviewing, type Story, type StoryOptions } from '../fakes/story.js'

vi.mock('../../src/sandbox/end-job.js', async (original) => ({ ...(await original<object>()), endJob: vi.fn() }))
beforeEach(() => { vi.mocked(endJob).mockReset().mockResolvedValue(0) })

const A = 'src/a.ts'
const TEST = 'src/a.test.ts'
const USE_2 = { files: { [A]: 'export const a = 2\n' }, message: 'fix: use 2', items: { 'issue-1': ['fixed', 'Done.'] } } as const
const asked = async (o: StoryOptions = {}) => {
  const s = await aStory(o)
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  return s
}
// The script of the workflow answers otherwise for this step, until it is told to be good again.
const failing = (s: Story, op: WorkspaceRequest['op'], answer: () => WorkspaceResult) => {
  let isBad = true
  const forge: Forge = { ...s.forge, workspace: async (p) => (isBad && p.op === op ? answer() : s.forge.workspace(p)) }
  return { forge, getsBetter: () => { isBad = false } }
}
const stopped = (detail: string) => (): WorkspaceResult => ({ status: 'stopped', path: null, headSha: null, detail })

test.each<[string, () => WorkspaceResult]>([
  ['is refused', stopped('the remote is busy')],
  ['gets no answer', () => { throw new Error('the remote is busy') }],
])('a push that %s is tried again later, with the same commit', async (_, answer) => {
  const s = await asked()
  s.agents.willDo('change', changing(USE_2))
  const push = failing(s, 'push', answer)
  await s.start({ forge: push.forge })
  await s.passes(1)
  expect(s.line()).toContain('the remote is busy')
  expect(s.happened()).toEqual([])
  push.getsBetter()
  await s.passes(5)
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  expect(s.jobs()).toEqual(['read_comments', 'change'])
})

test('without a worktree no agent starts to change code, and one that only reads does without', async () => {
  const s = await asked({ ci: () => ({ test: 'failed' }) })
  const start = failing(s, 'start', stopped('the disk is full'))
  s.agents.willDo('change', changing(USE_2))
  await s.start({ forge: start.forge })
  await s.passes(1)
  expect(s.jobs()).toEqual(['read_comments'])
  expect(s.line()).toContain('the disk is full')
  s.fake.change('a/app', 7, { comments: read([]) })
  await s.passes(3)
  expect(s.jobs()).toContain('diagnose_ci')
  expect(s.jobs()).not.toContain('change')
})

test('a log that cannot be read is asked for again after a while', async () => {
  const s = await aStory({ ci: (file) => ({ test: file(A)?.includes('= 2') === true ? 'passed' : 'failed' }) })
  let isBad = true
  s.fake.beforeCall(({ method }) => { if (isBad && method === 'saveLog') throw new Error('not found') })
  s.agents.willDo('diagnose_ci', diagnosing())
  s.agents.willDo('change', changing({ ...USE_2, items: {} }))
  await s.start()
  await s.passes(0)
  expect(s.jobs()).toEqual([])
  expect(s.line()).toContain('the log of the check cannot be read')
  isBad = false
  await s.passes(5)
  expect(s.happened()).toEqual(['push fix: use 2', 'merge'])
})

test('a comment that is edited while an agent works gets an answer to what it says now, and none to what it said', async () => {
  const s = await asked()
  const isEdited = Promise.withResolvers<void>()
  s.agents.willDo('change', after(isEdited.promise, changing(USE_2)), changing({ ...USE_2, files: { [A]: 'export const a = 3\n' }, message: 'fix: use 3' }))
  await s.start()
  while (!s.jobs().includes('change')) await s.passesMeanwhile(0)
  s.fake.change('a/app', 7, { comments: read([aComment({ id: 'issue-1', author: writer('rita'), body: 'Please use 3.', version: 'v2' })]) })
  isEdited.resolve()
  await s.passes(5)
  expect(s.jobs()).toEqual(['read_comments', 'change', 'read_comments', 'change'])
  expect(s.happened()).toEqual(['push fix: use 2', 'push fix: use 3', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})

test('a worktree in which an agent put a repository of its own is thrown away before git looks at it', async () => {
  const s = await asked()
  s.agents.willDo('change', async (run) => {
    if (run.cwd === '') throw new Error('it has no folder')
    rmSync(join(run.cwd, '.git'))
    mkdirSync(join(run.cwd, '.git'))
    return changing(USE_2)(run)
  }, changing(USE_2))
  await s.start()
  await s.passes(3)
  expect(s.events('job.failed')).toMatchObject([{ reason: expect.stringContaining('.git') }])
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})

// The marks of a check command are in a folder of its own.
const checkStillRuns = () => vi.mocked(endJob).mockImplementation((mark) =>
  JSON.stringify(mark).includes('/bsc-') ? Promise.reject(new JobNotEnded('one is left')) : Promise.resolve(0))

const CHECKED = '[defaults]\ncheck_command = "true"\n'
// Both leave a check command that may still run. The second one is a program that is killed while it runs.
const leftByAnError = async (s: Story, forge: Forge) => {
  checkStillRuns()
  await s.start({ forge })
  await s.passes(0)
}
const leftByACrash = async (s: Story, forge: Forge) => {
  const first = mortal(s.journal, Infinity)
  const { update } = s.journal
  const spy = vi.spyOn(s.journal, 'update').mockImplementation((repo, pr, patch) => {
    update.call(s.journal, repo, pr, patch)
    if (/"checkFolder":"/.test(JSON.stringify(patch.work?.output ?? null))) first.kill()
  })
  await s.start({ journal: first.journal, forge })
  await s.passes(0)
  expect(first.isDead()).toBe(true)
  await s.stop()
  spy.mockRestore()
  checkStillRuns()
}
const pushedTo = async (s: Story) => { await s.pushes('olga', { 'src/x.ts': 'x\n' }) }
const closed = async (s: Story) => { s.fake.change('a/app', 7, { state: 'closed' }) }

test.each([
  ['an error, and somebody pushes', leftByAnError, pushedTo], ['an error, and the PR is closed', leftByAnError, closed],
  ['a crash, and somebody pushes', leftByACrash, pushedTo], ['a crash, and the PR is closed', leftByACrash, closed],
] as const)('a check command that may still run after %s keeps everybody out of the worktree until it has ended', async (_, isLeft, happens) => {
  const s = await asked({ settings: CHECKED })
  s.agents.willDo('change', changing(USE_2), changing(USE_2))
  let steps: readonly string[] = []
  const forge: Forge = { ...s.forge, workspace: async (p) => { steps = [...steps, p.op]; return s.forge.workspace(p) } }
  await isLeft(s, forge)
  await happens(s)
  steps = []
  if (isLeft === leftByACrash) await s.start({ forge })
  await s.passes(3)
  expect(steps).toEqual([])
  expect(s.w.worktrees()).toHaveLength(1)
  expect(s.events('repo.problem').map((e) => e.reason)).toEqual([expect.stringContaining('A check command may still run')])
  vi.mocked(endJob).mockReset().mockImplementation((mark) => {
    if (JSON.stringify(mark).includes('/bsc-')) steps = [...steps, 'ended']
    return Promise.resolve(0)
  })
  await s.passes(16)
  expect(steps.slice(0, 2)).toEqual(['ended', 'discard'])
  expect(s.w.worktrees()).toEqual([])
  expect(s.history().work).toBeNull()
  expect(s.events('clean_up.done')).toHaveLength(1)
})

test('while a check command may still run, nothing touches the worktree, and the owner is told', async () => {
  const s = await asked({ settings: CHECKED })
  s.agents.willDo('change', changing(USE_2))
  checkStillRuns()
  await s.start()
  await s.passes(5)
  expect(s.happened()).toEqual([])
  expect(s.w.worktrees()).toHaveLength(1)
  expect(s.events('repo.problem').map((e) => e.reason)).toEqual([expect.stringContaining('may still run')])
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
  await s.passes(16)
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  expect(s.jobs()).toEqual(['read_comments', 'change'])
})

test('a review that cannot be read is asked for again, and the change waits for it', async () => {
  const s = await asked()
  s.agents.willDo('change', changing({ ...USE_2, files: { [TEST]: "test('a', () => expect(a).toBe(2))\n" } }))
  s.agents.willDo('review_change', failedWith('time'), reviewing())
  await s.start()
  await s.passes(0)
  expect(s.happened()).toEqual([])
  await s.passes(4)
  expect(s.jobs()).toEqual(['read_comments', 'change', 'review_change', 'review_change'])
  expect(s.happened()[0]).toBe('push fix: use 2')
})

const MANY = Array.from({ length: 12 }, (_, n) => `test('${n}', () => expect(${n}).toBe(${n}))\n`)

test('what the PR itself did to a test is no matter of the agent that resolves its conflicts', async () => {
  const s = await aStory({ main: { [TEST]: MANY.join('') }, files: { [TEST]: MANY.with(0, '').with(11, "test('11', () => expect(11).toBe(1))\n").join('') } })
  await s.git.mainGets({ [TEST]: MANY.with(11, "test('11', () => expect(11).toBe(2))\n").join('') }, 'test: other', [7])
  s.agents.willDo('change', changing({ files: { [TEST]: MANY.with(0, '').with(11, "test('11', () => expect(11).toBe(3))\n").join('') } }))
  await s.start()
  await s.passes(3)
  expect(s.question()).toBeUndefined()
  expect(s.jobs()).toEqual(['change', 'review_change'])
  expect(s.happened()).toEqual(['push a rebase', 'merge'])
})

test('a PR with a merge in it is not rebased but merged with its base branch, and conflicts are resolved in that', async () => {
  const s = await aStory({ files: { [A]: 'of the PR\n' } })
  await s.git.mainGets({ 'src/x.ts': 'x\n' }, 'feat: x', [7])
  await s.git.mergesMain(7, writer('olga'))
  await s.git.mainGets({ [A]: 'of main\n' }, 'feat: other', [7])
  s.agents.willDo('change', changing({ files: { [A]: 'of both\n' } }))
  await s.start()
  await s.passes(3)
  expect(s.git.file(7, A)).toBe('of both\n')
  expect(s.happened()).toHaveLength(2)
  expect(s.git.log(7).filter((m) => m.startsWith('Merge'))).toHaveLength(2)
})
