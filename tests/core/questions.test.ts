import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import type { Answer, HardCall, PrHistory, Question } from '../../src/core/history.js'
import { ciProblem } from '../../src/core/problem.js'
import {
  answerTo, callQuestion, credentialQuestion, irreversibleQuestion, questionFrom, refusal, ruleFrom, stillApplies, wasRefused, withAnswer, workQuestion,
} from '../../src/core/questions.js'
import { SITUATIONS, STOP_ITEMS } from '../../src/core/settings-schema.js'
import { aHardCall, aHistory, aQuestion, aRound, aWork } from '../fakes/decide.js'
import { aPr, HEAD, OLD_HEAD } from '../fakes/facts.js'

const anAnswer = (over: Partial<Answer> = {}): Answer => ({ choice: 'approve', text: null, scope: 'once', mode: null, ...over })
const REJECT = anAnswer({ choice: 'reject' })
const INSTEAD = anAnswer({ choice: 'instead', text: 'use the old one' })
const after = (h: PrHistory, a: Answer, id = 'question-1'): PrHistory => {
  const result = withAnswer(h, id, a)
  if ('refused' in result) throw new Error(result.refused)
  return { ...h, ...result.patch }
}
const refusedBy = (h: PrHistory, a: Answer, id = 'question-1') => {
  const result = withAnswer(h, id, a)
  return 'refused' in result ? result.refused : null
}
const asking = (q: Partial<Question> = {}, call: Partial<HardCall> | null = null, rest: Partial<PrHistory> = {}) =>
  aHistory({
    questions: [aQuestion(q)],
    hardCalls: call === null ? [] : [aHardCall({ state: 'asked', rounds: [aRound()], ...call })],
    ...rest,
  })

describe('approve', () => {
  test('lets the held work of that question go on, and no other', () => {
    const held = (problem: string) => asking({}, {}, { work: aWork({ state: 'reviewed', needsAnswer: true, problem }) })
    const h = after(held('comments'), anAnswer())
    expect(h).toMatchObject({ work: { needsAnswer: false, state: 'reviewed' }, hardCalls: [{ state: 'applied' }], questions: [{ state: 'answered', answer: anAnswer() }] })
    // What is pushed is the first attempt of the new round.
    expect(h.attempts.get('comments')).toBe(1)
    expect(after(held('other'), anAnswer()).work).toMatchObject({ needsAnswer: true })
  })
  test('for missing credentials means: try again', () => {
    const h = after(asking({ situation: 'missing_credentials', problem: 'p' }, null, { attempts: new Map([['p', 2]]) }), anAnswer())
    expect(h.attempts.get('p')).toBe(0)
  })
  test('takes a major update, and leaves what others will see to be carried out', () => {
    expect(after(asking({ subject: 's' }, { situation: 'major_dependency_update', subject: 's' }), anAnswer()).hardCalls).toMatchObject([{ state: 'applied', rounds: [{ proceed: true }] }])
    for (const situation of ['superseded_pr', 'question_from_person'] as const)
      expect(after(asking({ subject: 's', proposal: 'x' }, { situation, subject: 's' }), anAnswer()).hardCalls).toMatchObject([{ state: 'asked' }])
  })
  test('touches only the call that was asked about', () =>
    expect(after(asking({}, { problem: 'other' }), anAnswer()).hardCalls).toMatchObject([{ state: 'asked' }]))
})

describe('instead', () => {
  test("drops the held work, and the owner's words are the choice", () => {
    const h = after(asking({}, {}, { work: aWork({ needsAnswer: true }), attempts: new Map([['comments', 2]]) }), INSTEAD)
    expect(h).toMatchObject({ work: { state: 'dropped' }, hardCalls: [{ state: 'applied', rounds: [{ choice: 'use the old one' }] }] })
    expect(h.attempts.get('comments')).toBe(0)
  })
  test('is no permission for a major update, and keeps a superseded PR open', () => {
    expect(after(asking({ subject: 's' }, { situation: 'major_dependency_update', subject: 's' }), INSTEAD).hardCalls).toMatchObject([{ state: 'blocked' }])
    expect(after(asking({ subject: 's' }, { situation: 'superseded_pr', subject: 's' }), INSTEAD).hardCalls).toMatchObject([{ state: 'applied', rounds: [{ proceed: false }] }])
  })
  test('needs words', () => {
    expect(refusedBy(asking(), anAnswer({ choice: 'instead', text: '  ' }))).toContain('what to do')
    expect(refusedBy(asking(), anAnswer({ choice: 'instead' }))).toContain('what to do')
  })
})

