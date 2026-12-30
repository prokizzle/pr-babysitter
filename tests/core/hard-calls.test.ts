import { describe, expect, test } from 'vitest'
import {
  afterAttempts, callStillApplies, changeJob, checkJob, decideJob, decisionsFor, majorSubject, mustHold, newCall, nextHardCallStep, questionSubject,
  updatesIn, withRound, withVerdict,
} from '../../src/core/hard-calls.js'
import type { Answer, HardCall, Round } from '../../src/core/history.js'
import { ciProblem } from '../../src/core/problem.js'
import type { Mode } from '../../src/core/settings-schema.js'
import { aHardCall, aHistory, aQuestion, aRound } from '../fakes/decide.js'
import { aComment, aPr, HEAD, read, someSettings, unreadable } from '../fakes/facts.js'

const no = (reason = 'one side is dead code') => ({ agrees: false, reason })
const yes = { agrees: true, reason: 'fine' }
const step = (mode: Mode, rounds: readonly Round[], over: Partial<HardCall> = {}, retries = 2, answer: Answer | null = null) =>
  nextHardCallStep(aHardCall({ rounds, ...over }), mode, retries, answer)
const anAnswer = (over: Partial<Answer> = {}): Answer => ({ choice: 'approve', text: null, scope: 'once', mode: null, ...over })

describe('decide', () => {
  test('an agent decides, and that is applied', () => {
    expect(step('decide', [])).toEqual({ do: 'decide', objection: null })
    expect(step('decide', [aRound()])).toEqual({ do: 'apply', round: aRound() })
  })
  test('what cannot be fixed here blocks', () =>
    expect(step('decide', [aRound({ cannotFix: true })])).toEqual({ do: 'block', why: expect.stringContaining('both are used') }))
})

describe('second-opinion', () => {
  test('another agent checks the choice, and it is applied when it agrees', () => {
    expect(step('second-opinion', [])).toEqual({ do: 'decide', objection: null })
    expect(step('second-opinion', [aRound()])).toEqual({ do: 'check' })
    expect(step('second-opinion', [aRound({ verdict: yes })])).toMatchObject({ do: 'apply' })
  })
  test('after a disagreement it is decided again with the objection, and after two retries the owner gets both views', () => {
    const against = aRound({ verdict: no() })
    expect(step('second-opinion', [against])).toEqual({ do: 'decide', objection: 'one side is dead code' })
    expect(step('second-opinion', [against, against])).toMatchObject({ do: 'decide' })
    expect(step('second-opinion', [against, against, aRound()])).toEqual({ do: 'check' })
    const last = step('second-opinion', [against, against, against])
    expect(last).toMatchObject({ do: 'prepare_and_ask', round: against })
    for (const view of ['keep both sides', 'both are used', 'one side is dead code']) expect(last).toMatchObject({ why: expect.stringContaining(view) })
  })
  test('without retries the first disagreement goes to the owner', () =>
    expect(step('second-opinion', [aRound({ verdict: no() })], {}, 0)).toMatchObject({ do: 'prepare_and_ask' }))
  test('"cannot be fixed" blocks only if the other agent agrees', () => {
    expect(step('second-opinion', [aRound({ cannotFix: true })])).toEqual({ do: 'check' })
    expect(step('second-opinion', [aRound({ cannotFix: true, verdict: yes })])).toMatchObject({ do: 'block' })
    expect(step('second-opinion', [aRound({ cannotFix: true, verdict: no() })])).toMatchObject({ do: 'decide' })
  })
})

describe('ask-me', () => {
  test('an agent proposes, and the owner decides', () => {
    expect(step('ask-me', [])).toEqual({ do: 'decide', objection: null })
    expect(step('ask-me', [aRound()])).toEqual({ do: 'prepare_and_ask', round: aRound(), why: 'You want to decide this yourself.' })
    expect(step('ask-me', [aRound({ verdict: yes })])).toMatchObject({ why: 'You want to decide this yourself.' })
  })
  test('code that nobody can write is no question, but a reply that no agent can write is one', () => {
    expect(step('ask-me', [aRound({ cannotFix: true })])).toMatchObject({ do: 'block' })
    expect(step('ask-me', [aRound({ cannotFix: true })], { situation: 'question_from_person' })).toMatchObject({ do: 'prepare_and_ask' })
  })
})

test('a call that is asked stays with the owner, and a blocked one stays blocked, whatever the mode is now', () => {
  expect(step('decide', [aRound()], { state: 'asked' })).toMatchObject({ do: 'prepare_and_ask' })
  expect(step('decide', [aRound()], { state: 'blocked' })).toMatchObject({ do: 'block', why: expect.stringContaining('both are used') })
  expect(step('decide', [], { state: 'blocked' })).toMatchObject({ do: 'block' })
})

