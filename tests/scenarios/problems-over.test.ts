// A problem that is over is in no status and in no daily summary. A PR ends, and nobody has to do anything any more.
import { describe, expect, test } from 'vitest'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import { DOWN, failedWith, LOGGED_OUT } from '../fakes/agent.js'
import { afterwards } from '../fakes/babysit.js'
import { APP } from '../fakes/engine.js'
import { MINUTE, writer } from '../fakes/facts.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, type Story } from '../fakes/story.js'

const DAY = 24 * 60 * MINUTE
const REPORTED = ['Merged: a/app#7.', 'Spent on agents: $0.50.']
const WELL = { ok: true, problems: [] } as const

// A person wants a change, for which an agent is needed.
const wanting = async (say: (s: Story) => void): Promise<Story> => {
  const s = await aStory()
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  say(s)
  await s.start()
  await s.passes(3)
  return s
}
const merged = async (s: Story) => {
  s.fake.change(APP, 7, { state: 'merged' })
  await s.passes(1)
  expect(s.events('pr.merged')).toHaveLength(1)
}
const withSummaries = (s: Story) => {
  const { config, time } = s.w
  const running = startSummaries({
    journal: s.journal, config, engine: mustHave(s.engine(), 'the engine'), clock: time.clock, log: () => {}, zone: 'UTC',
  })
  afterwards(() => running.stop())
}
const sent = (s: Story, type = 'summary.ready') => s.journal.since(0, [type]).map((e) => (e.data as { body?: string }).body)
const problems = (s: Story) => s.engine()?.status().problems.map((p) => p.reason) ?? []

describe('the PR ended without an agent', () => {
  test('whose service took no work: the next days have no summary', async () => {
    const s = await wanting(({ agents }) => agents.usually('change', failedWith('unavailable', 0)))
    expect(problems(s)).toEqual([expect.stringContaining('cannot be used now')])
    await merged(s)
    await s.w.time.pass(61 * MINUTE)
    expect(problems(s)).toEqual([])
    withSummaries(s)
    await s.w.time.pass(4 * DAY)
    // The first one has the merge, and the second one the money of that day.
    expect(sent(s)).toEqual(REPORTED)
    expect(sent(s, 'summary.empty').length).toBeGreaterThanOrEqual(2)
  })
  test('whose login ended, which its free check cannot see: so too', async () => {
    const s = await wanting(({ agents }) => agents.usually('change', failedWith('login', 0)))
    expect(problems(s)).toEqual([expect.stringContaining('it says login')])
    await merged(s)
    expect(problems(s)).toEqual([])
    withSummaries(s)
    await s.w.time.pass(4 * DAY)
    expect(sent(s)).toEqual(REPORTED)
  })
  test.each([
    ['is not logged in', LOGGED_OUT],
    ['cannot be started', DOWN],
  ])('that %s: each summary names it until its free check passes', async (_, report) => {
    const s = await wanting(({ agents }) => agents.says('claude', report))
    await merged(s)
    withSummaries(s)
    await s.w.time.pass(2 * DAY)
    expect(sent(s).length).toBeGreaterThanOrEqual(2)
    for (const body of sent(s)) expect(body).toContain('the agent claude cannot be used')
    const before = sent(s).length
    s.agents.says('claude', WELL)
    await s.w.time.pass(2 * DAY)
    expect(sent(s)).toHaveLength(before)
    expect(problems(s)).toEqual([])
    expect(s.journal.since(0, ['problem.over'])).toHaveLength(1)
    const { length } = s.agents.events()
    await s.w.time.pass(DAY)
    // Without a problem nobody asks.
    expect(s.agents.events()).toHaveLength(length)
    expect(s.agents.events().filter((e) => e.startsWith('start'))).toHaveLength(s.agents.events().filter((e) => e.startsWith('stop')).length)
  })
})

test('a login that ended in a run, and that the free check then sees too, is named until that check passes', async () => {
  const s = await wanting(({ agents }) => agents.usually('change', failedWith('login', 0)))
  s.agents.says('claude', LOGGED_OUT)
  await merged(s)
  withSummaries(s)
  await s.w.time.pass(2 * DAY)
  expect(problems(s)).toEqual([expect.stringContaining('it says login')])
  expect(sent(s).at(-1)).toContain('it says login')
  const before = sent(s).length
  s.agents.says('claude', WELL)
  await s.w.time.pass(2 * DAY)
  expect(sent(s)).toHaveLength(before)
  expect(problems(s)).toEqual([])
  expect(s.journal.since(0, ['problem.over'])).toHaveLength(1)
})

test('while the PR waits for the agent, a login that the free check cannot see is in each summary', async () => {
  const s = await wanting(({ agents }) => agents.usually('change', failedWith('login', 0)))
  withSummaries(s)
  await s.w.time.pass(DAY)
  await s.idle()
  expect(sent(s).at(-1)).toContain('it says login')
  expect(problems(s)).toEqual([expect.stringContaining('it says login')])
  expect(s.journal.since(0, ['program.problem'])).toHaveLength(1)
})

test('a refresh that could not remove an old worktree is no problem after a person has merged the PR', async () => {
  const s = await aStory()
  const stuck = { ...s.forge, workspace: async (p: Parameters<typeof s.forge.workspace>[0]) =>
    p.op === 'discard' ? { status: 'stopped' as const, path: '/old', headSha: null, detail: 'somebody uses it' } : s.forge.workspace(p) }
  await s.git.mainGets({ 'src/b.ts': 'b\n' }, 'feat: b', [7])
  s.fake.change(APP, 7, { mustBeCurrent: true })
  await s.start({ forge: stuck })
  await s.passes(1)
  expect(problems(s)).toEqual([expect.stringContaining('could not be removed: somebody uses it')])
  await merged(s)
  expect(problems(s)).toEqual([])
  withSummaries(s)
  await s.w.time.pass(3 * DAY)
  expect(sent(s)).toEqual([expect.not.stringContaining('could not be removed')])
})
