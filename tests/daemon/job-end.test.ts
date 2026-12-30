// How a job ends, however its agent ended. The end of its processes is played here; jobs-leftover.test.ts has real ones.
import { existsSync, readdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { AgentRun } from '../../src/core/ports.js'
import { PluginError } from '../../src/daemon/plugin-host.js'
import * as guard from '../../src/daemon/worktree-guard.js'
import { endJob, JobNotEnded } from '../../src/sandbox/end-job.js'
import * as unlock from '../../src/sandbox/unlock-folder.js'
import { ANSWERS, answered, DOWN, failedWith } from '../fakes/agent.js'
import { jobsWorld, type JobsWorld } from '../fakes/jobs.js'
import { REPO } from '../fakes/journal.js'
import { mustHave } from '../fakes/must-have.js'
import { aWorktree } from '../fakes/worktree.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
vi.mock(import('../../src/daemon/worktree-guard.js'), { spy: true })
vi.mock(import('../../src/sandbox/unlock-folder.js'), { spy: true })
beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const markOf = ({ denyRead }: AgentRun) => dirname(mustHave(denyRead.find((p) => p.endsWith('/closed')), 'the folder of the job'))
const history = (w: JobsWorld) => w.journal.history(REPO, 7)

describe('the end of a job', () => {
  const inOrder = (w: JobsWorld) => {
    vi.mocked(endJob).mockImplementation(async () => (w.agents.note('endJob'), 0))
    vi.mocked(guard.guardWorktree).mockImplementation(async () => w.agents.note('guard'))
  }
  test('the mark is in the journal before the agent runs', async () => {
    const w = jobsWorld()
    w.agents.answerNext(async (run) => {
      expect(w.journal.unfinished()).toMatchObject([{ type: 'job', actionId: 'job-1', data: { kind: 'change', folder: dirname(markOf(run)), worktree: w.w.tree } }])
      return answered(ANSWERS.change)
    })
    expect(await w.run('change')).toMatchObject({ is: 'done' })
  })
  test.each([
    ['returned', answered(ANSWERS.change)], ['failed', failedWith('crash')], ['crashed', new PluginError('down', 'it was ended by SIGKILL')],
  ])('after it %s: first the agent and its processes, then the sandbox, then the guard', async (_, answer) => {
    const w = jobsWorld()
    inOrder(w)
    w.agents.answerNext(answer)
    await w.run('change')
    expect(w.agents.events().slice(0, 5)).toEqual(['guard', 'start claude', 'run claude', 'stop claude', 'endJob'])
    if (!(answer instanceof Error) && answer.ok) expect(w.agents.events()[5]).toBe('guard')
    vi.mocked(guard.guardWorktree).mockReset()
  })
  test('if something may still run, nothing is given back, the worktree is left alone, and the PR stays closed to everybody', async () => {
    const w = jobsWorld()
    vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
    expect(await w.run('change')).toEqual({ is: 'not_ended', detail: 'one is left' })
    expect(w.stored()).toEqual([])
    expect(existsSync(w.w.tree)).toBe(true)
    // Only the look before the job.
    expect(guard.guardWorktree).toHaveBeenCalledOnce()
    expect(history(w).runningJob).toMatchObject({ jobId: 'job-1' })
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringContaining('one is left') }])
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'busy' })
    // It cost something all the same.
    expect(w.spent().usd).toBe(0.5)
    // Later it can be ended.
    vi.mocked(endJob).mockResolvedValue(0)
    const lost: unknown[] = []
    await w.jobs.recover((l) => void lost.push(l))
    expect(lost).toMatchObject([{ repo: REPO, pr: 7, kind: 'change', problem: expect.any(String), jobId: 'job-1', isWorktreeGone: true }])
    expect(history(w).runningJob).toBeNull()
    expect(existsSync(w.w.tree)).toBe(false)
    expect(w.events('problem.over')).toHaveLength(1)
    // It is not counted twice.
    expect(w.spent().usd).toBe(0.5)
  })
  test('if something may still run, not even the CI log is taken out of the worktree', async () => {
    const w = jobsWorld()
    vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
    const files = () => readdirSync(w.w.tree).sort()
    let during: readonly string[] = []
    w.agents.answerNext(async () => {
      during = files()
      return answered(ANSWERS.diagnose_ci)
    })
    expect(await w.run('diagnose_ci')).toMatchObject({ is: 'not_ended' })
    expect(during.some((name) => name.startsWith('babysit-ci-'))).toBe(true)
    expect(files()).toEqual(during)
  })
  test('that is so too when the journal failed after the run', async () => {
    const w = jobsWorld()
    vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
    vi.spyOn(w.journal, 'addSpend').mockImplementation(() => { throw new Error('the disk is full') })
    expect(await w.run('diagnose_ci')).toEqual({ is: 'not_ended', detail: 'one is left (after: the disk is full)' })
    expect(readdirSync(w.w.tree).some((name) => name.startsWith('babysit-ci-'))).toBe(true)
  })
  test.each(['change', 'diagnose_ci'] as const)('after a cancel of %s the worktree is thrown away', async (kind) => {
    const w = jobsWorld()
    const stop = new AbortController()
    w.agents.answerNext(async () => {
      stop.abort()
      throw new PluginError('cancelled', 'run was cancelled')
    })
    expect(await w.run(kind, { signal: stop.signal })).toEqual({ is: 'cancelled', isWorktreeGone: true })
    expect(existsSync(w.w.tree)).toBe(false)
    expect(w.agents.events()).toEqual(['start claude', 'run claude', 'stop claude'])
    expect(endJob).toHaveBeenCalled()
    // Nobody knows what it cost.
    expect(w.spent()).toEqual({ usd: 5, estimated: true })
  })
  test('a job that was cancelled before it began leaves no trace', async () => {
    const w = jobsWorld()
    expect(await w.run('change', { signal: AbortSignal.abort() })).toEqual({ is: 'cancelled', isWorktreeGone: false })
    expect([existsSync(w.w.tree), w.events('job'), w.spent().usd]).toEqual([true, [], 0])
  })
  test('a cancel while the login is checked ends it before the agent runs', async () => {
    const w = jobsWorld()
    const stop = new AbortController()
    w.agents.says('claude', () => (stop.abort(), { ok: true, problems: [] }))
    expect(await w.run('change', { signal: stop.signal })).toEqual({ is: 'cancelled', isWorktreeGone: false })
    expect([w.agents.asked(), w.events('job'), existsSync(w.w.tree)]).toEqual([[], [], true])
  })
  test('a worktree that cannot be removed is told in the log, and is not used either', async () => {
    const w = jobsWorld()
    vi.mocked(unlock.unlockFolder).mockRejectedValueOnce(new Error('no permission'))
    w.agents.answerNext(failedWith('time'))
    expect(await w.run('change')).toMatchObject({ is: 'failed', isWorktreeGone: true })
    expect(w.logged()).toEqual([expect.stringContaining('no permission')])
  })
  test('after a plugin was killed the worktree is thrown away, also by a job that only read', async () => {
    const w = jobsWorld()
    w.agents.answerNext(DOWN)
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'crash', isWorktreeGone: true })
    expect(existsSync(w.w.tree)).toBe(false)
  })
  test('a worktree that was tampered with is thrown away, and the output with it', async () => {
    const w = jobsWorld()
    w.agents.answerNext(async () => {
      w.w.plant('lib')
      return answered(ANSWERS.change)
    })
    expect(await w.run('change')).toMatchObject({ is: 'failed', why: 'worktree', detail: expect.stringContaining('lib/.git'), isWorktreeGone: true })
    expect(existsSync(w.w.tree)).toBe(false)
    expect(existsSync(w.w.mark)).toBe(false)
    // Nor does another job start there.
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'worktree' })
    expect(w.agents.asked()).toHaveLength(1)
  })
  test('what a failed change left in the worktree is thrown away, and what a job only read stays', async () => {
    const w = jobsWorld()
    w.agents.answerNext(failedWith('time'), failedWith('budget'))
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'time', isWorktreeGone: false })
    expect(existsSync(w.w.tree)).toBe(true)
    expect(await w.run('change')).toMatchObject({ is: 'failed', why: 'budget', detail: 'it says budget', isWorktreeGone: true })
    expect(existsSync(w.w.tree)).toBe(false)
  })
})