describe("the owner's answer", () => {
  const answered = (answer: Partial<Answer>, over: Partial<HardCall> = {}, round = aRound()) =>
    step('second-opinion', [round], { state: 'asked', ...over }, 2, anAnswer(answer))
  test('approve applies the proposal without a second opinion', () =>
    expect(answered({})).toEqual({ do: 'apply', round: aRound() }))
  test('instead applies the words of the owner', () => {
    expect(answered({ choice: 'instead', text: 'keep mine' })).toMatchObject({ do: 'apply', round: { choice: 'keep mine', verdict: null, proceed: null } })
    expect(answered({ choice: 'instead' }, { situation: 'question_from_person' })).toMatchObject({ round: { choice: '', proceed: null } })
  })
  test('reject blocks, but a superseded PR stays open', () => {
    expect(answered({ choice: 'reject' })).toMatchObject({ do: 'block' })
    expect(answered({ choice: 'reject' }, { situation: 'major_dependency_update' })).toMatchObject({ do: 'block' })
    expect(answered({ choice: 'reject' }, { situation: 'superseded_pr' })).toMatchObject({ do: 'apply', round: { proceed: false } })
  })
  test.each(['major_dependency_update', 'superseded_pr'] as const)('for %s, approve is a yes also against the advice, and free words are not', (situation) => {
    for (const proceed of [true, false, null])
      expect(answered({}, { situation }, aRound({ proceed }))).toMatchObject({ do: 'apply', round: { proceed: true } })
    expect(answered({ choice: 'instead', text: 'yes, but later' }, { situation }, aRound({ proceed: true }))).toMatchObject({ round: { proceed: false } })
  })
  test('nothing can be approved without a proposal', () =>
    expect(step('ask-me', [], {}, 2, anAnswer())).toMatchObject({ do: 'block' }))
})

test('a PR that an agent wants to keep open is no problem', () =>
  expect(step('decide', [aRound({ cannotFix: true, proceed: false })], { situation: 'superseded_pr' })).toMatchObject({ do: 'apply' }))

describe('the jobs', () => {
  const call = aHardCall({ rounds: [aRound({ choice: 'first' }), aRound({ choice: 'second', reason: 'my secret reason', proceed: true })] })
  const settings = someSettings()
  const guided = { ...settings, modes: { ...settings.modes, product_decision: { ...settings.modes.product_decision, guidance: ['prefer speed'] } } }
  test('the second agent gets the facts and the choice, but not the reason of the first', () => {
    const job = checkJob(call, guided)
    expect(job).toMatchObject({ kind: 'check_decision', vendor: 'other', tier: 'strong', attempt: 2 })
    expect(job.input).toMatchObject({ call: { facts: 'facts' }, guidance: ['prefer speed'], choices: [{ choice: 'second', cannotFix: false, proceed: true }] })
    expect(JSON.stringify(job)).not.toContain('my secret reason')
  })
  test('the first agent decides again with its choice and the objection', () => {
    expect(decideJob(call, guided, 'too slow')).toMatchObject({
      kind: 'decide', vendor: 'any', tier: 'strong', attempt: 3, input: { guidance: ['prefer speed'], before: 'second', objection: 'too slow' },
    })
    expect(decideJob(aHardCall(), guided, null)).toMatchObject({ attempt: 1, input: { before: null, objection: null } })
  })
  test('a change counts the attempts at its problem', () =>
    expect(changeJob(aHistory({ attempts: new Map([['p', 1]]) }), 'p', 'facts', ['do it'])).toMatchObject({
      kind: 'change', problem: 'p', attempt: 2, input: { facts: 'facts', decisions: ['do it'] },
    }))
})

describe('what is stored', () => {
  const { verdict: _, ...output } = aRound()
  test('a call is stored with its first round, and its next rounds are added', () => {
    const h = aHistory({ hardCalls: [aHardCall({ id: 'old', state: 'closed' })], attempts: new Map([['p', 2], ['q', 1]]) })
    const call = newCall(h, { subject: null, situation: 'undiagnosed_ci', problem: 'p', facts: 'f' })
    expect(newCall(h, call).id).toBe(call.id)
    const once = { ...h, ...withRound(h, call, output) }
    expect(once.hardCalls).toEqual([h.hardCalls[0], { ...call, rounds: [aRound()] }])
    // A decision gives two new attempts.
    expect(once.attempts).toEqual(new Map([['p', 0], ['q', 1]]))
    const twice = { ...once, ...withRound(once, call, output) }
    expect(twice.hardCalls[1]?.rounds).toHaveLength(2)
    // The next call about the same problem is another one.
    expect(newCall(once, call).id).not.toBe(call.id)
  })
  test('a verdict belongs to the last round of its call', () => {
    const h = aHistory({ hardCalls: [aHardCall({ id: 'other', rounds: [aRound()] }), aHardCall({ rounds: [aRound({ verdict: no() }), aRound()] })] })
    const { hardCalls } = withVerdict(h, 'call-1', yes)
    expect(hardCalls.map((c) => c.rounds.map((r) => r.verdict))).toEqual([[null], [no(), yes]])
  })
})

