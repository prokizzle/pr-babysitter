// Each kind of answer to each kind of question, and what others see of it.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { bot, read, writer } from '../fakes/facts.js'
import { mustHave } from '../fakes/must-have.js'
import { aStory, changing, deciding, type Story, type StoryOptions } from '../fakes/story.js'

const A = 'src/a.ts'
const TEST = 'src/a.test.ts'
const a = (n: number) => ({ [A]: `export const a = ${n}\n` })
const ASK = '[defaults]\nsandbox = false\non_hard_call = "ask-me"\n'
const DONE = { items: { 'issue-1': ['fixed', 'Done.'] } } as const
const REPLY = 'reply to issue-1: Fixed in <sha>. Done.'
const USE_2 = changing({ files: a(2), message: 'fix: use 2', ...DONE })
const OPEN = changing({ over: { hardCall: { situation: 'product_decision', question: 'Is 2 for all users?' } } })
const DROP = { 'db/migrations/1.sql': 'DROP TABLE users;\n' }

const begin = async (o: StoryOptions, prepare: (s: Story) => void = () => {}): Promise<Story> => {
  const s = await aStory({ settings: ASK, ...o })
  prepare(s)
  await s.start()
  await s.passes(3)
  mustHave(s.question(), 'the question')
  return s
}

describe('a decision about the product, with the change prepared', () => {
  const asked = () => begin({}, (s) => {
    s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
    s.agents.willDo('change', OPEN, USE_2)
    s.agents.willDo('decide', deciding('for all users'))
  })
  test('is shown with its files and its worktree, and approve pushes just that', async () => {
    const s = await asked()
    const { questions } = await s.commands().questions({})
    expect(questions).toMatchObject([{
      situation: 'product_decision', pr: 7, link: s.fake.factsOf('a/app', 7).url, proposal: 'for all users', prepared: { files: [A] },
    }])
    expect(existsSync(join(mustHave(questions[0]?.prepared?.path, 'the worktree'), A))).toBe(true)
    expect(s.happened()).toEqual([])
    const jobs = s.jobs().length
    await s.answers({ choice: 'approve' })
    expect(s.happened()).toEqual(['push fix: use 2', REPLY, 'merge'])
    expect(s.jobs()).toHaveLength(jobs)
  })
  test('reject throws the change away, and the PR waits for new commits', async () => {
    const s = await asked()
    await s.answers({ choice: 'reject' })
    await s.passes(3)
    expect(s.happened()).toEqual([])
    expect(s.w.worktrees()).toEqual([])
    expect(s.line()).toContain('the owner said no')
  })
  test('instead makes another change, which is pushed without a new question', async () => {
    const s = await asked()
    s.agents.willDo('change', changing({ files: a(3), message: 'fix: use 3', ...DONE }))
    await s.answers({ choice: 'instead', text: 'only for new users' })
    await s.passes(2)
    expect(s.agents.asked().at(-1)?.run.prompt).toContain('only for new users')
    expect(s.happened()).toEqual(['push fix: use 3', REPLY, 'merge'])
  })
  test('always also decides the next such case in this repo, without a question', async () => {
    const s = await begin({ prs: [7, 8] }, (st) => {
      st.fake.change('a/app', 8, { draft: true })
      st.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
      st.agents.willDo('change', OPEN, USE_2)
      st.agents.willDo('decide', deciding('for all users'))
    })
    await s.answers({ choice: 'instead', text: 'always for all users', mode: 'decide' })
    expect(s.w.config.current().rules).toMatchObject([{ repo: 'a/app', situation: 'product_decision', mode: 'decide', guidance: 'always for all users' }])
    s.fake.change('a/app', 7, { state: 'closed' })
    await s.passes(3)
    s.says(writer('rita'), 'Please use 2 here too.', { id: 'issue-2', means: 'change', pr: 8 })
    s.agents.willDo('change', OPEN, changing({ files: a(2), message: 'fix: use 2', items: { 'issue-2': ['fixed', 'Done.'] } }))
    s.agents.willDo('decide', deciding('for all users'))
    s.fake.change('a/app', 8, { draft: false })
    await s.passes(3)
    expect(s.question(8)).toBeUndefined()
    expect(s.agents.asked().filter(({ run }) => run.prompt.includes('always for all users')).length).toBeGreaterThan(1)
    expect(s.journal.since(0, ['question.asked'])).toHaveLength(1)
    expect(s.happened()).toContain('#8 push fix: use 2')
  })
  test('approve pushes nothing over commits that somebody made meanwhile, and does not approve them', async () => {
    const s = await asked()
    await s.pushes('olga', { [A]: 'export const a = 5\n' }, 'feat: five')
    s.agents.willDo('change', OPEN, USE_2)
    s.agents.willDo('decide', deciding('for all users'))
    // The program has not looked since.
    await s.answers({ choice: 'approve' })
    await s.passes(2)
    expect(s.happened()).toEqual([])
    expect(s.git.log(7)).toEqual(['feat: change 7', 'feat: five'])
    expect(s.question()).toMatchObject({ situation: 'product_decision', headSha: s.fake.factsOf('a/app', 7).headSha })
  })
})

