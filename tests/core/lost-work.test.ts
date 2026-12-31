// What a push by somebody else does to finished work that waits for the owner, and to an earlier no.
import { describe, expect, test } from 'vitest'
import type { PrFacts } from '../../src/core/facts.js'
import type { Answer, HardCall, PrHistory, Question } from '../../src/core/history.js'
import { questionFrom, withAnswer, workQuestion } from '../../src/core/questions.js'
import { aHardCall, aHistory, aQuestion, aRound, aWork, aWorkspace, look, on } from '../fakes/decide.js'
import { aPr, OLD_HEAD, read, someSettings, unreadable, writer } from '../fakes/facts.js'

const APPROVE: Answer = { choice: 'approve', text: null, scope: 'once', mode: null }
const REJECT: Answer = { ...APPROVE, choice: 'reject' }
const DISCARD = { type: 'clean_up', discard: true }

describe('a superseded PR is closed only when that was decided', () => {
  // As `decide` alone sees it, without the step before it that stores what was decided.
  const applying = (proceed: boolean | null) =>
    on({
      facts: { supersededBy: 9 },
      settings: { modes: { ...someSettings().modes, superseded_pr: { mode: 'decide', guidance: [], source: 'test' } } },
      history: { hardCalls: [aHardCall({ situation: 'superseded_pr', subject: '9', problem: 'superseded_pr', rounds: [aRound({ proceed })] })] },
    }).action
  test('to close it', () => expect(applying(true)).toMatchObject({ type: 'forge', action: { type: 'close' } }))
  test.each([false, null])('and not when the agent said %s', (proceed) => expect(applying(proceed)).toMatchObject({ type: 'none' }))
})

describe('a person rebases while finished work waits for an answer', () => {
  // The question as the program asks it at the old head, and the first look after the push.
  const asked = (weakened: readonly string[], call: Partial<HardCall> | null) => {
    const work = aWork({ headSha: OLD_HEAD, state: 'reviewed', needsAnswer: true, output: { weakened } })
    const h = aHistory({
      work,
      workspace: aWorkspace({ headSha: OLD_HEAD }),
      judgedHead: { sha: OLD_HEAD, patchId: 'patch-1' },
      hardCalls: call === null ? [] : [aHardCall({ state: 'asked', rounds: [aRound()], ...call })],
    })
    return { ...h, questions: [questionFrom('ask-1', workQuestion(aPr({ headSha: OLD_HEAD }), h, work))] }
  }
  const next = (history: PrHistory, facts: Partial<PrFacts> = {}) => look({ facts, history })
  const cleaned = (h: PrHistory): PrHistory => ({ ...h, work: null, workspace: null, refreshed: null })

  test('the question about a hard call stays, and no longer promises that push', () => {
    const before = asked([], {})
    expect(before.questions[0]?.text).toContain('the finished change is pushed')
    const first = next(before)
    expect(first).toMatchObject({ action: DISCARD, history: { work: { state: 'dropped' }, questions: [{ id: 'q1', state: 'open' }] }, notes: [] })
    expect(first.history.questions[0]?.text).toContain('Approve: the program makes this change and pushes it.')
    const second = next(cleaned(first.history))
    expect(second).toMatchObject({ row: 9, history: { questions: first.history.questions } })
    // The approval counts for the choice, so the owner is not asked twice.
    const result = withAnswer(second.history, 'q1', APPROVE)
    expect(result).toMatchObject({ patch: { hardCalls: [{ state: 'applied' }] } })
  })
  test('a question about a weakened check goes with the work, because the next change can weaken another one', () => {
    for (const call of [null, {}]) {
      const { action, history, notes } = next(asked(['In a.test.ts: it.skip'], call))
      expect(action).toMatchObject(DISCARD)
      expect(history).toMatchObject({ work: { state: 'dropped' }, questions: [{ state: 'closed' }] })
      expect(notes).toMatchObject([{ type: 'question.closed' }])
      // A hard call is still the owner's to decide.
      expect(history.hardCalls.map((c) => c.state)).toEqual(call === null ? [] : ['asked'])
    }
  })
  test('the same holds when the base branch is another one, or the work is gone already', () => {
    const atHead = (h: PrHistory): PrHistory => ({ ...h, work: aWork({ ...h.work, headSha: aPr().headSha }), workspace: aWorkspace() })
    const isPromised = (h: PrHistory) => h.questions[0]?.text.includes('the finished change is pushed')
    expect(isPromised(next(atHead(asked([], {}))).history)).toBe(true)
    expect(isPromised(next(atHead(asked([], {})), { baseBranch: 'next' }).history)).toBe(false)
    expect(isPromised(next({ ...atHead(asked([], {})), work: null }).history)).toBe(false)
  })
  test('an approval that came just before does not cover what the next change weakens', () => {
    const before = asked(['In a.test.ts: it.skip'], null)
    const result = withAnswer(before, 'q1', APPROVE)
    if ('refused' in result) throw new Error(result.refused)
    const { action, history } = next({ ...before, ...result.patch })
    expect(action).toMatchObject(DISCARD)
    const work = aWork({ id: 'work-2', state: 'reviewed', needsAnswer: true, output: { weakened: ['In b.test.ts: it.skip'] } })
    expect(next({ ...cleaned(history), work, workspace: aWorkspace() }).action).toMatchObject({ type: 'ask', question: { situation: 'weakened_check' } })
  })
})

describe('after a no, a push whose author is unknown', () => {
  const refused = (over: Partial<Question>, pushes: PrFacts['pushes']) =>
    look({
      facts: { pushes },
      history: { judgedHead: { sha: OLD_HEAD, patchId: 'patch-0' }, questions: [aQuestion({ situation: 'weakened_check', state: 'answered', answer: REJECT, ...over })] },
    }).reason
  const TEXT = 'who pushed the newest commits'
  test('is named as the reason why the PR still waits', () => {
    expect(refused({ patchId: 'patch-0' }, unreadable())).toContain(TEXT)
    expect(refused({ patchId: 'patch-0' }, read([]))).toContain(TEXT)
  })
  test('is not named when it is known, or when no push would end that no', () => {
    expect(refused({ patchId: 'patch-1' }, read([{ by: writer('rita'), sha: aPr().headSha }]))).not.toContain(TEXT)
    expect(refused({ situation: 'irreversible_change' }, unreadable())).not.toContain(TEXT)
  })
})