describe('after two attempts', () => {
  const at = (count: number, state: HardCall['state'] | null) =>
    afterAttempts(aHistory({ attempts: new Map([['p', count]]), hardCalls: state === null ? [] : [aHardCall({ problem: 'p', state, rounds: [aRound()] })] }), 'p')
  test('comes a hard call, and after two more the PR is blocked', () => {
    expect([at(1, null), at(2, null), at(1, 'applied'), at(2, 'applied')]).toEqual(['try', 'hard_call', 'try', 'block'])
    expect(at(2, 'closed')).toBe('hard_call')
  })
  test('what was decided goes with every later change for the problem', () => {
    const instead = { choice: 'instead', text: 'skip it', scope: 'once', mode: null } as const
    const h = aHistory({
      hardCalls: [aHardCall({ problem: 'p', state: 'applied', rounds: [aRound({ choice: 'old' }), aRound({ choice: 'new' })] }), aHardCall({ problem: 'q', state: 'applied', rounds: [aRound()] })],
      questions: [
        aQuestion({ problem: 'p', situation: 'weakened_check', state: 'answered', answer: instead }), aQuestion({ problem: 'p', state: 'closed', answer: instead }),
        aQuestion({ problem: 'p', state: 'answered', answer: { ...instead, text: null } }), aQuestion({ problem: 'p' }),
        aQuestion({ problem: 'p', state: 'answered', answer: { ...instead, choice: 'approve' } }),
      ],
    })
    expect(decisionsFor(h, 'p')).toEqual(['new', 'skip it', ''])
  })
  test('a change is held back while its call is with the owner', () => {
    const held = (over: Partial<HardCall>) => mustHold(aHistory({ hardCalls: [aHardCall({ problem: 'p', ...over })] }), 'p')
    expect([held({ state: 'asked' }), held({ state: 'applied' }), held({ state: 'asked', problem: 'q' })]).toEqual([true, false, false])
  })
})

describe('whether a call still applies', () => {
  const update = (to: string | null) => ({ dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to }, { name: 'a', from: '1.0.0', to: '2.0.0' }] }) })
  test('a major update is known by its set of changes, in any order, and only without one by the patch', () => {
    const f = aPr(update('5.0.0'))
    const turned = aPr({ dependencyUpdate: read({ changes: (f.dependencyUpdate.ok ? (f.dependencyUpdate.value?.changes ?? []) : []).toReversed() }), patchId: 'patch-2' })
    expect(majorSubject(turned)).toBe(majorSubject(f))
    expect(majorSubject(aPr(update('5.0.1')))).not.toBe(majorSubject(f))
    const unknown = (patchId: string | null) => majorSubject(aPr({ patchId, dependencyUpdate: read({ changes: [] }) }))
    expect(unknown('patch-1')).not.toBe(unknown('patch-2'))
    expect(unknown(null)).toContain(HEAD)
    expect(majorSubject(aPr())).toBe(unknown('patch-1'))
    expect(majorSubject(aPr({ dependencyUpdate: unreadable() }))).toBeNull()
    expect(updatesIn(aPr({ dependencyUpdate: unreadable() }))).toEqual([])
  })
  test.each<[string, Partial<HardCall>, Parameters<typeof aPr>[0], boolean]>([
    ['a closed PR', {}, { state: 'closed' }, false],
    ['a failed check', { problem: ciProblem('test', 'e') }, { checks: read([{ name: 'test', state: 'failed', runId: null, attempt: null, link: null }]) }, true],
    ['a check that passes now', { problem: ciProblem('test', 'e') }, {}, false],
    ['the same newer PR', { situation: 'superseded_pr', subject: '9' }, { supersededBy: 9 }, true],
    ['another newer PR', { situation: 'superseded_pr', subject: '9' }, { supersededBy: 10 }, false],
    ['the same update', { situation: 'major_dependency_update', subject: majorSubject(aPr(update('5.0.0'))) }, update('5.0.0'), true],
    ['another version', { situation: 'major_dependency_update', subject: majorSubject(aPr(update('5.0.0'))) }, update('5.0.1'), false],
    ['an update that cannot be read now', { situation: 'major_dependency_update', subject: 'x' }, { dependencyUpdate: unreadable() }, true],
    ['the same comment', { situation: 'question_from_person', subject: questionSubject('issue-1', 'v1') }, { comments: read([aComment()]) }, true],
    ['an edited comment', { situation: 'question_from_person', subject: questionSubject('issue-1', 'v1') }, { comments: read([aComment({ version: 'v2' })]) }, false],
    ['comments that cannot be read now', { situation: 'question_from_person', subject: 'x' }, { comments: unreadable() }, true],
  ])('%s', (_, call, facts, applies) => expect(callStillApplies(aHardCall(call), aPr(facts))).toBe(applies))
})
