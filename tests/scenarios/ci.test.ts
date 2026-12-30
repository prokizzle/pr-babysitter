// A PR whose checks fail.
import { describe, expect, test } from 'vitest'
import { APP } from '../fakes/engine.js'
import { read } from '../fakes/facts.js'
import type { Ci } from '../fakes/git-forge.js'
import { after, aStory, changing, deciding, diagnosing, reviewing } from '../fakes/story.js'

const A = 'src/a.ts'
const a = (n: number) => ({ [A]: `export const a = ${n}\n` })
// It passes once the file has this number.
const wants = (n: number): Ci => (file) => ({ test: file(A)?.includes(`= ${n}`) === true ? 'passed' : 'failed' })
const never: Ci = () => ({ test: 'failed' })
const NO_FIX = { cannotFix: true }

test('a failure is diagnosed, fixed and pushed, and the PR merges', async () => {
  const s = await aStory({ ci: wants(2) })
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'expected 2' }))
  s.agents.willDo('change', changing({ files: a(2), message: 'fix: count to 2' }))
  await s.start()
  await s.passes(20)
  expect(s.jobs()).toEqual(['diagnose_ci', 'change', 'review_change'])
  expect(s.happened()).toEqual(['push fix: count to 2', 'merge'])
})

test('a flake is run again, and that uses one attempt', async () => {
  const s = await aStory({ ci: (_, attempt) => ({ test: attempt === 1 ? 'failed' : 'passed' }) })
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'timeout', flake: true }))
  await s.start()
  await s.passes(1)
  expect(s.happened()[0]).toBe('run the failed checks again')
  expect([...s.history().attempts.values()]).toEqual([1])
  await s.passes(12)
  expect(s.happened()).toEqual(['run the failed checks again', 'merge'])
})

test('the same error after two attempts is a hard call, and a decision gives two more', async () => {
  const s = await aStory({ ci: never })
  s.agents.usually('diagnose_ci', diagnosing())
  for (const n of [2, 3, 4, 5]) s.agents.willDo('change', changing({ files: a(n), message: `fix: try ${n}` }))
  s.agents.willDo('decide', deciding('pin the version'))
  await s.start()
  await s.passes(12)
  expect(s.happened()).toEqual([2, 3, 4, 5].map((n) => `push fix: try ${n}`))
  expect(s.events('hard_call.decided')).toMatchObject([{ reason: 'undiagnosed ci: pin the version. it fits best' }])
  expect(s.jobs().filter((j) => j === 'change')).toHaveLength(4)
  expect(s.agents.asked().at(-1)?.run.prompt).toBeDefined()
  expect(s.line()).toMatch(/^blocked: two more tries after a decision did not help/)
})

test('a new error starts its own count', async () => {
  const s = await aStory({ ci: never })
  for (const n of [2, 3, 4]) {
    s.agents.willDo('diagnose_ci', diagnosing({ failure: `expected ${n}` }))
    s.agents.willDo('change', changing({ files: a(n), message: `fix: try ${n}` }))
  }
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'the registry is down', kind: 'outage' }))
  await s.start()
  await s.passes(4)
  expect(s.happened()).toEqual(['push fix: try 2', 'push fix: try 3', 'push fix: try 4'])
  expect(s.jobs()).not.toContain('decide')
})

test('eight changes without a commit by a person are a hard call, whatever each error was', async () => {
  const s = await aStory({ ci: never })
  for (let n = 2; n < 12; n += 1) {
    s.agents.willDo('diagnose_ci', diagnosing({ failure: `expected ${n}` }))
    s.agents.willDo('change', changing({ files: a(n), message: `fix: try ${n}` }))
  }
  s.agents.willDo('decide', deciding('give up', NO_FIX))
  await s.start()
  await s.passes(14)
  expect(s.jobs().filter((j) => j === 'change')).toHaveLength(8)
  expect(s.history().hardCalls).toMatchObject([{ situation: 'undiagnosed_ci', state: 'blocked' }])
  await s.pushes('olga', a(20))
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'expected 99' }))
  s.agents.willDo('change', changing({ files: a(21), message: 'fix: try 21' }))
  await s.passes(3)
  expect(s.happened()).toContain('push fix: try 21')
}, 30_000)

test('each change after the eighth has a decision of its own before it, and there is no eleventh', async () => {
  const s = await aStory({ ci: never })
  for (let n = 2; n < 14; n += 1) {
    s.agents.willDo('diagnose_ci', diagnosing({ failure: `expected ${n}` }))
    s.agents.willDo('change', changing({ files: a(n), message: `fix: try ${n}` }))
  }
  s.agents.usually('decide', deciding('try once more'))
  await s.start()
  await s.passes(18)
  expect(s.jobs().filter((j) => j === 'change' || j === 'decide')).toEqual([...Array<string>(8).fill('change'), 'decide', 'change', 'decide', 'change'])
  expect(s.line()).toContain('10 changes by agents did not finish this PR')
}, 60_000)

