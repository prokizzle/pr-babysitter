// A problem that is over is in no status and in no daily summary. A PR ends, and nobody has to do anything any more.
import { describe, expect, test } from 'vitest'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import { DOWN, failedWith, LOGGED_OUT, type Answer } from '../fakes/agent.js'
import { afterwards } from '../fakes/babysit.js'
import { APP } from '../fakes/engine.js'
import { MINUTE, writer } from '../fakes/facts.js'
import { ONLY_CLAUDE } from '../fakes/jobs.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, changing, type Story, type StoryOptions } from '../fakes/story.js'

const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const REPORTED = ['Merged: a/app#7.', 'Spent on agents: $0.50.']
const WELL = { ok: true, problems: [] } as const

// A person wants a change, for which an agent is needed. The owner named the only one.
const wanting = async (say: (s: Story) => void, o: StoryOptions = {}, isSlow = false): Promise<Story> => {
  const s = await aStory({ settings: `[defaults]\nsandbox = false\n${ONLY_CLAUDE}`, ...o })
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  say(s)
  await s.start()
  await (isSlow ? s.passesMeanwhile(3) : s.passes(3))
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

describe('while the PR still needs the agent, the problem is named', () => {
  type Why = 'login' | 'unavailable'
  // An agent that says so only after a while.
  const slowly = (s: Story, ms: number, answer: Answer): Answer => async (run, signal) => {
    await s.w.time.clock.sleep(ms, signal ?? new AbortController().signal)
    if (answer instanceof Error) throw answer
    return typeof answer === 'function' ? answer(run, signal) : answer
  }
  const until = async (s: Story, isSo: () => boolean) => {
    for (let n = 0; n < 24 * 60 && !isSo(); n += 1) await s.passesMeanwhile(1)
    expect(isSo()).toBe(true)
  }

  test.each<[Why, number, number]>([
    ['login', 5, 0], ['login', 45, 0], ['login', 300, 20], ['unavailable', 5, 0], ['unavailable', 45, 20], ['unavailable', 300, 0],
  ])('in each summary of a Mac that sleeps past its time: %s, after %i s, %i s later', async (why, seconds, offset) => {
    const s = await wanting((story) => story.agents.usually('change', slowly(story, seconds * 1000, failedWith(why, 0))), {}, true)
    await until(s, () => problems(s).length > 0)
    withSummaries(s)
    await s.w.time.pass(2 * HOUR + offset * 1000)
    const before = sent(s).length
    for (let night = 0; night < 5; night += 1) {
      s.w.time.jump(19 * HOUR)
      await s.w.time.pass(5 * HOUR)
    }
    expect(sent(s, 'summary.empty')).toEqual([])
    expect(sent(s).length).toBeGreaterThanOrEqual(before + 5)
    for (const body of sent(s).slice(before)) expect(body).toContain(`it says ${why}`)
  })
  test.each<[Why]>([['login'], ['unavailable']])('in a summary that is due while a retry runs, and between two tries: %s', async (why) => {
    const s = await wanting((story) => story.agents.usually('change', slowly(story, 30 * MINUTE, failedWith(why, 0))), {}, true)
    await until(s, () => problems(s).length > 0)
    // Its last refusal is long ago.
    s.w.time.jump(3 * HOUR)
    await until(s, () => s.line().includes('running job'))
    expect(problems(s)).toEqual([expect.stringContaining(`it says ${why}`)])
    withSummaries(s)
    await s.w.time.pass(MINUTE)
    expect(s.working()).toBe(1)
    expect(sent(s).at(-1)).toContain(`it says ${why}`)
    await until(s, () => s.working() === 0)
    expect(problems(s)).toHaveLength(1)
  })
  test('in the gap after a job that failed, which is longer than the wait for the agents', async () => {
    const s = await wanting(({ agents }) => agents.usually('change', failedWith('login', 0)))
    await s.passes(20)
    // The row of waits is forgotten after a day, and begins again with the shortest one.
    s.w.time.jump(25 * HOUR)
    await until(s, () => s.line().includes('job failed and is tried again later'))
    expect(problems(s)).toEqual([expect.stringContaining('it says login')])
  })
  test('when the PR cannot be read for a moment', async () => {
    const s = await wanting(({ agents }) => agents.usually('change', failedWith('login', 0)))
    s.fake.beforeCall(({ method }) => { if (method === 'facts') throw new Error('no network') })
    await until(s, () => s.line().includes('could not be read'))
    expect(problems(s)).toEqual([expect.stringContaining('it says login')])
  })
  test('but not when another agent does the work', async () => {
    const settings = '[defaults]\nsandbox = false\n[[agent]]\nname = "claude"\nuse = "everything"\n[[agent]]\nname = "codex"\nuse = "everything"\n'
    const s = await wanting((story) => {
      story.agents.willDo('change', failedWith('login', 0))
      story.agents.usually('change', slowly(story, 30 * MINUTE, changing({ files: { 'src/of-7.ts': 'two\n' }, items: { 'issue-1': ['fixed', 'Done.'] } })))
    }, { settings }, true)
    await until(s, () => s.agents.asked().at(-1)?.agent === 'codex')
    expect(s.line()).toContain('running job')
    expect(s.journal.since(0, ['program.problem'])).toHaveLength(1)
    expect(problems(s)).toEqual([])
  })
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
