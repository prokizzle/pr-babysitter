// Which agent works on a PR when the owner chose none. The program finds out who can be used, and who does well.
import { describe, expect, test } from 'vitest'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import { failedWith, kindOf, LOGGED_OUT, type Answer } from '../fakes/agent.js'
import { afterwards } from '../fakes/babysit.js'
import { APP } from '../fakes/engine.js'
import { MINUTE, writer } from '../fakes/facts.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, changing, deciding, type Story } from '../fakes/story.js'

const DAY = 24 * 60 * MINUTE
const WELL = { ok: true, problems: [] } as const

const aChange = async (s: Story, n: number, minutes = 3) => {
  s.says(writer('rita'), `Please use ${n}.`, { id: `issue-${n}`, means: 'change' })
  s.agents.willDo('change', changing({ files: { 'src/a.ts': `export const a = ${n + 1}\n` }, items: { [`issue-${n}`]: ['fixed', 'Done.'] } }))
  // The PR was quiet, and then it is looked at only from time to time.
  s.engine()?.wake(APP, [7])
  await s.passes(minutes)
}
const used = (s: Story) => s.agents.asked().map((a) => a.agent)
const by = (s: Story, from = 0) => [...new Set(used(s).slice(from))]
const jobsOf = (s: Story, kind: string) => s.agents.asked().filter((a) => kindOf(a.run.schema) === kind).map((a) => a.agent)
const told = (s: Story) => s.journal.since(0, ['program.problem']).map((e) => e.reason)
// It waits for a review, so that it is still open when something is asked for.
const HELD = { reviewDecision: 'required' } as const
const now = (s: Story) => mustHave(s.engine()?.status().agents, 'the agents')
const summaries = (s: Story) => {
  const running = startSummaries({
    journal: s.journal, config: s.w.config, engine: mustHave(s.engine(), 'the engine'), clock: s.w.time.clock, log: () => {}, zone: 'UTC',
  })
  afterwards(() => running.stop())
}
const pushes = (s: Story) => s.happened().filter((h) => h.startsWith('push')).length
const crash: Answer = failedWith('crash')