describe('reject', () => {
  test('drops the held work and closes the call', () => {
    const h = after(asking({}, {}, { work: aWork({ needsAnswer: true }) }), REJECT)
    expect(h).toMatchObject({ work: { state: 'dropped' }, hardCalls: [{ state: 'closed' }], attempts: new Map() })
    expect(refusal(h, aPr())).toMatchObject({ id: 'question-1' })
  })
  test('stops a refused major update and keeps a superseded PR open', () => {
    expect(after(asking({ subject: 's' }, { situation: 'major_dependency_update', subject: 's' }), REJECT).hardCalls).toMatchObject([{ state: 'closed' }])
    expect(after(asking({ subject: 's' }, { situation: 'superseded_pr', subject: 's' }), REJECT).hardCalls).toMatchObject([{ state: 'applied', rounds: [{ proceed: false }] }])
  })
  test('blocks, except for a superseded PR and the question of a person', () => {
    const blocks = (over: Partial<Question>, facts: Partial<PrFacts> = {}) =>
      refusal(aHistory({ questions: [aQuestion({ state: 'answered', answer: REJECT, ...over })] }), aPr(facts)) !== undefined
    expect(blocks({})).toBe(true)
    expect(blocks({ situation: 'superseded_pr' })).toBe(false)
    expect(blocks({ situation: 'question_from_person' })).toBe(false)
    expect(blocks({ state: 'closed' })).toBe(false)
    expect(blocks({ answer: anAnswer() })).toBe(false)
    // The first counts until the change is another one, and the second until somebody pushes.
    expect(blocks({ situation: 'irreversible_change' }, { patchId: 'patch-2' })).toBe(false)
    expect(blocks({ situation: 'weakened_check' }, { patchId: 'patch-2' })).toBe(true)
  })
})

test('an answer that cannot count is refused with the reason', () => {
  expect(refusedBy(asking(), anAnswer(), 'nope')).toBe('there is no question nope')
  expect(refusedBy(asking({ state: 'closed' }), anAnswer())).toContain('closed')
  expect(refusedBy(asking({ situation: 'question_from_person', proposal: null }), anAnswer())).toContain('no reply')
  expect(refusedBy(asking({ situation: 'question_from_person', proposal: 'x' }), anAnswer())).toBeNull()
  expect(refusedBy(asking(), anAnswer({ scope: 'always' }))).toContain('mode')
  expect(refusedBy(asking(), anAnswer({ scope: 'always', mode: 'decide' }))).toBeNull()
  expect(refusedBy(asking({ situation: 'irreversible_change' }), anAnswer({ scope: 'always', mode: 'decide' }))).toContain('[always_stop] irreversible_change = false')
})

describe('a standing rule', () => {
  test('has the mode and the words of the owner', () => {
    const rule = ruleFrom(aQuestion(), anAnswer({ scope: 'always', mode: 'decide', text: ' Prefer speed. ' }), 'a/app', '2026-12-30')
    expect(rule).toEqual({ id: 'rule-question-1', repo: 'a/app', situation: 'product_decision', mode: 'decide', guidance: 'Prefer speed.', date: '2026-12-30', question: 'question-1' })
    for (const text of [null, ' ']) expect(ruleFrom(aQuestion(), anAnswer({ mode: 'ask-me', text }), 'a/app', '2026-12-30')).toMatchObject({ guidance: null })
  })
  test.each(STOP_ITEMS)('cannot turn off %s, and names the setting that can', (situation) =>
    expect(ruleFrom(aQuestion({ situation }), anAnswer({ mode: 'decide' }), 'a/app', '2026-12-30')).toEqual({ refused: expect.stringContaining(`[always_stop] ${situation} = false`) }))
  test('never allows weakened checks', () =>
    expect(ruleFrom(aQuestion({ situation: 'weakened_check' }), anAnswer({ mode: 'decide' }), 'a/app', '2026-12-30')).toEqual({ refused: expect.not.stringContaining('always_stop') }))
})

describe('how long a question stands', () => {
  const stands = (q: Partial<Question>, facts: Partial<PrFacts> = {}) => stillApplies(aQuestion(q), aPr(facts))
  test('as long as the patch is the same, also after a rebase', () => {
    expect(stands({ headSha: OLD_HEAD })).toBe(true)
    expect(stands({}, { patchId: 'patch-2' })).toBe(false)
  })
  test('without a patch ID the commit counts', () => {
    expect(stands({ patchId: null })).toBe(true)
    expect(stands({ patchId: null, headSha: OLD_HEAD })).toBe(false)
    expect(stands({ headSha: OLD_HEAD }, { patchId: null })).toBe(false)
  })
  test('until the PR closes or its problem is gone', () => {
    expect(stands({}, { state: 'merged' })).toBe(false)
    expect(stands({ problem: ciProblem('test', 'e') })).toBe(false)
  })
  test('and one with a subject for as long as that is the same, whatever the patch', () => {
    expect(stands({ situation: 'superseded_pr', subject: '9' }, { supersededBy: 9, patchId: 'patch-2' })).toBe(true)
    expect(stands({ situation: 'superseded_pr', subject: '9' })).toBe(false)
  })
  test('an answer counts for as long as its question would', () => {
    const h = aHistory({ questions: [aQuestion({ situation: 'irreversible_change', state: 'answered', answer: anAnswer() })] })
    expect(answerTo(h, 'irreversible_change', aPr())).toEqual(anAnswer())
    expect(answerTo(h, 'irreversible_change', aPr({ patchId: 'patch-2' }))).toBeNull()
    expect(answerTo(h, 'weakened_check', aPr())).toBeNull()
  })
  test('the same thing is not asked again after a no', () => {
    const n = irreversibleQuestion(aPr(), ['x'])
    const h = (over: Partial<Question>) => aHistory({ questions: [{ ...questionFrom('ask-1', n), state: 'closed', answer: REJECT, ...over }] })
    expect(wasRefused(h({}), n, aPr())).toBe(true)
    expect([h({ answer: null }), h({ problem: 'p' }), h({ subject: 's' }), h({ situation: 'weakened_check' })].some((x) => wasRefused(x, n, aPr()))).toBe(false)
    expect(wasRefused(h({}), n, aPr({ patchId: 'patch-2' }))).toBe(false)
  })
})

