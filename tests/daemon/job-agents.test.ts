// Which agent gets a job.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { endJob } from '../../src/sandbox/end-job.js'
import { ANSWERS, answered, DOWN, failedWith, LOGGED_OUT } from '../fakes/agent.js'
import { MINUTE, NOW, someSettings } from '../fakes/facts.js'
import { BOTH, aRequest, CODEX, jobsWorld, type JobsWorld } from '../fakes/jobs.js'
import { REPO } from '../fakes/journal.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
beforeEach(() => {
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const NO_AGENTS = '[[agent]]\nname = "claude"\nuse = "off"\n[[agent]]\nname = "codex"\nuse = "off"\n'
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
    const w = jobsWorld(BOTH)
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
    const w = jobsWorld(BOTH)
    w.agents.answerNext(failedWith('login', 0))
    expect(await w.run('change')).toMatchObject({ is: 'done', agent: 'codex' })
    expect(w.events('program.problem')).toHaveLength(1)
    expect(w.spent().usd).toBe(0.5)
  })
  test('one whose login ended during a run is tried last, until a run of it goes well', async () => {
    const w = jobsWorld(BOTH)
    w.agents.answerNext(failedWith('login', 0))
    await w.run('decide')
    // Its check still passes.
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex', 'codex'])
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringContaining('claude') }])
    // The check notices it too now. It is still the same problem.
    w.agents.says('codex', DOWN)
    w.agents.says('claude', LOGGED_OUT)
    await w.run('decide')
    expect(w.events('program.problem')).toHaveLength(2)
    w.agents.says('claude', { ok: true, problems: [] })
    // This says nothing about the login.
    w.agents.answerNext(failedWith('crash'))
    await w.run('decide')
    expect(w.events('problem.over')).toEqual([])
    await w.run('decide')
    expect(w.events('problem.over')).toHaveLength(1)
    w.agents.says('codex', { ok: true, problems: [] })
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex', 'codex', 'claude', 'claude', 'claude'])
  })
  test('one whose login ended gives no second opinion while the author of the choice can', async () => {
    const w = jobsWorld(BOTH)
    const other = { request: aRequest('check_decision', { vendor: 'other' }) }
    await w.run('decide')
    w.agents.answerNext(failedWith('login', 0))
    await w.run('check_decision', other)
    await w.run('check_decision', other)
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'claude'])
  })
  test('never one that may not do this, however the others are', async () => {
    const w = jobsWorld('[[agent]]\nname = "codex"\nuse = "second-opinion"\n')
    w.agents.says('claude', LOGGED_OUT)
    const outcome = await w.run('change')
    expect(outcome).toMatchObject({ is: 'waits', why: 'agents' })
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents' })
    expect(w.agents.events()).toEqual(['start claude', 'stop claude', 'start claude', 'stop claude'])
    expect(w.events('program.problem')).toMatchObject([{ reason: expect.stringMatching(/not logged in.*Run: login/) }])
    expect([w.events('job'), w.stored()]).toEqual([[], []])
  })
  test('with no agent for it at all, the job waits, which is told once', async () => {
    const w = jobsWorld(NO_AGENTS)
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
    const w = jobsWorld(BOTH)
    w.agents.answerNext(failedWith('login', 5))
    // It says nothing about the job, so it is no failure. The next try has its own limit, and begins with the other one.
    expect(await w.run('decide')).toMatchObject({ is: 'waits', why: 'agents', retryAt: null })
    expect(used(w)).toEqual(['claude'])
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'codex'])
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
  test.each([
    ['at the price that it reports', '', 2],
    ['at the price of the owner, if there is one', '[[agent]]\nname = "claude"\nprices = { mid = { in = 1, out = 1 } }\n', 1],
  ])('has its tokens booked %s', async (_, config, usd) => {
    const w = jobsWorld(config)
    w.agents.answerNext(answered(ANSWERS.decide, { usd: null, tokens: { in: 1_000_000, out: 0 }, price: { in: 2, out: 10 } }))
    await w.run('decide')
    expect(w.spent()).toEqual({ usd, estimated: true })
  })
})

describe('while no agent can be used', () => {
  const may = (w: JobsWorld, repo = REPO, pr = 7) => w.jobs.mayStart(repo, pr, someSettings())
  test('it is tried again after 1, 2, 4, up to 60 minutes, for all PRs together, and at once after a run that went well', async () => {
    const w = jobsWorld()
    w.agents.says('claude', LOGGED_OUT)
    for (const gap of [1, 2, 4, 8, 16, 32, 60, 60]) {
      const retryAt = w.time.clock.now() + gap * MINUTE
      expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents', retryAt })
      expect([may(w), may(w, 'b/other', 9)]).toEqual([{ allowed: false, retryAt }, { allowed: false, retryAt }])
      await w.time.pass(gap * MINUTE)
      expect(may(w)).toEqual({ allowed: true })
    }
    w.agents.says('claude', { ok: true, problems: [] })
    await w.run('change', { workspace: null, request: aRequest('decide') })
    w.agents.says('claude', LOGGED_OUT)
    expect(await w.run('change')).toMatchObject({ retryAt: w.time.clock.now() + MINUTE })
  })
  test('that is so too when the login ends during each run, which costs money', async () => {
    const w = jobsWorld()
    w.agents.answerNext(failedWith('login'), failedWith('login'))
    await w.run('decide')
    await w.time.pass(MINUTE)
    expect(await w.run('decide')).toMatchObject({ is: 'waits', retryAt: w.time.clock.now() + 2 * MINUTE })
    expect(w.stored()).toMatchObject([{ retryAt: NOW + MINUTE }, { retryAt: NOW + 3 * MINUTE }])
  })
  test('and so too when no agent may do it', async () => {
    const w = jobsWorld(NO_AGENTS)
    expect(await w.run('change')).toMatchObject({ is: 'waits', retryAt: NOW + MINUTE })
    expect(may(w)).toEqual({ allowed: false, retryAt: NOW + MINUTE })
  })
})

describe('the free check before a summary', () => {
  test('is run only for an agent with a problem, and starts no job', async () => {
    const w = jobsWorld(BOTH)
    await w.jobs.checkAgents()
    expect(w.agents.events()).toEqual([])
    w.agents.says('claude', LOGGED_OUT)
    await w.run('decide')
    const { length } = w.agents.events()
    await w.jobs.checkAgents()
    expect(w.agents.events().slice(length)).toEqual(['start claude', 'stop claude'])
    expect(w.events('problem.over')).toEqual([])
  })
  test('goes on with the next agent when one cannot be stopped', async () => {
    let isBroken = false
    const w: JobsWorld = jobsWorld(BOTH, (target) => {
      const handle = w.agents.start(target)
      return isBroken && target.name === 'claude' ? { ...handle, stop: async () => { throw new Error('it hangs') } } : handle
    })
    w.agents.says('claude', LOGGED_OUT)
    w.agents.says('codex', LOGGED_OUT)
    await w.run('decide')
    isBroken = true
    w.agents.says('codex', { ok: true, problems: [] })
    await w.jobs.checkAgents()
    expect(w.logged().join('\n')).toContain('The agent claude could not be checked: it hangs')
    expect(w.events('problem.over')).toMatchObject([{ data: { key: 'agent codex' } }])
  })
})
