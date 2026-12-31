// The agents that the owner did not name: which one gets a job is found out from their free checks and their last runs.
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { endJob } from '../../src/sandbox/end-job.js'
import { DOWN, failedWith, LOGGED_OUT } from '../fakes/agent.js'
import { MINUTE } from '../fakes/facts.js'
import { aRequest, jobsWorld, type JobsWorld } from '../fakes/jobs.js'

vi.mock(import('../../src/sandbox/end-job.js'), async (original) => ({ ...(await original()), endJob: vi.fn(async () => 0) }))
beforeEach(() => {
  vi.mocked(endJob).mockReset().mockResolvedValue(0)
})

const HOUR = 60 * MINUTE
const GOOD = { ok: true, problems: [] }
const auto = (config = '') => jobsWorld(config)
const used = (w: JobsWorld) => w.agents.asked().map((a) => a.agent)
const told = (w: JobsWorld) => w.events('program.problem').map((e) => e.reason)
const second = { request: aRequest('check_decision', { vendor: 'other' }) }
const about = (problem: string) => ({ request: aRequest('decide', { problem }) })

describe('one that can be used', () => {
  test.each([['claude', 'codex'], ['codex', 'claude']])('%s does all jobs, second opinions too, and nobody hears of %s', async (good, bad) => {
    const w = auto()
    w.agents.says(bad, LOGGED_OUT)
    await w.run('decide')
    await w.run('check_decision', second)
    expect(used(w)).toEqual([good, good])
    expect(told(w)).toEqual([])
    expect(w.jobs.agents()).toMatchObject({ work: good, secondOpinions: good, isUsual: good === 'claude', why: expect.stringContaining('not logged in') })
  })
  test('is one that is not installed for the other', async () => {
    const w = auto()
    w.agents.says('claude', DOWN)
    expect(await w.run('change')).toMatchObject({ is: 'done', agent: 'codex' })
    expect(told(w)).toEqual([])
  })
})
test('of two, claude does the work and codex gives the second opinions', async () => {
  const w = auto()
  await w.run('decide')
  await w.run('check_decision', second)
  expect(used(w)).toEqual(['claude', 'codex'])
  expect(w.jobs.agents()).toMatchObject({ work: 'claude', secondOpinions: 'codex', isUsual: true })
})

describe('without any', () => {
  test('all wait, and the owner is told once, with the repair of each', async () => {
    const w = auto()
    w.agents.says('claude', { ok: false, problems: [{ what: 'claude is not logged in', fix: 'Run: claude auth login' }] })
    w.agents.says('codex', { ok: false, problems: [{ what: 'codex is not logged in', fix: 'Run: codex login' }] })
    expect(await w.run('change')).toMatchObject({ is: 'waits', why: 'agents' })
    await w.run('change')
    expect(told(w)).toEqual(['no agent can be used now. claude is not logged in. Run: claude auth login. codex is not logged in. Run: codex login'])
    expect(w.jobs.agents()).toMatchObject({ work: null, secondOpinions: null })
    w.agents.says('codex', GOOD)
    await w.jobs.checkAgents()
    expect(w.events('problem.over')).toHaveLength(1)
  })
  test('so too when the login ends during each run, although the check passes', async () => {
    const w = auto()
    w.agents.says('codex', LOGGED_OUT)
    w.agents.answerNext(failedWith('login', 0), failedWith('login', 0))
    expect(await w.run('decide')).toMatchObject({ is: 'waits' })
    await w.run('decide')
    expect(told(w)).toHaveLength(1)
    expect(told(w)[0]).toMatch(/it says login.*Run: login/)
    expect(w.events('problem.over')).toEqual([])
    await w.run('decide')
    expect(w.events('problem.over')).toHaveLength(1)
  })
  test('a service that refuses is no end of it', async () => {
    const w = auto()
    w.agents.says('codex', LOGGED_OUT)
    w.agents.answerNext(failedWith('unavailable', 0), failedWith('unavailable', 0))
    await w.run('decide')
    await w.run('decide')
    // Of claude, and of codex.
    expect(told(w)).toHaveLength(2)
    expect(w.events('problem.over')).toEqual([])
  })
})
test('a login that ends in the middle gives the job to the other one, and nobody is told', async () => {
  const w = auto()
  await w.run('decide')
  w.agents.answerNext(failedWith('login', 0))
  expect(await w.run('decide')).toMatchObject({ is: 'done', agent: 'codex' })
  expect(w.jobs.agents()).toMatchObject({ work: 'codex', secondOpinions: 'codex', isUsual: false, why: expect.stringContaining('because claude: it says login') })
  await w.run('decide')
  expect(used(w)).toEqual(['claude', 'claude', 'codex', 'codex'])
  expect(told(w)).toEqual([])
  // It is tried again by itself, because its check never saw that anything was wrong.
  await w.time.pass(HOUR)
  await w.run('decide')
  expect(used(w).at(-1)).toBe('claude')
  expect(w.jobs.agents()).toMatchObject({ work: 'claude', isUsual: true })
})

