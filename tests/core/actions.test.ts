import { expect, test } from 'vitest'
import { actionId, causeOf, type Action, type JobRequest } from '../../src/core/actions.js'
import type { PrFacts } from '../../src/core/facts.js'
import type { PrHistory } from '../../src/core/history.js'
import { CHANGES } from '../../src/core/problem.js'
import { workId } from '../../src/core/work.js'
import { aHistory, aQuestion, aWork, aWorkspace } from '../fakes/decide.js'
import { aComment, aPr, aThread, HEAD, NOW, OLD_HEAD, read, unreadable, writer } from '../fakes/facts.js'

const idOf = (a: Action, facts: Partial<PrFacts> = {}, history: Partial<PrHistory> = {}) => {
  const f = aPr(facts)
  return actionId('a/app', f.number, a, f.headSha, causeOf(a, f, aHistory(history)))
}
const job = (over: Partial<JobRequest> = {}): Action => ({
  type: 'job',
  job: { kind: 'change', problem: 'conflict', tier: 'mid', input: { stoppedAt: 'c1' }, vendor: 'any', attempt: 1, ...over },
})
const forge = (action: Extract<Action, { type: 'forge' }>['action']): Action => ({ type: 'forge', action })
const work = (attempt: number, step: 'verify' | 'review' | 'push' | 'answer'): Action =>
  ({ type: 'work', workId: workId('conflict', 'change', attempt), step })

const MERGE = forge({ type: 'merge', how: 'now', method: 'squash', sha: HEAD })
const DISARM = forge({ type: 'disarm' })
const RESOLVE = forge({ type: 'resolve', threadId: 'thread-1' })
const REFRESH: Action = { type: 'refresh' }
const CLEAN_UP: Action = { type: 'clean_up', discard: true, why: 'the PR is merged' }

test('the same inputs give the same ID, also after a restart', () => {
  // Written out, because a change of the format would repeat every unfinished action.
  expect(idOf(MERGE)).toMatch(/^merge-[0-9a-f]{32}$/)
  expect(idOf(job({ input: { a: 1, b: 2 } }))).toBe(idOf(job({ input: { b: 2, a: 1 } })))
})

test('every part counts, and parts cannot run into each other', () => {
  const ids = [
    actionId('a/app', 7, REFRESH, HEAD, 'x'),
    actionId('a/other', 7, REFRESH, HEAD, 'x'),
    actionId('a/app', 71, REFRESH, HEAD, 'x'),
    actionId('a/app', 7, DISARM, HEAD, 'x'),
    actionId('a/app', 7, REFRESH, OLD_HEAD, 'x'),
    actionId('a/app', 7, REFRESH, HEAD, 'y'),
    actionId('a/app', 7, REFRESH, `${HEAD}x`, ''),
    actionId('a/app', 7, REFRESH, HEAD, 'x","'),
  ]
  expect(new Set(ids).size).toBe(ids.length)
})

test('different targets have different IDs', () => {
  const ask = (over = {}): Action => ({ type: 'ask', question: aQuestion(over) })
  const actions: readonly Action[] = [
    MERGE,
    forge({ type: 'merge', how: 'admin', method: 'squash', sha: HEAD }),
    RESOLVE,
    forge({ type: 'resolve', threadId: 'thread-2' }),
    forge({ type: 'reply', commentId: 'issue-1', text: 'Fixed', resolve: true }),
    forge({ type: 'reply', commentId: 'issue-2', text: 'Fixed', resolve: true }),
    forge({ type: 'close', text: 'replaced' }),
    forge({ type: 'note_scope', text: 'also the menu' }),
    work(1, 'verify'), work(1, 'review'), work(1, 'push'), work(1, 'answer'),
    job(), job({ kind: 'refactor' }), job({ problem: 'ci' }),
    ask(), ask({ problem: 'ci' }), ask({ situation: 'irreversible_change' }), ask({ subject: '4 to 5' }), ask({ patchId: 'patch-2' }),
    { type: 'none', outcome: 'blocked', waitsFor: 'olga', retryAt: null },
    { type: 'block', why: 'no checks', retryAt: null },
    REFRESH, CLEAN_UP,
  ]
  expect(new Set(actions.map((a) => idOf(a))).size).toBe(actions.length)
})
test('a question that closed can be asked again at the same commit', () => {
  const ask: Action = { type: 'ask', question: aQuestion() }
  const cause = (questions: PrHistory['questions']) => causeOf(ask, aPr(), aHistory({ questions }))
  expect(cause([aQuestion({ state: 'closed' })])).not.toBe(cause([]))
})
test('the wording is not part of the ID', () => {
  expect(idOf({ ...CLEAN_UP, why: 'the head moved' })).toBe(idOf(CLEAN_UP))
  expect(idOf({ type: 'ask', question: aQuestion({ text: 'other words', proposal: 'b' }) })).toBe(
    idOf({ type: 'ask', question: aQuestion() }))
})
test.each<[string, (text: string) => Action]>([
  ['reply', (text) => forge({ type: 'reply', commentId: 'issue-1', text, resolve: true })],
  ['close', (text) => forge({ type: 'close', text })],
  ['note_scope', (text) => forge({ type: 'note_scope', text })],
])('other words for the same %s give the same ID', (_, action) =>
  expect(idOf(action('one'))).toBe(idOf(action('two'))))
