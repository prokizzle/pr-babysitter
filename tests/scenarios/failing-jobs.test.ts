// A job that only reads and fails: it leaves the PR as it is, so without a limit it would be paid for again and again.
import { describe, expect, test } from 'vitest'
import { DOWN, failedWith } from '../fakes/agent.js'
import { writer } from '../fakes/facts.js'
import { aStory, changing } from '../fakes/story.js'

const HOUR = 60
const CALL = { hardCall: { situation: 'product_decision', question: 'Is 2 for all users?' } }

// Rita asks for something that an agent has to decide first.
const undecided = async () => {
  const s = await aStory()
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing({ over: CALL }))
  return s
}
const count = (s: Awaited<ReturnType<typeof undecided>>, kind: string) => s.jobs().filter((k) => k === kind).length

describe('a job that only reads', () => {
  test('and used up all that a job may cost runs once, and the PR says what to do', async () => {
    const s = await undecided()
    s.agents.usually('decide', failedWith('budget', 5))
    await s.start()
    await s.passes(24 * HOUR)
    expect(count(s, 'decide')).toBe(1)
    expect(s.line()).toMatch(/^blocked: the job decide used up its limit: it says budget\. .*job_limit_usd/)
    expect(s.engine()?.status()).toMatchObject({ repos: [{ needYou: 1, prs: [{ stuck: 'blocked' }] }] })
    expect(s.events('pr.blocked')).toHaveLength(1)
  }, 60_000)
  test.each(['decide', 'read_comments', 'check_decision'] as const)('and failed twice is not tried again: %s', async (kind) => {
    const s = await undecided()
    s.agents.usually(kind, failedWith('crash', 0.01))
    await s.start()
    await s.passes(24 * HOUR)
    expect(count(s, kind)).toBe(2)
    expect(s.line()).toContain(`the job ${kind.replaceAll('_', ' ')} failed 2 times`)
  }, 60_000)
  test('the look at a change is one of them', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'Please.', { id: 'issue-1', means: 'change' })
    s.agents.willDo('change', changing({ files: { 'src/a.test.ts': 'x\n' }, items: { 'issue-1': ['fixed', 'Done.'] } }))
    s.agents.usually('review_change', failedWith('time', 0.2))
    await s.start()
    await s.passes(5 * HOUR)
    expect(count(s, 'review_change')).toBe(2)
    expect(s.happened()).toEqual([])
  }, 60_000)
  test('runs again after new commits, after other words, and after other settings', async () => {
    const s = await undecided()
    s.agents.usually('decide', failedWith('budget', 5))
    await s.start()
    await s.passes(HOUR)
    expect(count(s, 'decide')).toBe(1)
    s.w.config.addRule({ id: 'r1', repo: 'a/app', situation: 'semantic_conflict', mode: 'decide', guidance: null, date: '2026-12-30', question: 'q1' })
    await s.passes(HOUR)
    expect(count(s, 'decide')).toBe(2)
    s.agents.willDo('change', changing({ over: CALL }))
    await s.pushes('olga', { 'src/c.ts': 'c\n' })
    await s.passes(HOUR)
    expect(count(s, 'decide')).toBe(3)
  }, 60_000)
  test('is still tried without an end if that costs nothing', async () => {
    const s = await undecided()
    s.agents.usually('decide', failedWith('crash', 0))
    await s.start()
    await s.passes(5 * HOUR)
    expect(count(s, 'decide')).toBeGreaterThan(5)
  }, 60_000)
  test('counts also if nobody knows what it cost', async () => {
    const s = await undecided()
    s.agents.usually('decide', DOWN)
    await s.start()
    await s.passes(5 * HOUR)
    expect(count(s, 'decide')).toBe(2)
  }, 60_000)
})
