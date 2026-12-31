// Changes that are not simply pushed: they fail a check, weaken one, hold a secret, or need a decision.
import { describe, expect, test } from 'vitest'
import { writer } from '../fakes/facts.js'
import type { Ci } from '../fakes/git-forge.js'
import { after, aStory, changing, deciding, diagnosing, reviewing, type StoryOptions } from '../fakes/story.js'

const A = 'src/a.ts'
const TEST = 'src/a.test.ts'
const a = (n: number) => ({ [A]: `export const a = ${n}\n` })
const wants = (n: number): Ci => (file) => ({ test: file(A)?.includes(`= ${n}`) === true ? 'passed' : 'failed' })
const FREE = '[defaults]\nsandbox = false\n'
const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')

// Rita asks for a change, and an agent answers.
const asked = async (o: StoryOptions = {}) => {
  const s = await aStory(o)
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  return s
}
const DONE = { items: { 'issue-1': ['fixed', 'Done.'] } } as const

describe('the check command of the repo', () => {
  test('decides whether a change is pushed, and the next try hears why the last one failed', async () => {
    const s = await asked({ settings: `${FREE}check_command = "grep -q '= 2' src/a.ts || { echo wrong number; exit 1; }"\n` })
    s.agents.willDo('change', changing({ files: a(3), message: 'fix: use 3', ...DONE }), changing({ files: a(2), message: 'fix: use 2', ...DONE }))
    await s.start()
    await s.passes(3)
    expect(s.agents.asked().at(-1)?.run.prompt).toContain('wrong number')
    expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  })
  test('leaves nothing of its own in the commit', async () => {
    const s = await asked({ settings: `${FREE}check_command = "echo built > built.txt; echo changed >> src/a.ts"\n` })
    s.agents.willDo('change', changing({ files: a(2), ...DONE }))
    await s.start()
    await s.passes(3)
    expect(s.git.file(7, 'built.txt')).toBeNull()
    expect(s.git.file(7, A)).toBe(a(2)[A])
  })
})

describe('a change that weakens a check', () => {
  const SKIPPED = { [TEST]: "test.skip('a', () => expect(a).toBe(1))\n" }
  test.each(['second-opinion', 'decide'])('is asked about, and not pushed while the question is open: %s', async (mode) => {
    const s = await asked({ settings: `${FREE}[autonomy.situations]\nproduct_decision = "${mode}"\nundiagnosed_ci = "${mode}"\n` })
    s.agents.willDo('change', changing({ files: SKIPPED, message: 'test: skip it', ...DONE }))
    await s.start()
    await s.passes(30)
    expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining(TEST) })
    expect(s.happened()).toEqual([])
    await s.answers({ choice: 'approve' })
    expect(s.happened()).toEqual(['push test: skip it', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  })
  test('is also asked about if only the other agent sees it', async () => {
    const s = await asked()
    s.agents.willDo('change', changing({ files: { [TEST]: "test('a', () => expect(a).toBeDefined())\n" }, ...DONE }))
    s.agents.willDo('review_change', reviewing('In src/a.test.ts the value is no longer compared.'))
    await s.start()
    await s.passes(3)
    expect(s.jobs()).toEqual(['read_comments', 'change', 'review_change'])
    expect(s.question()).toMatchObject({ situation: 'weakened_check', text: expect.stringContaining('no longer compared') })
    expect(s.happened()).toEqual([])
  })
  test('goes away if the owner says no', async () => {
    const s = await asked()
    s.agents.willDo('change', changing({ files: SKIPPED, ...DONE }))
    await s.start()
    await s.passes(2)
    await s.answers({ choice: 'reject' })
    await s.passes(3)
    expect(s.happened()).toEqual([])
    expect(s.w.worktrees()).toEqual([])
    expect(s.line()).toContain('the owner said no')
  })
})

test('a changed test file is looked at by another agent before the push', async () => {
  const s = await asked()
  s.agents.willDo('change', changing({ files: { ...a(2), [TEST]: "test('a', () => expect(a).toBe(2))\n" }, message: 'fix: use 2', ...DONE }))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['read_comments', 'change', 'review_change'])
  expect(s.agents.asked().at(-1)?.run.prompt).toContain('toBe(2)')
  expect(s.happened()[0]).toBe('push fix: use 2')
})

describe('a secret', () => {
  test.each<[string, Parameters<typeof changing>[0]]>([
    ['reply', { files: a(2), items: { 'issue-1': ['fixed', `I used ${SECRET}.`] } }],
    ['commit message', { files: a(2), message: `fix: use ${SECRET}`, ...DONE }],
    ['new line of code', { files: { [A]: `export const a = '${SECRET}'\n` }, ...DONE }],
  ])('in a %s is not published, and the PR is blocked', async (_, edit) => {
    const s = await asked()
    s.agents.usually('change', changing(edit))
    await s.start()
    await s.passes(10)
    expect(s.happened()).toEqual([])
    expect(s.jobs()).toEqual(['read_comments', 'change'])
    expect(s.line()).toMatch(/^blocked: .*secret.*GitHub token/)
    expect(JSON.stringify(s.journal.since(0))).not.toContain(SECRET)
    expect(s.w.worktrees()).toEqual([])
  })
})

