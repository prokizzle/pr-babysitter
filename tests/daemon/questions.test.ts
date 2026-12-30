// Questions and hard calls in the running program: what is stored, what is told, and what the forge is asked to do.
import { expect, test } from 'vitest'
import { questionSubject } from '../../src/core/hard-calls.js'
import type { Answer } from '../../src/core/history.js'
import { withAnswer } from '../../src/core/questions.js'
import { aHardCall, aQuestion, aRound } from '../fakes/decide.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { aComment, aReading, bot, HEAD, MINUTE, OLD_HEAD, read, unreadable, writer } from '../fakes/facts.js'

const DROP = { files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: '@@ -0,0 +1 @@\n+DROP TABLE users;' }]) }
const history = (w: World) => w.journal.history(APP, 7)
const answer = async (w: World, over: Partial<Answer>) => {
  const [question] = history(w).questions.filter((q) => q.state === 'open')
  const result = withAnswer(history(w), question?.id ?? '', { choice: 'approve', text: null, scope: 'once', mode: null, ...over })
  if ('refused' in result) throw new Error(result.refused)
  w.journal.update(APP, 7, result.patch)
  w.fake.change(APP, 7, {})
  // A PR that was quiet for long is looked at less often.
  await w.time.pass(16 * MINUTE)
}

test('a question is stored and told once, and an approval merges the PR', async () => {
  const w = aWorld()
  w.fake.addPr(APP, DROP)
  await w.start()
  await w.time.pass(30 * MINUTE)
  const [question] = history(w).questions
  expect(question).toMatchObject({ id: expect.stringMatching(/^q[0-9a-f]{8}$/), state: 'open', situation: 'irreversible_change' })
  expect(w.journal.since(0, ['question.asked'])).toMatchObject([
    { pr: 7, reason: expect.stringContaining('DROP TABLE users'), data: { id: question?.id } },
  ])
  expect(w.fake.effects()).toEqual([])
  await answer(w, {})
  expect(w.fake.effects()).toEqual(['merge a/app#7'])
})

test('a PR that closes takes its question with it', async () => {
  const w = aWorld()
  w.fake.addPr(APP, DROP)
  await w.start()
  w.fake.change(APP, 7, { state: 'closed' })
  await w.time.pass(5 * MINUTE)
  expect(history(w).questions).toMatchObject([{ state: 'closed' }])
  expect(w.journal.since(0, ['question.closed'])).toMatchObject([{ pr: 7, reason: 'the PR is closed' }])
})

test('an approved answer is posted, settles the question, and is not taken for the words of the owner', async () => {
  const w = aWorld()
  w.fake.addPr(APP, { comments: read([aComment()]) })
  const call = aHardCall({ situation: 'question_from_person', subject: questionSubject('issue-1', 'v1'), problem: 'q', rounds: [aRound({ choice: 'Both.' })] })
  w.journal.update(APP, 7, { readings: [aReading({ kind: 'question' })], hardCalls: [call] })
  await w.start()
  await answer(w, {})
  const comments = w.fake.factsOf(APP, 7).comments
  expect(comments.ok && comments.value.map((c) => c.body)).toEqual(['text', 'Both.'])
  expect(w.fake.effects()).toEqual(['reply a/app#7', 'merge a/app#7'])
  expect(history(w).settledByProgram).toEqual(new Map([['issue-1', 'v1']]))
  expect(history(w).ours.size).toBe(1)
})

test('a superseded PR is closed when the owner approves', async () => {
  const w = aWorld()
  w.fake.addPr(APP, { supersededBy: 9 })
  w.journal.update(APP, 7, { hardCalls: [aHardCall({ situation: 'superseded_pr', subject: '9', problem: 'superseded_pr', rounds: [aRound({ proceed: true })] })] })
  await w.start()
  expect(history(w).questions).toMatchObject([{ situation: 'superseded_pr' }])
  await answer(w, {})
  expect(w.fake.effects()).toEqual(['close a/app#7'])
})

test('a decision without the owner is told, for the summary', async () => {
  const w = aWorld('[defaults]\non_hard_call = "decide"\n')
  w.fake.addPr(APP)
  w.journal.update(APP, 7, { hardCalls: [aHardCall({ rounds: [aRound()] })] })
  await w.start()
  expect(w.journal.since(0, ['hard_call.decided'])).toMatchObject([{ pr: 7, reason: expect.stringContaining('keep both sides') }])
  expect(w.fake.effects()).toEqual(['merge a/app#7'])
})

test('a repo that is only watched asks nothing, and notes what it would have asked', async () => {
  const w = aWorld()
  w.config.saveRepos([w.watched(APP, { mode: 'watch-only' })])
  w.fake.addPr(APP, DROP)
  await w.start()
  expect(w.types()).toContain('would.ask')
  expect(w.journal.since(0, ['question.asked'])).toEqual([])
  expect(history(w).questions).toEqual([])
})

test('a no outlasts a push by nobody knows whom, and ends when a person pushes', async () => {
  const w = aWorld()
  w.fake.addPr(APP, { pushes: unreadable() })
  const refused = aQuestion({
    situation: 'weakened_check', state: 'answered', patchId: 'patch-0', headSha: OLD_HEAD,
    answer: { choice: 'reject', text: null, scope: 'once', mode: null },
  })
  const judgedHead = { sha: OLD_HEAD, patchId: 'patch-0' }
  w.journal.update(APP, 7, { questions: [refused], judgedHead })
  await w.start()
  await w.time.pass(5 * MINUTE)
  expect(history(w)).toMatchObject({ headSeen: { sha: HEAD }, judgedHead, questions: [{ state: 'answered' }] })
  w.fake.change(APP, 7, { pushes: read([{ by: bot('format'), sha: HEAD }]) })
  await w.time.pass(16 * MINUTE)
  expect(history(w)).toMatchObject({ judgedHead: { sha: HEAD, patchId: 'patch-1' }, questions: [{ state: 'answered' }] })
  expect(w.fake.effects()).toEqual([])
  const headSha = 'd'.repeat(40)
  w.fake.change(APP, 7, { headSha, patchId: 'patch-2', pushes: read([{ by: writer('rita'), sha: headSha }]) })
  await w.time.pass(16 * MINUTE)
  expect(history(w).questions).toMatchObject([{ state: 'closed' }])
  expect(w.fake.effects()).toEqual(['merge a/app#7'])
})