test('a coverage gap adds tests, which another agent looks at', async () => {
  const TEST = 'src/b.test.ts'
  const s = await aStory({ ci: (file) => ({ coverage: file(TEST) === null ? 'failed' : 'passed' }) })
  s.agents.willDo('diagnose_ci', diagnosing({ failure: '89% of 90%', kind: 'coverage', gaps: [{ file: 'src/b.ts', lines: '3-5' }] }))
  s.agents.willDo('change', changing({ files: { [TEST]: "test('b', () => {})\n" }, message: 'test: cover b' }))
  await s.start()
  await s.passes(12)
  expect(s.jobs()).toEqual(['diagnose_ci', 'change', 'review_change'])
  expect(s.agents.asked()[1]?.run.prompt).toContain('3-5')
  expect(s.happened()).toEqual(['push test: cover b', 'merge'])
})

test('an outage is waited for, 5, 10, 20 and at most 60 minutes, and uses no attempt', async () => {
  const s = await aStory({ ci: never })
  s.agents.usually('diagnose_ci', diagnosing({ failure: 'registry is down', kind: 'outage' }))
  await s.start()
  let minute = 0
  let at: readonly number[] = []
  for (; minute < 210; minute += 1) {
    const before = s.happened().length
    await s.passes(1)
    if (s.happened().length > before) at = [...at, minute + 1]
  }
  const gaps = at.map((m, i) => m - (at[i - 1] ?? 0))
  // The checks are looked at again about every minute.
  for (const [i, wanted] of [5, 10, 20, 40, 60].entries()) expect(gaps[i], `wait ${i + 1}`).toBeGreaterThanOrEqual(wanted)
  for (const [i, wanted] of [5, 10, 20, 40, 60].entries()) expect(gaps[i], `wait ${i + 1}`).toBeLessThanOrEqual(wanted + 3)
  expect(s.jobs()).not.toContain('change')
}, 60_000)

test('a missing login is asked for, and then the checks run again', async () => {
  const s = await aStory({ ci: (_, attempt) => ({ deploy: attempt === 1 ? 'failed' : 'passed' }) })
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'NPM_TOKEN is not set', kind: 'credentials' }))
  await s.start()
  await s.passes(2)
  expect(s.question()).toMatchObject({ situation: 'missing_credentials', text: expect.stringContaining('NPM_TOKEN') })
  expect(s.happened()).toEqual([])
  await s.answers({ choice: 'approve' })
  await s.passes(12)
  expect(s.happened()).toEqual(['run the failed checks again', 'merge'])
})

test('a missing login blocks the PR without a question if the owner wants none, until the check passes', async () => {
  const s = await aStory({ ci: (_, attempt) => ({ deploy: attempt === 1 ? 'failed' : 'passed' }), settings: '[defaults]\nsandbox = false\n[always_stop]\nmissing_credentials = false\n' })
  s.agents.willDo('diagnose_ci', diagnosing({ failure: 'NPM_TOKEN is not set', kind: 'credentials' }))
  await s.start()
  await s.passes(3)
  expect(s.events('question.asked')).toEqual([])
  expect(s.events('pr.blocked')).toMatchObject([{ reason: expect.stringContaining('NPM_TOKEN is not set') }])
  expect(s.happened()).toEqual([])
  // The owner added it, and ran the check again on the forge.
  const { checks } = s.fake.factsOf(APP, 7)
  const again = checks.ok ? checks.value.map((c) => ({ ...c, state: 'pending' as const, attempt: 2 })) : []
  s.fake.change(APP, 7, { checks: read(again), failed: 0, pending: again.length })
  s.git.finishRerun(7)
  await s.passes(12)
  expect(s.happened()).toEqual(['merge'])
})

describe('a person pushes while an agent works', () => {
  test('so its result is not pushed, its worktree goes, and the next pass works from the new head', async () => {
    const s = await aStory({ ci: wants(2) })
    s.agents.usually('diagnose_ci', diagnosing())
    const gate = Promise.withResolvers<void>()
    s.agents.willDo('change', after(gate.promise, changing({ files: a(2), message: 'fix: too late' })))
    s.agents.willDo('change', changing({ files: a(2), message: 'fix: from the new head' }))
    await s.start()
    while (!s.jobs().includes('change')) await s.passesMeanwhile(0)
    await s.pushes('olga', { 'src/c.ts': 'c\n' }, 'feat: c')
    await s.passesMeanwhile(2)
    gate.resolve()
    await s.passes(4)
    expect(s.happened()).toEqual(['push fix: from the new head', 'merge'])
    expect(s.git.log(7)).toEqual(['feat: change 7', 'feat: c', 'fix: from the new head'])
    expect(s.events('job.done').map((e) => (e.data as { kind: string }).kind)).toEqual(['diagnose_ci', 'change', 'diagnose_ci', 'change', 'review_change'])
    expect(s.events('clean_up')).toMatchObject([{ reason: expect.stringContaining('new head') }])
    expect(s.w.worktrees()).toEqual([])
  })
})

test('a second agent looks at every repair of a check, also at a file that is no test', async () => {
  const PACKAGE = '{ "scripts": { "test": "vitest run" } }\n'
  const s = await aStory({ main: { 'package.json': PACKAGE }, ci: (file) => ({ test: file('package.json') === PACKAGE ? 'failed' : 'passed' }) })
  s.agents.willDo('diagnose_ci', diagnosing())
  s.agents.willDo('change', changing({ files: { 'package.json': PACKAGE.replace('run', 'run --exclude src/pay.test.ts') } }))
  s.agents.willDo('review_change', reviewing('In package.json the test for payments does not run any more.'))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['diagnose_ci', 'change', 'review_change'])
  expect(s.happened()).toEqual([])
  expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining('the test for payments does not run') })
})