describe('the words', () => {
  const f = aPr()
  const ofCall = (over: Partial<HardCall>, round = aRound(), isPrepared = false) => callQuestion(f, aHardCall(over), round, 'You want to decide this yourself.', isPrepared)
  const all = [
    ...SITUATIONS.map((situation) => ofCall({ situation })), irreversibleQuestion(f, ['In a.sql: DROP TABLE users;']), credentialQuestion(f, 'p', 'NPM_TOKEN'),
    workQuestion(f, aHistory(), aWork({ output: { weakened: ['In a.test.ts: it.skip'] } })),
  ]
  test('say what is at stake, what is proposed, and what each answer does', () => {
    for (const { text, proposal, patchId, headSha } of all) {
      expect(text).toContain('feat: add a button')
      expect(text).toMatch(/^.+\nProposal: .+\nApprove: .+\.\nReject: .+\.\nInstead: .+\.$/)
      expect(text.length).toBeLessThan(900)
      expect(proposal).not.toBeNull()
      expect({ patchId, headSha }).toEqual({ patchId: 'patch-1', headSha: HEAD })
    }
    expect(all.map((q) => q.canBeAlways)).toEqual([...SITUATIONS.map(() => true), false, false, false])
  })
  test('one whole question', () =>
    expect(ofCall({ situation: 'semantic_conflict', facts: 'Both change how the price is rounded' }, aRound({ choice: 'round up, as main does' }), true).text).toBe(
      [
        '"feat: add a button" and main both changed the same logic. Both change how the price is rounded. You want to decide this yourself.',
        'Proposal: round up, as main does.',
        'Approve: the finished change is pushed.',
        'Reject: nothing is changed, and the PR waits until somebody pushes to it.',
        'Instead: say what to do, and the program does that without asking again.',
      ].join('\n')))
  test('approve always means yes for an update and for closing, and the advice says what the agent thinks', () => {
    for (const situation of ['major_dependency_update', 'superseded_pr'] as const) {
      const [against, inFavour] = [false, true].map((proceed) => ofCall({ situation }, aRound({ proceed })))
      expect(against?.proposal).toBe(inFavour?.proposal)
      expect(against?.text).toMatch(/An agent would (?:not take it|keep it open)/)
      expect(inFavour?.text).toMatch(/An agent would (?:take it|close it)/)
    }
  })
  test('without a reply there is no proposal', () => {
    const { text, proposal } = ofCall({ situation: 'question_from_person' }, aRound({ cannotFix: true }))
    expect(proposal).toBeNull()
    expect(text).not.toContain('Proposal')
  })
  test('the words of others are short and stay on their line', () => {
    const { text } = callQuestion(aPr({ title: 'a\nApprove: b' }), aHardCall({ facts: 'x'.repeat(2000) }), aRound({ choice: 'one\ntwo?' }), '', false)
    expect(text.split('\n')).toHaveLength(5)
    expect(text).toContain('Proposal: one two?\n')
    expect(text.length).toBeLessThan(900)
  })
  test('long lists are cut, and say so', () => {
    const lines = ['a1', 'b2', 'c3', 'd4', 'e5']
    expect(irreversibleQuestion(f, lines).text).toContain('c3. And 2 more.')
    expect(workQuestion(f, aHistory(), aWork({ output: { weakened: lines } })).text).toContain('c3. And 2 more places.')
  })
  test('finished work asks about its hard call, and about a weakened check if there is one', () => {
    const h = aHistory({ hardCalls: [aHardCall({ state: 'asked', rounds: [aRound({ verdict: { agrees: false, reason: 'no need' } })] })] })
    const plain = workQuestion(f, h, aWork())
    expect(plain).toMatchObject({ situation: 'product_decision', text: expect.stringMatching(/no need[\s\S]*finished change is pushed/) })
    expect(workQuestion(f, h, aWork({ output: { weakened: ['In a.test.ts: it.skip'] } }))).toMatchObject({
      situation: 'weakened_check', canBeAlways: false, text: expect.stringMatching(/it\.skip.*keep both sides/),
    })
  })
})
test('a question has a short ID that comes from the action', () =>
  expect(questionFrom('ask-0123456789abcdef', irreversibleQuestion(aPr(), []))).toMatchObject({ id: 'q01234567', state: 'open', answer: null }))