test('an input that is not plain JSON has no ID, because two of them would share one', () =>
  expect(() => idOf(job({ input: { seen: new Map([['a', 1]]) } }))).toThrow('plain JSON'))

test('a second attempt at one head has new IDs for its job, verify and review', () => {
  expect(idOf(job({ attempt: 2 }))).not.toBe(idOf(job()))
  expect(idOf(work(2, 'verify'))).not.toBe(idOf(work(1, 'verify')))
  expect(idOf(work(2, 'review'))).not.toBe(idOf(work(1, 'review')))
})
test('two conflict rounds with one attempt number have different IDs', () =>
  expect(idOf(job({ input: { stoppedAt: 'c2' } }))).not.toBe(idOf(job())))
test('two comment readings at one head have different IDs', () => {
  const reading = (version: string) => job({ kind: 'read_comments', input: [{ commentId: 'issue-1', version }] })
  expect(idOf(reading('v2'))).not.toBe(idOf(reading('v1')))
})
test('a second arming on one head has a new disarm ID', () => {
  const armedAt = (at: number) => idOf(DISARM, { armed: true, autoMerge: { at, by: writer('olga') } })
  expect(armedAt(NOW)).not.toBe(armedAt(NOW - 1))
})
test('without a time of arming, the last disarm makes the next one new', () =>
  expect(idOf(DISARM, { armed: true }, { lastDisarmId: 'd1' })).not.toBe(idOf(DISARM, { armed: true })))
test('a merge after a disarm is a new one', () =>
  expect(idOf(MERGE, {}, { lastDisarmId: 'd1' })).not.toBe(idOf(MERGE)))
test('a moved base makes a refresh new', () =>
  expect(idOf(REFRESH, { baseSha: 'd'.repeat(40) })).not.toBe(idOf(REFRESH)))
test('another worktree makes a clean-up new', () => {
  const at = (path: string) => idOf(CLEAN_UP, {}, { workspace: aWorkspace({ path }) })
  expect(at('/worktrees/2')).not.toBe(at('/worktrees/1'))
})
test('a thread that got a new comment is resolved again', () => {
  const version = (v: string): Partial<PrFacts> => ({
    threads: read([aThread()]), comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', version: v })]),
  })
  expect(idOf(RESOLVE, version('v2'))).not.toBe(idOf(RESOLVE, version('v1')))
})
test('actions that name their target need no cause', () => {
  const none = (a: Action) => causeOf(a, aPr({ threads: read([]) }), aHistory())
  expect(causeOf(RESOLVE, aPr({ threads: unreadable() }), aHistory())).toBe('')
  expect([RESOLVE, forge({ type: 'close', text: 'replaced' }), CLEAN_UP, MERGE].map(none)).toEqual(['', '', '', ''])
})

test('a change that starts after another one has ended is a new one, and so are the steps of its work', () => {
  const after = (changes: number, a: Action) => causeOf(a, aPr(), aHistory({ attempts: new Map([[CHANGES, changes]]) }))
  const job = (kind: 'change' | 'decide'): Action => ({ type: 'job', job: { kind, problem: 'p', tier: 'mid', input: null, vendor: 'any', attempt: 1 } })
  for (const a of [job('change'), work(1, 'verify')]) expect(after(2, a)).not.toBe(after(1, a))
  expect(after(2, job('decide'))).toBe(after(1, job('decide')))
})

test('a reply to an edited comment is a new one, whatever the wording', () => {
  const reply = (text: string) => forge({ type: 'reply', commentId: 'issue-1', text, resolve: true })
  const at = (version: string): Partial<PrFacts> => ({ comments: read([aComment({ version })]) })
  expect(idOf(reply('one'), at('v2'))).not.toBe(idOf(reply('one'), at('v1')))
  expect(idOf(reply('two'), at('v1'))).toBe(idOf(reply('one'), at('v1')))
  expect(causeOf(reply('one'), aPr({ comments: unreadable() }), aHistory())).toBe('')
  expect(causeOf(reply('one'), aPr(), aHistory())).toBe('')
})
test('a scope note for new work is a new one', () => {
  const note = forge({ type: 'note_scope', text: 'also the menu' })
  const of = (id: string) => idOf(note, {}, { work: aWork({ id }) })
  expect(of('work-2')).not.toBe(of('work-1'))
  expect(causeOf(note, aPr(), aHistory())).toBe('')
})