describe('a change that makes a check weaker', () => {
  test('is approved only for the code that was shown', async () => {
    const SKIPPED = { [TEST]: "test.skip('a', () => expect(a).toBe(1))\n" }
    const s = await begin({}, (st) => {
      st.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
      st.agents.usually('change', changing({ files: SKIPPED, message: 'test: skip it', ...DONE }))
    })
    await s.pushes('olga', { 'src/x.ts': 'x\n' }, 'feat: x')
    await s.answers({ choice: 'approve' })
    await s.passes(2)
    expect(s.happened()).toEqual([])
    expect(s.question()).toMatchObject({ situation: 'weakened_check' })
  })
})

describe('a change that cannot be undone', () => {
  const asked = () => begin({ files: DROP })
  test('merges when approved', async () => {
    const s = await asked()
    await s.answers({ choice: 'approve' })
    expect(s.happened()).toEqual(['merge'])
  })
  test('never merges when rejected, until the code changes', async () => {
    const s = await asked()
    await s.answers({ choice: 'reject' })
    await s.passes(20)
    expect(s.happened()).toEqual([])
    expect(s.line()).toContain('the owner said no')
    await s.pushes('olga', { 'db/migrations/1.sql': null, 'src/x.ts': 'x\n' }, 'feat: keep them')
    await s.passes(16)
    expect(s.happened()).toEqual(['merge'])
  })
  test('is changed first if the owner says how', async () => {
    const s = await asked()
    s.agents.willDo('change', changing({ files: { 'db/migrations/1.sql': 'ALTER TABLE users RENAME TO old_users;\n' }, message: 'fix: keep the table' }))
    await s.answers({ choice: 'instead', text: 'rename the table' })
    await s.passes(2)
    expect(s.agents.asked().find(({ run }) => run.prompt.includes('rename the table'))).toBeDefined()
    expect(s.happened()[0]).toBe('push fix: keep the table')
  })
  test('is asked about again if somebody pushed other code before the answer came', async () => {
    const s = await asked()
    const first = s.question()
    await s.pushes('olga', { 'db/migrations/2.sql': 'DROP TABLE orders;\n' }, 'feat: more')
    await s.answers({ choice: 'approve' })
    await s.passes(3)
    expect(s.happened()).toEqual([])
    expect(s.question()).toMatchObject({ situation: 'irreversible_change', text: expect.stringContaining('orders') })
    expect(s.question()?.id).not.toBe(first?.id)
  })
})

describe('a question from a person', () => {
  const asked = () => begin({}, (s) => {
    s.says(writer('rita'), 'Why 1?', { id: 'issue-1', means: 'question' })
    s.agents.willDo('decide', deciding('It is the default.'))
  })
  test.each([
    ['approve', null, ['reply to issue-1: It is the default.', 'merge']],
    ['instead', 'Ask me on Monday.', ['reply to issue-1: Ask me on Monday.', 'merge']],
  ] as const)('is answered in the words of the proposal or of the owner: %s', async (choice, text, seen) => {
    const s = await asked()
    await s.answers({ choice, text })
    await s.passes(1)
    expect(s.happened()).toEqual(seen)
  })
  test('gets no reply when the owner rejects it', async () => {
    const s = await asked()
    await s.answers({ choice: 'reject' })
    await s.passes(3)
    expect(s.happened()).toEqual([])
    expect(s.question()).toBeUndefined()
  })
})

describe('a PR that another one replaces', () => {
  // The agent would keep it.
  const asked = () => begin({ pr: { supersededBy: 9 } }, (s) => s.agents.willDo('decide', deciding('keep it', { proceed: false })))
  test.each([['approve', null, ['close']], ['reject', null, ['merge']], ['instead', 'keep it', ['merge']]] as const)('%s', async (choice, text, seen) => {
    const s = await asked()
    await s.answers({ choice, text })
    await s.passes(1)
    expect(s.happened()).toEqual(seen)
  })
})

describe('a major dependency update', () => {
  const by = bot('dependabot')
  const update = { author: by, dependencyUpdate: read({ changes: [{ name: 'left-pad', from: '1.0.0', to: '2.0.0' }] }) }
  // The agent would not take it.
  const asked = () => begin({ pr: update }, (s) => s.agents.willDo('decide', deciding('not yet', { proceed: false })))
  test('merges when approved, also against the advice, but not before its checks pass', async () => {
    const s = await asked()
    s.fake.change('a/app', 7, { pending: 1, checks: read([{ name: 'test', state: 'pending', runId: '1', attempt: 1, link: null }]) })
    await s.answers({ choice: 'approve' })
    await s.passes(3)
    expect(s.happened()).toEqual([])
    s.fake.change('a/app', 7, { pending: 0, checks: read([{ name: 'test', state: 'passed', runId: '1', attempt: 1, link: null }]) })
    await s.passes(3)
    expect(s.happened()).toEqual(['merge'])
  })
  test.each([['reject', null], ['instead', 'after the release']] as const)('does not merge after %s', async (choice, text) => {
    const s = await asked()
    await s.answers({ choice, text })
    await s.passes(20)
    expect(s.happened()).toEqual([])
  })
})

test('the program goes on after an answer that came right before it was stopped', async () => {
  const s = await begin({ files: DROP })
  await s.stop()
  await s.commands().answer({ id: mustHave(s.question()?.id, 'the question'), choice: 'approve', text: null, always: null })
  expect(s.happened()).toEqual([])
  await s.start()
  await s.passes(1)
  expect(s.happened()).toEqual(['merge'])
})