test.each([['claude', 'codex'], ['codex', 'claude']])('with only %s, it does all jobs, and nobody hears of %s, also not in a summary', async (good, bad) => {
  const s = await aStory({ pr: HELD })
  s.agents.says(bad, LOGGED_OUT)
  await s.start()
  await s.passes(1)
  // Known before the first job.
  expect(now(s)).toMatchObject({ work: good, secondOpinions: good })
  await aChange(s, 1)
  expect(pushes(s)).toBe(1)
  expect(by(s)).toEqual([good])
  summaries(s)
  await s.w.time.pass(2 * DAY)
  expect(told(s)).toEqual([])
  expect(s.engine()?.status().problems).toEqual([])
  const bodies = s.journal.since(0, ['summary.ready']).map((e) => JSON.stringify(e.data)).join()
  expect(bodies).not.toMatch(/claude|codex|logged/)
})
test('with both, claude does the work', async () => {
  const s = await aStory({ pr: HELD })
  await s.start()
  await aChange(s, 1)
  expect(pushes(s)).toBe(1)
  expect(by(s)).toEqual(['claude'])
  expect(now(s)).toMatchObject({ work: 'claude', secondOpinions: 'codex', isUsual: true })
})
test('claude that fails often loses its place to codex, also over a restart, and has it back after a day', async () => {
  const s = await aStory({ pr: HELD })
  await s.start()
  s.agents.willDo('read_comments', crash)
  s.agents.willDo('change', crash)
  await aChange(s, 1, 10)
  expect(now(s)).toMatchObject({ work: 'codex', secondOpinions: 'claude', isUsual: false, why: expect.stringMatching(/^codex does the work, because claude failed \d of its last \d runs\./) })
  expect(pushes(s)).toBe(1)
  await s.stop()
  await s.start()
  expect(now(s)).toMatchObject({ work: 'codex' })
  const before = used(s).length
  await aChange(s, 2)
  expect(by(s, before)).toEqual(['codex'])
  await s.w.time.pass(DAY)
  const later = used(s).length
  await aChange(s, 3)
  expect(by(s, later)).toEqual(['claude'])
  expect(pushes(s)).toBe(3)
  expect(told(s)).toEqual([])
})
describe('a second opinion whose agent fails each time comes from the one that did the work', () => {
  const OPEN = { hardCall: { situation: 'product_decision', question: 'Is 2 for all users?' } }
  const FIXED = { items: { 'issue-1': ['fixed', 'Done.'] } } as const
  test('codex works and claude crashes: on a decision', async () => {
    const s = await aStory({ pr: HELD })
    s.agents.breaks('claude', crash)
    s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
    s.agents.willDo('change', changing({ over: OPEN }), changing({ files: { 'src/a.ts': 'export const a = 2\n' }, ...FIXED }))
    s.agents.willDo('decide', deciding('for all users'))
    await s.start()
    await s.passes(20)
    expect(jobsOf(s, 'check_decision')).toEqual(['claude', 'codex'])
    expect(pushes(s)).toBe(1)
    expect(s.events('pr.blocked')).toEqual([])
    expect(now(s)).toMatchObject({ work: 'codex', secondOpinions: 'claude' })
  })
  test.each([['crashes', crash], ['gives no usable answer', failedWith('bad_output', 5)], ['takes too long', failedWith('time', 5)]])(
    'claude works and codex %s: on a change to a test', async (_, fault) => {
      const s = await aStory({ pr: HELD })
      s.agents.breaks('codex', fault)
      s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
      s.agents.willDo('change', changing({ files: { 'src/a.test.ts': "test('a', () => expect(a).toBe(2))\n" }, ...FIXED }))
      await s.start()
      await s.passes(20)
      expect(jobsOf(s, 'review_change')).toEqual(['codex', 'claude'])
      expect(pushes(s)).toBe(1)
      expect(s.events('pr.blocked')).toEqual([])
    })
})
test('a login that ends in the middle: the other one goes on, and nobody is told', async () => {
  const s = await aStory({ pr: HELD })
  await s.start()
  s.agents.willDo('change', failedWith('login', 0.2))
  await aChange(s, 1, 5)
  expect(pushes(s)).toBe(1)
  expect(used(s).at(-1)).toBe('codex')
  expect(told(s)).toEqual([])
  expect(now(s)).toMatchObject({ work: 'codex', why: expect.stringContaining('claude: it says login') })
})
test('with none, the PR waits, the owner is told once, also over a restart, and after a login it goes on', async () => {
  const s = await aStory({ pr: HELD })
  for (const name of ['claude', 'codex'])
    s.agents.says(name, { ok: false, problems: [{ what: `${name} is not logged in`, fix: `Run: ${name} login` }] })
  await s.start()
  await aChange(s, 1, 10)
  expect(used(s)).toEqual([])
  expect(told(s)).toEqual([expect.stringMatching(/Run: claude login\. .*Run: codex login$/)])
  await s.stop()
  await s.start()
  await s.passes(10)
  expect(told(s)).toHaveLength(1)
  expect(s.engine()?.status().problems).toMatchObject([{ reason: expect.stringContaining('no agent can be used now') }])
  s.agents.says('codex', WELL)
  await s.passes(20)
  expect(pushes(s)).toBe(1)
  expect(by(s)).toEqual(['codex'])
  expect(s.engine()?.status().problems).toEqual([])
})
test('a login that ended during a job, with no other agent, is told once, also over a restart', async () => {
  const s = await aStory({ pr: HELD })
  s.agents.says('codex', LOGGED_OUT)
  await s.start()
  s.agents.willDo('change', failedWith('login', 0), failedWith('login', 0), failedWith('login', 0), failedWith('login', 0), failedWith('login', 0), failedWith('login', 0))
  await aChange(s, 1, 3)
  await s.stop()
  await s.start()
  // Its check passes all the time.
  await s.passes(8)
  expect(told(s)).toEqual([expect.stringMatching(/^no agent can be used now\. claude/)])
})
test('codex off by the owner is never started, however claude is', async () => {
  const s = await aStory({ pr: HELD, settings: '[defaults]\nsandbox = false\n[[agent]]\nname = "codex"\nuse = "off"\n' })
  await s.start()
  s.agents.willDo('change', crash, crash)
  await aChange(s, 1, 20)
  expect(s.agents.events().join()).not.toContain('codex')
  expect(by(s)).toEqual(['claude'])
  expect(now(s).agents.map((a) => a.name)).toEqual(['claude'])
})
