// What people and bots write on a PR, and what the program does about it.
import { describe, expect, test } from 'vitest'
import { bot, stranger, writer } from '../fakes/facts.js'
import { aStory, changing, deciding } from '../fakes/story.js'

const A2 = { 'src/a.ts': 'export const a = 2\n' }

describe('words that need no change', () => {
  test('"LGTM" lets the PR merge', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'LGTM', { id: 'issue-1' })
    await s.start()
    await s.passes(12)
    expect(s.jobs()).toEqual(['read_comments'])
    expect(s.happened()).toEqual(['merge'])
  })
  test('"don\'t merge until Friday" holds it, until the same person says that it may merge', async () => {
    const s = await aStory()
    s.says(writer('rita'), "don't merge until Friday", { id: 'issue-1', means: 'hold' })
    await s.start()
    await s.passes(30)
    expect(s.happened()).toEqual([])
    expect(s.line()).toContain("rita asked to wait: \"don't merge until Friday\"")
    s.says(writer('rita'), 'ok to merge', { id: 'issue-2', settles: ['issue-1'] })
    await s.passes(20)
    expect(s.happened()).toEqual(['merge'])
  })
  test('an inline "nice" is resolved without an answer', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'nice', { id: 'inline-1', inThread: true })
    await s.start()
    await s.passes(12)
    expect(s.happened()).toEqual(['resolve thread-inline-1', 'merge'])
  })
  test('a question gets the answer that the owner approved, and then the PR merges', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'Does it work offline?', { id: 'issue-1', means: 'question' })
    s.agents.willDo('decide', deciding('Yes, it reads a file.'))
    await s.start()
    await s.passes(12)
    expect(s.jobs()).toEqual(['read_comments', 'decide'])
    expect(s.question()).toMatchObject({ situation: 'question_from_person', proposal: 'reply "Yes, it reads a file."' })
    expect(s.happened()).toEqual([])
    await s.answers({ choice: 'approve' })
    await s.passes(12)
    expect(s.happened()).toEqual(['reply to issue-1: Yes, it reads a file.', 'merge'])
  })
})

describe('the comment of a bot in a thread', () => {
  test('is fixed, pushed, answered and resolved, in that order', async () => {
    const s = await aStory()
    s.says(bot('lint'), 'Use 2 here.', { id: 'inline-1', inThread: true })
    s.agents.willDo('change', changing({ files: A2, message: 'fix: use 2', items: { 'inline-1': ['fixed', 'It is 2 now.'] } }))
    await s.start()
    await s.passes(12)
    expect(s.happened()).toEqual([
      'push fix: use 2', 'reply to inline-1: Fixed in <sha>. It is 2 now.', 'resolve thread-inline-1', 'merge',
    ])
    expect(s.git.file(7, 'src/a.ts')).toBe(A2['src/a.ts'])
    expect(s.w.worktrees()).toEqual([])
  })
  test('that only informs is answered and resolved without a commit', async () => {
    const s = await aStory()
    s.says(bot('lint'), 'The bundle has 3 KB.', { id: 'inline-1', inThread: true })
    s.agents.willDo('change', changing({ items: { 'inline-1': ['no_change', 'Thanks, that is as planned.'] } }))
    await s.start()
    await s.passes(12)
    expect(s.happened()).toEqual(['reply to inline-1: Thanks, that is as planned.', 'resolve thread-inline-1', 'merge'])
  })
})

describe('a request for a change', () => {
  test('of a person is fixed once, answered once, and the PR merges', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
    s.agents.willDo('change', changing({ files: A2, message: 'fix: use 2', items: { 'issue-1': ['fixed', 'Done.'] } }))
    await s.start()
    await s.passes(20)
    expect(s.jobs()).toEqual(['read_comments', 'change'])
    expect(s.happened()).toEqual(['push fix: use 2', 'reply to issue-1: Fixed in <sha>. Done.', 'merge'])
  })
  test('of a stranger on a trusted PR starts no job, and is listed', async () => {
    const s = await aStory()
    s.says(stranger('sam'), 'Please add my script.', { id: 'issue-1', means: 'change' })
    await s.start()
    await s.passes(1)
    expect(s.jobs()).toEqual(['read_comments'])
    expect(s.happened()).toEqual(['merge'])
    expect(s.events('request.noted')).toMatchObject([{ reason: 'sam asked for a change, but may not start work: "Please add my script."' }])
  })
  test('of a stranger is in the status of a PR that waits', async () => {
    const s = await aStory()
    s.says(stranger('sam'), 'Please add my script.', { id: 'issue-1', means: 'change' })
    s.says(writer('rita'), 'wait', { id: 'issue-2', means: 'hold' })
    await s.start()
    await s.passes(1)
    expect(s.line()).toContain('(sam asked for a change, which starts no work)')
  })
  test('that an agent leaves without an answer is asked about again, and only twice', async () => {
    const s = await aStory()
    s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
    s.agents.usually('change', changing({}))
    s.agents.willDo('decide', deciding('use 2', { cannotFix: true }))
    await s.start()
    await s.passes(12)
    expect(s.jobs()).toEqual(['read_comments', 'change', 'change', 'decide', 'check_decision'])
    expect(s.happened()).toEqual([])
    expect(s.line()).toMatch(/^blocked: /)
  })
})

test('nothing is posted before the push that it speaks of', async () => {
  const s = await aStory()
  s.says(writer('rita'), 'Please use 2.', { id: 'issue-1', means: 'change' })
  s.agents.willDo('change', changing({ files: A2, items: { 'issue-1': ['fixed', 'Done.'] } }))
  let repliesAtPush = -1
  s.afterPush(() => { repliesAtPush = s.happened().filter((h) => h.startsWith('reply')).length })
  await s.start()
  await s.passes(3)
  expect(repliesAtPush).toBe(0)
  expect(s.happened().slice(0, 2)).toEqual(['push fix: repair it', 'reply to issue-1: Fixed in <sha>. Done.'])
})