describe('after a crash of the program', () => {
  const crashed = (over: object = {}) => {
    const w = jobsWorld()
    const folder = join(w.w.root, 'bsj-lost')
    const data = { kind: 'change', problem: 'p', folder, worktree: w.w.tree, isSandboxed: true, limitUsd: 5, day: '2026-12-30', isCounted: false, ...over }
    w.journal.intend({ id: 'lost-1', repo: REPO, pr: 7, type: 'job', reason: 'x', data })
    w.journal.update(REPO, 7, { runningJob: { kind: 'change', jobId: 'lost-1' } })
    return { ...w, folder }
  }
  test('its processes are ended before anything else touches the worktree', async () => {
    const w = crashed()
    vi.mocked(endJob).mockImplementation(async (mark) => {
      expect(mark.closed).toBe(join(w.folder, 'mark/closed'))
      expect(existsSync(w.w.tree)).toBe(true)
      return 1
    })
    const store = vi.fn()
    await w.jobs.recover(store)
    expect(endJob).toHaveBeenCalledOnce()
    expect(store).toHaveBeenCalledWith({ repo: REPO, pr: 7, kind: 'change', problem: 'p', jobId: 'lost-1', isWorktreeGone: true })
    expect(existsSync(w.w.tree)).toBe(false)
    expect(existsSync(w.folder)).toBe(false)
    expect(w.journal.unfinished()).toEqual([])
    expect(w.spent()).toEqual({ usd: 5, estimated: true })
    await w.jobs.recover(store)
    expect(store).toHaveBeenCalledOnce()
  })
  test('if they cannot be ended, everything stays as it is, and it is said once', async () => {
    const w = crashed()
    vi.mocked(endJob).mockRejectedValue(new JobNotEnded('one is left'))
    const store = vi.fn()
    await w.jobs.recover(store)
    await w.jobs.recover(store)
    expect(store).not.toHaveBeenCalled()
    expect(existsSync(w.w.tree)).toBe(true)
    expect(history(w).runningJob).not.toBeNull()
    expect(w.journal.unfinished()).toHaveLength(1)
    expect(w.events('program.problem')).toHaveLength(1)
  })
  test('a job without a sandbox has no mark to look for', async () => {
    const w = crashed({ isSandboxed: false, worktree: null })
    const store = vi.fn()
    await w.jobs.recover(store)
    expect(endJob).not.toHaveBeenCalled()
    expect(store).toHaveBeenCalledWith(expect.objectContaining({ isWorktreeGone: false }))
  })
  test('a job that runs now is not one that was lost, and other actions are left alone', async () => {
    const w = jobsWorld()
    w.journal.intend({ id: 'other', repo: REPO, pr: 7, type: 'refresh', reason: 'x', data: null })
    const store = vi.fn()
    w.agents.answerNext(async () => {
      await w.jobs.recover(store)
      return answered(ANSWERS.decide)
    })
    expect(await w.run('decide')).toMatchObject({ is: 'done' })
    expect(store).not.toHaveBeenCalled()
    expect(w.journal.unfinished()).toHaveLength(1)
  })
  test('an entry that cannot be read is told', async () => {
    const w = crashed({ folder: 5 })
    await w.jobs.recover(vi.fn())
    expect(w.events('program.problem')).toHaveLength(1)
    expect(endJob).not.toHaveBeenCalled()
  })
  test('only a folder of a job is ever deleted', async () => {
    const { root, home } = aWorktree()
    const w = crashed({ folder: home })
    await w.jobs.recover(vi.fn())
    expect(w.journal.unfinished()).toEqual([])
    expect([existsSync(root), existsSync(home)]).toEqual([true, true])
  })
})
