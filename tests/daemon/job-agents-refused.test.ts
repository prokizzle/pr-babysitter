// The service of an agent takes no work, such as at a usage limit. That says nothing about the job.
import { existsSync } from 'node:fs'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { endJob } from '../../src/sandbox/end-job.js'
import { failedWith } from '../fakes/agent.js'
import { MINUTE, NOW } from '../fakes/facts.js'
import { CODEX, jobsWorld, type JobsWorld } from '../fakes/jobs.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
beforeEach(() => {
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const used = (w: JobsWorld) => w.agents.asked().map((a) => a.agent)
const FULL = failedWith('unavailable', 0)

describe('an agent whose service takes no work', () => {
  test.each(['decide', 'change'] as const)('is followed by the other one, which is told once: %s', async (kind) => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(FULL)
    expect(await w.run(kind)).toMatchObject({ is: 'done', agent: 'codex' })
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringMatching(/claude cannot be used now: it says unavailable.*tried again/) }])
    expect(w.spent().usd).toBe(0.5)
  })
  test('is tried last for an hour, and then first again, because a limit ends by itself', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(FULL)
    await w.run('decide')
    await w.run('decide')
    await w.time.pass(61 * MINUTE)
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex', 'codex', 'claude'])
    expect(w.events('problem.over')).toHaveLength(1)
  })
  test('uses up no attempt if there is no other one, and all PRs wait, each time longer', async () => {
    const w = jobsWorld()
    w.agents.answerNext(FULL, FULL)
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'agents', retryAt: NOW + MINUTE })
    await w.time.pass(MINUTE)
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'agents', retryAt: NOW + 3 * MINUTE })
    expect(w.events('program.problem')).toHaveLength(1)
    expect(w.spent().usd).toBe(0)
    await w.run('decide')
    expect(w.events('problem.over')).toHaveLength(1)
  })
})

describe.each(['unavailable', 'login'] as const)('an agent that worked in the worktree before its service refused (%s)', (why) => {
  test('leaves nothing to the next one: the worktree goes, and the job is tried again with the other agent', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(failedWith(why, 0.2))
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents', isWorktreeGone: true, retryAt: null })
    expect(used(w)).toEqual(['claude'])
    expect(existsSync(w.w.tree)).toBe(false)
    expect(w.jobs.mayStart('b/other', 9, w.job('change').settings)).toEqual({ allowed: true })
    await w.run('decide', { workspace: null })
    expect(used(w)).toEqual(['claude', 'codex'])
  })
  test('so too if it was refused only at its second try, which cost nothing', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(failedWith('bad_output', 0.2), failedWith(why, 0))
    expect(await w.run('change')).toMatchObject({ is: 'waits', isWorktreeGone: true })
    expect(used(w)).toEqual(['claude', 'claude'])
  })
  test('is not followed at once by one that was refused shortly before, and the one that waited longest is first', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(failedWith(why, 0.2), failedWith(why, 0.2))
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex'])
    await w.time.pass(MINUTE)
    w.agents.answerNext(failedWith(why, 0.2))
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents', retryAt: expect.any(Number) })
    await w.time.pass(MINUTE)
    await w.run('decide', { workspace: null })
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'codex'])
  })
})
