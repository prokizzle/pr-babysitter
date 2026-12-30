// Which agent gets a job.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { endJob } from '../../src/sandbox/end-job.js'
import { ANSWERS, answered, DOWN, failedWith, LOGGED_OUT } from '../fakes/agent.js'
import { aRequest, CODEX, jobsWorld, type JobsWorld } from '../fakes/jobs.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
beforeEach(() => {
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const runs = (w: JobsWorld) => w.agents.asked().map(({ run }) => run)

describe('which agent runs it', () => {
  const used = (w: JobsWorld) => w.agents.asked().map((a) => a.agent)
  test('the first one that may do it', async () => {
    const w = jobsWorld('[[agent]]\nname = "claude"\nuse = "second-opinion"\n' + CODEX)
    await w.run('change')
    await w.run('check_decision')
    expect(used(w)).toEqual(['codex', 'claude'])
  })
  test.each([['down', DOWN], ['logged out', LOGGED_OUT]] as const)('another one when the first is %s, which is told once', async (_, state) => {
    const w = jobsWorld(CODEX)
    w.agents.says('claude', state)
    expect(await w.run('change')).toMatchObject({ is: 'done', agent: 'codex' })
    await w.run('change')
    expect(used(w)).toEqual(['codex', 'codex'])
    expect(w.events('program.problem')).toMatchObject([{ repo: '', reason: expect.stringContaining('claude') }])
    w.agents.says('claude', { ok: true, problems: [] })
    expect(await w.run('change')).toMatchObject({ agent: 'claude' })
    expect(w.events('problem.over')).toHaveLength(1)
  })
  test('another one when the login ends during the run', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(failedWith('login', 0))
    expect(await w.run('change')).toMatchObject({ is: 'done', agent: 'codex' })
    expect(w.events('program.problem')).toHaveLength(1)
    expect(w.spent().usd).toBe(0.5)
  })
  test('a login that ends during each run, while the check passes, is told once until a run goes well', async () => {
    const w = jobsWorld(CODEX)
    const good = answered(ANSWERS.decide)
    w.agents.answerNext(failedWith('login', 0), good, failedWith('login', 0), good)
    await w.run('decide')
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'codex'])
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringContaining('claude') }])
    expect(w.events('problem.over')).toEqual([])
    // The check notices it too now. It is still the same problem.
    w.agents.says('claude', LOGGED_OUT)
    await w.run('decide')
    w.agents.says('claude', { ok: true, problems: [] })
    // This says nothing about the login.
    w.agents.answerNext(failedWith('crash'))
    await w.run('decide')
    expect(w.events('program.problem', 'problem.over')).toHaveLength(1)
    await w.run('decide')
    expect(used(w).at(-1)).toBe('claude')
    expect(w.events('problem.over')).toHaveLength(1)
    w.agents.answerNext(failedWith('login', 0))
    await w.run('decide')
    expect(w.events('program.problem')).toHaveLength(2)
  })
  test('never one that may not do this, however the others are', async () => {
    const w = jobsWorld('[[agent]]\nname = "codex"\nuse = "second-opinion"\n')
    w.agents.says('claude', LOGGED_OUT)
    const outcome = await w.run('change')
    expect(outcome).toMatchObject({ is: 'waits', why: 'agents' })
    expect(await w.run('change')).toEqual(outcome)
    expect(w.agents.events()).toEqual(['start claude', 'stop claude', 'start claude', 'stop claude'])
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringMatching(/not logged in.*Run: login/) }])
    expect([w.events('job'), w.stored()]).toEqual([[], []])
  })
  test('with no agent for it at all, the job waits, which is told once', async () => {
    const w = jobsWorld('[[agent]]\nname = "claude"\nuse = "off"\n')
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents' })
    await w.run('decide')
    expect(w.events('program.problem')).toHaveLength(1)
  })
  test('when the login ends and nobody else is there, the job waits and the attempt does not count', async () => {
    const w = jobsWorld()
    w.agents.answerNext(failedWith('login'))
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents' })
    expect(w.stored()).toMatchObject([{ is: 'waits' }])
    expect(w.events('program.problem')).toHaveLength(1)
  })
  test('that is so too when nobody knows what the run cost, and then its full limit counts', async () => {
    const w = jobsWorld()
    w.agents.answerNext(failedWith('login', null))
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents' })
    expect(w.spent()).toEqual({ usd: 5, estimated: true })
  })
  test('nobody else is asked when the first one used all the money before its login ended', async () => {
    const w = jobsWorld(CODEX)
    w.agents.answerNext(failedWith('login', 5))
    expect(await w.run('decide')).toMatchObject({ is: 'failed', why: 'budget' })
    expect(used(w)).toEqual(['claude'])
  })
  test('a second opinion comes from another one than the choice, or from a fresh run of the same', async () => {
    const other = { request: aRequest('check_decision', { vendor: 'other' }) }
    const w = jobsWorld('[[agent]]\nname = "claude"\nuse = "everything"\n' + CODEX)
    await w.run('decide')
    await w.run('check_decision', other)
    await w.run('change')
    await w.run('review_change', { request: aRequest('review_change', { vendor: 'other' }) })
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'codex'])
    w.agents.says('codex', DOWN)
    await w.run('check_decision', other)
    expect(used(w).at(-1)).toBe('claude')
    // The other way round: the one that comes first did not make the choice.
    w.agents.says('claude', DOWN)
    w.agents.says('codex', { ok: true, problems: [] })
    await w.run('decide')
    w.agents.says('claude', { ok: true, problems: [] })
    await w.run('check_decision', other)
    expect(used(w).slice(-2)).toEqual(['codex', 'claude'])
  })
  test('gets the model that the owner chose for the tier', async () => {
    const w = jobsWorld('[[agent]]\nname = "claude"\nmodels = { strong = "big" }\n')
    await w.run('decide', { request: aRequest('decide', { tier: 'strong' }) })
    await w.run('decide')
    expect(runs(w).map((r) => r.model)).toEqual(['big', null])
  })
})