describe('a cause in the structure', () => {
  const needsIt = diagnosing({ needsRefactor: true, cause: 'two files do one thing' })
  const REFACTORED = changing({ files: { 'src/one.ts': 'one\n' }, message: 'refactor: one file for one thing', over: { summary: 'Both files are one now.' } })
  test('is changed first, in a commit of its own, and the PR says so', async () => {
    const s = await aStory({ ci: wants(2) })
    s.agents.willDo('diagnose_ci', needsIt)
    s.agents.willDo('refactor', REFACTORED)
    s.agents.willDo('change', changing({ files: a(2), message: 'fix: count to 2' }))
    await s.start()
    await s.passes(12)
    expect(s.jobs()).toEqual(['diagnose_ci', 'refactor', 'review_change', 'change', 'review_change'])
    expect(s.agents.asked()[1]?.run.tier).toBe('strong')
    expect(s.git.log(7)).toEqual(['feat: change 7', 'refactor: one file for one thing', 'fix: count to 2'])
    expect(s.happened()).toEqual([
      'push refactor: one file for one thing, fix: count to 2', expect.stringMatching(/^note: .*Both files are one now\./), 'merge',
    ])
    expect(s.events('note_scope.done')).toHaveLength(1)
  })
  test('can also be found by the agent that was to fix it', async () => {
    const s = await asked()
    s.agents.willDo('change', changing({ over: { needsRefactor: 'two files do one thing' } }), changing({ files: a(2), message: 'fix: use 2', ...DONE }))
    s.agents.willDo('refactor', REFACTORED)
    await s.start()
    await s.passes(3)
    expect(s.jobs()).toEqual(['read_comments', 'change', 'refactor', 'change'])
    expect(s.happened()[0]).toBe('push refactor: one file for one thing, fix: use 2')
  })
  test('is left alone if the refactor breaks a test that passed, and that is a hard call', async () => {
    const s = await asked({ settings: `${FREE}check_command = "test ! -e src/one.ts || { echo one is there; exit 1; }"\n` })
    s.agents.willDo('change', changing({ over: { needsRefactor: 'two files do one thing' } }), changing({ files: a(2), message: 'fix: use 2', ...DONE }))
    s.agents.willDo('refactor', REFACTORED)
    s.agents.willDo('decide', deciding('fix it without a refactor'))
    await s.start()
    await s.passes(3)
    expect(s.events('hard_call.decided')).toMatchObject([{ reason: 'refactor broke test: fix it without a refactor. it fits best' }])
    expect(s.git.log(7)).toEqual(['feat: change 7', 'fix: use 2'])
  })
})

test('a decision that an agent leaves open is made by two others, and then carried out', async () => {
  const s = await asked()
  s.agents.willDo('change',
    changing({ over: { hardCall: { situation: 'product_decision', question: 'Is 2 for all users?' } } }),
    changing({ files: a(2), message: 'fix: use 2', ...DONE }))
  s.agents.willDo('decide', deciding('for all users'))
  await s.start()
  await s.passes(3)
  expect(s.jobs()).toEqual(['read_comments', 'change', 'decide', 'check_decision', 'change'])
  expect(s.agents.asked()[2]?.run.prompt).toContain('Is 2 for all users?')
  expect(s.happened()[0]).toBe('push fix: use 2')
})

test('a login that an agent misses is asked for once', async () => {
  const s = await asked()
  s.agents.willDo('change', changing({ over: { missingCredential: 'NPM_TOKEN' } }), changing({ files: a(2), message: 'fix: use 2', ...DONE }))
  await s.start()
  await s.passes(2)
  expect(s.question()).toMatchObject({ situation: 'missing_credentials', text: expect.stringContaining('NPM_TOKEN') })
  await s.answers({ choice: 'approve' })
  await s.passes(2)
  expect(s.happened()[0]).toBe('push fix: use 2')
})

test('what an agent finished while the owner had paused is pushed only after `resume`', async () => {
  const s = await asked()
  const gate = Promise.withResolvers<void>()
  s.agents.willDo('change', after(gate.promise, changing({ files: a(2), message: 'fix: use 2', ...DONE })))
  await s.start()
  while (!s.jobs().includes('change')) await s.passesMeanwhile(0)
  s.w.config.saveRepos([s.w.watched('a/app', { paused: true })])
  gate.resolve()
  await s.passes(20)
  expect(s.history().work).toMatchObject({ state: 'returned' })
  expect(s.happened()).toEqual([])
  s.w.config.saveRepos([s.w.watched('a/app')])
  await s.passes(3)
  expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
})