describe('one that fails', () => {
  test('gives its place to the other one, and has it back after a day', async () => {
    const w = auto()
    w.agents.answerNext(failedWith('crash'))
    await w.run('decide', about('a'))
    w.agents.answerNext(failedWith('time'))
    await w.run('decide', about('b'))
    expect(w.jobs.agents()).toMatchObject({ work: 'codex', secondOpinions: 'claude', why: 'codex does the work, because claude failed 2 of its last 2 runs. claude gives the second opinions' })
    await w.run('decide', about('c'))
    await w.run('check_decision', { request: aRequest('check_decision', { vendor: 'other', problem: 'c' }) })
    expect(used(w)).toEqual(['claude', 'claude', 'codex', 'claude'])
    await w.time.pass(24 * HOUR)
    await w.run('decide', about('d'))
    expect(used(w).at(-1)).toBe('claude')
    expect(told(w)).toEqual([])
  })
  test('is not asked again for the same problem while the other one can', async () => {
    const w = auto()
    w.agents.answerNext(failedWith('crash'))
    await w.run('decide')
    await w.run('decide', about('another'))
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'claude', 'codex'])
  })
  test('keeps its place if the limit of the owner was too small, or the answer held a secret', async () => {
    const w = auto()
    w.agents.answerNext(failedWith('budget'), failedWith('budget'))
    await w.run('decide')
    await w.run('decide')
    await w.run('decide')
    expect(used(w)).toEqual(['claude', 'claude', 'claude'])
  })
  test('has two faults after two answers that are none, and also when its plugin ends', async () => {
    const w = auto()
    w.agents.answerNext(failedWith('bad_output'), failedWith('bad_output'))
    await w.run('decide', about('a'))
    expect(w.jobs.agents()).toMatchObject({ work: 'codex' })
    w.agents.answerNext(new Error('gone'))
    await w.run('decide', about('b'))
    expect(w.jobs.agents().agents).toMatchObject([{ name: 'claude', faults: 2 }, { name: 'codex', faults: 1 }])
  })
})
describe('a second opinion at which the other agent failed', () => {
  const FAILS = [failedWith('crash'), failedWith('time'), failedWith('bad_output', 5)]
  test.each(FAILS)('comes from a fresh run of the author at the next try: %o', async (fault) => {
    const w = auto()
    await w.run('decide')
    w.agents.answerNext(fault)
    await w.run('check_decision', second)
    expect(await w.run('check_decision', second)).toMatchObject({ is: 'done', agent: 'claude' })
    expect(used(w)).toEqual(['claude', 'codex', 'claude'])
  })
  test('goes back to the other one if the author failed at it too', async () => {
    const w = auto()
    await w.run('decide')
    w.agents.answerNext(failedWith('crash'), failedWith('crash'))
    for (let n = 0; n < 3; n += 1) await w.run('check_decision', second)
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'codex'])
  })
  test('is still asked for another problem, so one failure does not end its second opinions', async () => {
    const w = auto()
    await w.run('decide')
    w.agents.answerNext(failedWith('crash'))
    await w.run('check_decision', second)
    await w.run('decide', about('b'))
    await w.run('check_decision', { request: aRequest('check_decision', { vendor: 'other', problem: 'b' }) })
    expect(used(w)).toEqual(['claude', 'codex', 'claude', 'codex'])
  })
})
describe('the word of the owner', () => {
  test('codex off: it is never asked, however claude is', async () => {
    const w = auto('[[agent]]\nname = "codex"\nuse = "off"\n')
    w.agents.answerNext(failedWith('crash'), failedWith('crash'))
    for (const problem of ['a', 'b', 'c']) await w.run('decide', about(problem))
    expect(used(w)).toEqual(['claude', 'claude', 'claude'])
    expect(w.jobs.agents().agents.map((a) => a.name)).toEqual(['claude'])
  })
  test('one that was named is told of as ever, also while the other one works', async () => {
    const w = auto('[[agent]]\nname = "codex"\nuse = "everything"\n')
    await w.run('decide')
    expect(used(w)).toEqual(['codex'])
    w.agents.says('codex', LOGGED_OUT)
    await w.run('decide')
    expect(used(w)).toEqual(['codex', 'claude'])
    expect(told(w)).toEqual([expect.stringContaining('codex cannot be used')])
    expect(w.jobs.agents()).toMatchObject({ work: 'claude', why: expect.stringContaining('not logged in') })
  })
})
test('the free check at the start asks those that nobody named, once', async () => {
  const w = auto()
  w.agents.says('claude', LOGGED_OUT)
  expect(w.jobs.agents()).toMatchObject({ work: 'claude' })
  await w.jobs.checkAgents()
  expect(w.jobs.agents()).toMatchObject({ work: 'codex' })
  expect(w.agents.events()).toEqual(['start claude', 'stop claude', 'start codex', 'stop codex'])
  // Only the one with a problem is asked again.
  await w.jobs.checkAgents()
  expect(w.agents.events().slice(4)).toEqual(['start claude', 'stop claude'])
  expect(told(w)).toEqual([])
})
