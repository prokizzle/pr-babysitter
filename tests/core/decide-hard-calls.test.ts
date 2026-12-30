// Rows 3, 9 to 12 and 17: what the program does when a PR needs judgment, one look after the other.
import { describe, expect, test } from 'vitest'
import type { PrFacts, Reading } from '../../src/core/facts.js'
import { afterAttempts, decisionsFor, majorSubject, questionSubject, withRound, withVerdict, type NewCall } from '../../src/core/hard-calls.js'
import type { Answer, HardCall, PrHistory, Question, Round } from '../../src/core/history.js'
import { CHANGES, ciProblem, commentsProblem } from '../../src/core/problem.js'
import { questionFrom, withAnswer } from '../../src/core/questions.js'
import type { Mode, RepoSettings, Situation as Kind } from '../../src/core/settings-schema.js'
import { actionOn, aHardCall, aHistory, aQuestion, aRound, aWork, look, on, type Situation } from '../fakes/decide.js'
import {
  aComment, aPr, aReading, bot, HEAD, MINUTE, NOW, OLD_HEAD, read, someSettings, stranger, unreadable, writer,
} from '../fakes/facts.js'

const MERGE = { type: 'forge', action: { type: 'merge' } }
const DISARM = { type: 'forge', action: { type: 'disarm' } }
const NO_JOBS: Situation['rest'] = { jobs: { allowed: false, retryAt: NOW + 60 * MINUTE } }
const APPROVE: Answer = { choice: 'approve', text: null, scope: 'once', mode: null }
const REJECT: Answer = { ...APPROVE, choice: 'reject' }
const instead = (text: string): Answer => ({ ...APPROVE, choice: 'instead', text })

const mode = (situation: Kind, as: Mode): Partial<RepoSettings> => {
  const { modes } = someSettings()
  return { modes: { ...modes, [situation]: { ...modes[situation], mode: as } } }
}
const migration = (sql: string): Partial<PrFacts> =>
  ({ files: read([{ path: 'db/migrations/1.sql', status: 'added', patch: `@@ -0,0 +1 @@\n+${sql}` }]) })
const DROP = migration('DROP TABLE users;')
const CREATE = migration('CREATE TABLE users (id int);')
const update = (to: string): Partial<PrFacts> => ({
  author: bot('updates'), pushes: read([{ by: bot('updates'), sha: HEAD }]), dependencyUpdate: read({ changes: [{ name: 'left', from: '4.1.0', to }] }),
})
const MAJOR = update('5.0.0')
const asks = (by = writer('rita'), version = 'v1'): { facts: Partial<PrFacts>; history: Partial<PrHistory> } =>
  ({ facts: { comments: read([aComment({ author: by, version })]) }, history: { readings: [aReading({ kind: 'question' as Reading['kind'], version })] } })

// Plays the program and its owner until it is at rest: an agent gives `round`, and the owner gives `answer`.
const play = (s: Situation, round: Partial<Round>, answer: Answer | null, agrees = true) => {
  let history = aHistory(s.history)
  let actions: readonly string[] = []
  for (let n = 0; n < 20; n++) {
    const seen = look({ ...s, history })
    const { action } = seen
    history = seen.history
    actions = [...actions, action.type === 'forge' ? action.action.type : action.type === 'job' ? action.job.kind : action.type]
    if (action.type === 'job' && action.job.kind === 'decide') {
      const { verdict: _, ...output } = aRound(round)
      history = { ...history, ...withRound(history, (action.job.input as { call: NewCall }).call, output) }
    } else if (action.type === 'job' && action.job.kind === 'check_decision') {
      history = { ...history, ...withVerdict(history, (action.job.input as { call: NewCall }).call.id, { agrees, reason: 'no' }) }
    } else if (action.type === 'ask') {
      const question = questionFrom(`ask-${n}${history.questions.length}`, action.question)
      history = { ...history, questions: [...history.questions, question] }
      if (answer === null) return { action: look({ ...s, history }).action, actions, history }
      const result = withAnswer(history, question.id, answer)
      if ('refused' in result) throw new Error(result.refused)
      history = { ...history, ...result.patch }
    } else return { ...seen, actions, history }
  }
  throw new Error(`never at rest: ${actions.join()}`)
}

describe('auto-merge that the program turned on is taken back', () => {
  const at = NOW - 30 * MINUTE
  const armed: Partial<PrFacts> = { armed: true, autoMerge: { at, by: writer('owner') } }
  const queued: Partial<PrFacts> = { armed: true, autoMerge: null }
  const settings: Partial<RepoSettings> = { mergeWhen: 'anytime' }
  const refused = aQuestion({ state: 'answered', answer: REJECT, situation: 'weakened_check' })
  const cases: readonly [string, Situation][] = [
    ['superseded', { facts: { supersededBy: 9 } }],
    ['with an open hard call', { history: { hardCalls: [aHardCall()] } }],
    ['with a call that is asked', { history: { hardCalls: [aHardCall({ state: 'asked', rounds: [aRound()] })] } }],
    ['with an open question', { history: { questions: [aQuestion()] } }],
    ['that the owner said no to', { history: { questions: [refused] } }],
    ['whose risk nobody knows', { facts: CREATE }],
  ]
  test.each(cases)('for a PR %s', (_, s) => {
    const ours = { ...s.history, ourArmings: new Set([at]) }
    expect(on({ ...s, settings, facts: { ...armed, ...s.facts }, history: ours })).toMatchObject({ row: 3, action: DISARM })
    const inQueue = { ...s.history, queuedHead: HEAD }
    expect(on({ ...s, settings, facts: { ...queued, ...s.facts }, history: inQueue })).toMatchObject({ row: 3, action: DISARM })
    // What a person turned on is theirs.
    expect(on({ ...s, settings, facts: { ...armed, ...s.facts } }).row).not.toBe(3)
  })
  test('but not for one that is to stay open', () => {
    const settled = aHardCall({ situation: 'superseded_pr', subject: '9', state: 'applied', rounds: [aRound({ proceed: false })] })
    const s = { settings, history: { ourArmings: new Set([at]), hardCalls: [settled] } }
    expect(on({ ...s, facts: { ...armed, supersededBy: 9 } })).toMatchObject({ row: 22 })
    expect(on({ ...s, facts: { ...armed, supersededBy: 10 } })).toMatchObject({ row: 3 })
  })
})

describe('finished work', () => {
  const held = { work: aWork({ state: 'reviewed', needsAnswer: true }) }
  test('with a next job does that first', () => {
    const then = { kind: 'change', problem: 'comments', tier: 'mid', input: null, vendor: 'any', attempt: 1 } as const
    const history = { work: aWork({ state: 'reviewed', then }) }
    expect(on({ history })).toMatchObject({ row: 10, action: { type: 'job', job: then } })
    expect(on({ history, rest: NO_JOBS })).toMatchObject({ row: 10, action: { type: 'none' } })
  })
  test('is held and asked about, and pushed when the owner approves', () => {
    const call = aHardCall({ state: 'asked', rounds: [aRound()] })
    const history = { ...held, hardCalls: [call], attempts: new Map([['comments', 1]]) }
    expect(on({ history, rest: NO_JOBS })).toMatchObject({ row: 10, action: { type: 'ask', question: { situation: 'product_decision' } } })
    expect(play({ history }, {}, APPROVE).action).toEqual({ type: 'work', workId: 'work-1', step: 'push' })
    expect(play({ history }, {}, instead('other')).action).toMatchObject({ type: 'clean_up', discard: true })
    const refused = play({ history }, {}, REJECT)
    expect(refused.action).toMatchObject({ type: 'clean_up', discard: true })
    expect(on({ history: { ...refused.history, work: null } })).toMatchObject({ row: 12, action: { type: 'block', why: expect.stringContaining('said no') } })
  })
  test('that makes a check weaker asks, whatever the mode', () => {
    const work = aWork({ state: 'reviewed', needsAnswer: true, output: { weakened: ['In a.test.ts: it.skip'] } })
    expect(actionOn({ history: { work }, settings: mode('product_decision', 'decide') })).toMatchObject({ type: 'ask', question: { situation: 'weakened_check' } })
  })
  test('is thrown away when its problem is gone, and the PR merges without it', () => {
    const problem = ciProblem('test', 'boom')
    const history = {
      work: aWork({ state: 'reviewed', needsAnswer: true, problem }),
      hardCalls: [aHardCall({ situation: 'undiagnosed_ci', state: 'asked', problem, rounds: [aRound()] })],
      questions: [aQuestion({ situation: 'undiagnosed_ci', problem })],
    }
    const failed = { failed: 1, checks: read([{ name: 'test', state: 'failed' as const, runId: '1', attempt: 1, link: null }]) }
    expect(look({ history, facts: failed })).toMatchObject({ row: 9 })
    const passed = look({ history })
    expect(passed).toMatchObject({ row: 6, history: { work: { state: 'dropped' }, questions: [{ state: 'closed' }], hardCalls: [{ state: 'closed' }] } })
    expect(passed.notes).toMatchObject([{ type: 'question.closed', data: { id: 'question-1' } }])
    expect(look({ history: { ...passed.history, work: null } }).action).toMatchObject(MERGE)
  })
  test('is also thrown away before anybody was asked', () => {
    const work = aWork({ state: 'reviewed', needsAnswer: true, problem: ciProblem('test', 'boom') })
    expect(look({ history: { work } })).toMatchObject({ row: 6 })
  })
})

describe('a hard call about code', () => {
  const s = (over: Partial<HardCall> = {}, more: Partial<PrHistory> = {}): Situation => ({ history: { hardCalls: [aHardCall(over)], ...more } })
  test('with a second opinion that agrees is applied, and the decision is noted', () => {
    const end = play(s(), {}, null)
    expect(end).toMatchObject({ actions: ['decide', 'check_decision', 'merge'], history: { hardCalls: [{ state: 'applied' }] } })
    expect(look({ history: { hardCalls: [aHardCall({ rounds: [aRound({ verdict: { agrees: true, reason: '' } })] })] } }).notes)
      .toMatchObject([{ type: 'hard_call.decided', reason: 'product decision: keep both sides. both are used' }])
  })
  test('goes to the owner after two retries, with the change prepared first', () => {
    const rounds = [1, 2, 3].map(() => aRound({ verdict: { agrees: false, reason: 'no' } }))
    const asked = look(s({ rounds }))
    expect(asked).toMatchObject({ row: 11, history: { hardCalls: [{ state: 'asked' }] }, notes: [] })
    expect(asked.action).toMatchObject({ type: 'job', job: { kind: 'change', input: { decisions: ['keep both sides'] } } })
    expect(on({ ...s({ rounds, state: 'asked' }), rest: NO_JOBS })).toMatchObject({ row: 18 })
    // If the change cannot be made, the choice alone is asked about.
    expect(look(s({ rounds }, { attempts: new Map([['comments', 2]]) })).action).toMatchObject({ type: 'ask' })
    expect(on({ ...s({ rounds, state: 'asked' }), facts: { canPush: false } }).action).toMatchObject({ type: 'block', why: expect.stringContaining('cannot be pushed') })
  })
  test('is asked about without a prepared change once eight changes were made, and an approval allows the ninth', () => {
    const { facts, history } = { ...asks(), history: { readings: [aReading({ kind: 'change' })] } }
    const problem = commentsProblem(['issue-1'])
    const at = (changes: number): Situation => ({
      facts, settings: mode('product_decision', 'ask-me'),
      history: { ...history, attempts: new Map([[CHANGES, changes]]), hardCalls: [aHardCall({ problem, rounds: [aRound()] })] },
    })
    expect(look(at(7)).action).toMatchObject({ type: 'job', job: { kind: 'change' } })
    const asked = play(at(8), {}, null)
    expect(asked.actions).toEqual(['ask'])
    const [question] = asked.history.questions
    expect(question?.text).toContain('Approve: the program makes this change')
    const answered = withAnswer(asked.history, question?.id ?? '', APPROVE)
    if ('refused' in answered) throw new Error(answered.refused)
    expect(look({ ...at(8), history: { ...asked.history, ...answered.patch } }).action).toMatchObject({ type: 'job', job: { kind: 'change', input: { decisions: ['keep both sides'] } } })
  })
  test('that cannot be fixed here blocks, and says so once', () => {
    const first = look({ ...s({ rounds: [aRound({ cannotFix: true })] }), settings: mode('product_decision', 'decide') })
    expect(first).toMatchObject({ row: 11, action: { type: 'block' }, history: { hardCalls: [{ state: 'blocked' }] }, notes: [{ type: 'hard_call.decided' }] })
    expect(look({ history: first.history })).toMatchObject({ row: 11, action: { type: 'block' }, notes: [] })
  })
  test('that is decided but not stored yet is looked at again', () =>
    expect(on({ ...s({ rounds: [aRound()] }), settings: mode('product_decision', 'decide') }).action).toMatchObject({ type: 'none', retryAt: NOW }))
})

describe('new commits', () => {
  const old: Partial<PrHistory> = {
    judgedHead: { sha: OLD_HEAD, patchId: 'patch-0' }, attempts: new Map([['p', 2]]), hardCalls: [aHardCall({ state: 'applied', rounds: [aRound()] })],
    questions: [aQuestion({ situation: 'weakened_check', state: 'answered', answer: REJECT, patchId: 'patch-0', headSha: OLD_HEAD })],
  }
  const pushedBy = (by: PrFacts['author'], sha = HEAD): Partial<PrFacts> => ({ headSha: sha, pushes: read([{ by, sha }]) })
  const after = (by: PrFacts['author'], more: Partial<PrHistory> = {}, facts: Partial<PrFacts> = {}) =>
    look({ facts: { ...pushedBy(by), ...facts }, history: { ...old, ...more } })
  const STARTED_OVER = { action: MERGE, history: { hardCalls: [{ state: 'closed' }], questions: [{ state: 'closed' }], attempts: new Map() } }
  const HELD = { action: { type: 'block' }, history: { hardCalls: [{ state: 'applied' }], questions: [{ state: 'answered' }], attempts: new Map([['p', 2]]) } }
  test('by a person start everything again', () => {
    expect(after(writer('rita'))).toMatchObject(STARTED_OVER)
    // Without a patch to compare, a person's push is new.
    expect(after(writer('rita'), { judgedHead: { sha: OLD_HEAD, patchId: null } }, { patchId: null })).toMatchObject(STARTED_OVER)
  })
  test('by the bot whose PR it is do that too, and by any other bot not', () => {
    expect(after(bot('updates'), {}, { author: bot('updates'), dependencyUpdate: update('4.2.0').dependencyUpdate ?? read(null) }).history.attempts.size).toBe(0)
    expect(after(bot('format'))).toMatchObject(HELD)
  })
  test.each([['the pushes cannot be read', unreadable()], ['the head is not in the list', read([])]])(
    'by nobody knows whom change nothing yet: %s', (_, pushes) => {
      const unknown = after(writer('rita'), {}, { pushes })
      expect(unknown).toMatchObject(HELD)
      // The next good look tells who it was.
      expect(look({ facts: pushedBy(bot('format')), history: unknown.history })).toMatchObject(HELD)
      expect(look({ facts: pushedBy(writer('rita')), history: unknown.history })).toMatchObject(STARTED_OVER)
    })
  test('that are judged late do not end what the owner answered about them', () => {
    const first = after(writer('rita'), {}, { pushes: unreadable() }).history
    const hardCalls = [aHardCall({ id: 'old', problem: 'other', state: 'applied', rounds: [aRound()] }), aHardCall({ state: 'applied', rounds: [aRound()] })]
    const questions = [...first.questions, aQuestion({ state: 'answered', answer: APPROVE })]
    const late = look({ facts: pushedBy(writer('rita')), history: { ...first, questions, hardCalls } }).history
    expect(late).toMatchObject({ hardCalls: [{ state: 'closed' }, { state: 'applied' }], questions: [{ state: 'closed' }, { state: 'answered' }] })
  })
  test('by the program, or none at all, change nothing', () => {
    expect(after(writer('rita'), { ourPushes: new Set([HEAD]) })).toMatchObject(HELD)
    expect(after(writer('rita'), { judgedHead: { sha: HEAD, patchId: 'patch-1' } })).toMatchObject(HELD)
    expect(after(writer('rita'), { judgedHead: null })).toMatchObject(HELD)
  })
  test('that only rebase do not end an answer', () => {
    const questions = [aQuestion({ situation: 'weakened_check', state: 'answered', answer: REJECT, headSha: OLD_HEAD })]
    expect(after(writer('rita'), { questions, judgedHead: { sha: OLD_HEAD, patchId: 'patch-1' } })).toMatchObject({ row: 12, ...HELD })
  })
  test.each([
    ['that the owner approved', [aQuestion({ state: 'answered', answer: APPROVE, problem: 'p', patchId: 'patch-0' })]],
    ['without any question', []],
  ])('that only rebase after a push by the program end no decision %s', (_, questions) => {
    const hardCalls = [aHardCall({ problem: 'p', state: 'applied', rounds: [aRound()] })]
    const pushed = after(writer('owner'), { questions, hardCalls, ourPushes: new Set([HEAD]) }).history
    const rebased = look({ facts: pushedBy(writer('rita'), 'd'.repeat(40)), history: pushed }).history
    expect(rebased).toMatchObject({ hardCalls, questions, attempts: new Map([['p', 2]]) })
    expect(decisionsFor(rebased, 'p')).toEqual(['keep both sides'])
    expect(afterAttempts(rebased, 'p')).toBe('block')
    // A change in substance is another matter.
    expect(look({ facts: { ...pushedBy(writer('rita'), 'e'.repeat(40)), patchId: 'patch-2' }, history: rebased }).history.attempts.size).toBe(0)
  })
  test('are compared with the last patch that is known for the head', () => {
    const judged = (patchId: string | null, history: Partial<PrHistory>) => look({ facts: { patchId }, history }).history
    const unknown = judged(null, {})
    expect(unknown.judgedHead).toEqual({ sha: HEAD, patchId: null })
    expect(judged('patch-1', unknown).judgedHead).toEqual({ sha: HEAD, patchId: 'patch-1' })
  })
  test('leave an answer about the update itself as it is', () => {
    const subject = majorSubject(aPr(MAJOR))
    const about = { situation: 'major_dependency_update', subject } as const
    const questions = [aQuestion({ ...about, state: 'answered', answer: instead('no'), patchId: 'patch-0' })]
    const hardCalls = [aHardCall({ ...about, state: 'blocked', rounds: [aRound({ proceed: false })] })]
    expect(look({ facts: MAJOR, history: { ...old, questions, hardCalls } })).toMatchObject({ row: 11, action: { type: 'block' } })
  })
})

describe('a major dependency update', () => {
  test('waits for the owner under minor, and is no question under all', () => {
    expect(play({ facts: MAJOR }, { proceed: true }, null)).toMatchObject({ actions: ['decide', 'ask'], action: { type: 'none' } })
    expect(actionOn({ facts: MAJOR, settings: { dependencyUpdates: 'all' } })).toMatchObject(MERGE)
    // It is not asked while something else is in the way of an agent.
    expect(on({ facts: MAJOR, rest: NO_JOBS })).toMatchObject({ row: 18 })
  })
  test('merges when approved, also after a fix by the program, but a new version is asked about', () => {
    const { action, history } = play({ facts: MAJOR }, { proceed: false }, APPROVE)
    expect(action).toMatchObject(MERGE)
    expect(look({ facts: { ...MAJOR, patchId: 'patch-2' }, history }).action).toMatchObject(MERGE)
    expect(look({ facts: update('5.0.1'), history }).action).toMatchObject({ type: 'job', job: { kind: 'decide' } })
  })
  test.each([REJECT, instead('not before May')])('never merges when refused: $choice', (answer) => {
    const { action, history } = play({ facts: MAJOR }, { proceed: true }, answer)
    expect(action).toMatchObject({ type: 'block' })
    expect(look({ facts: { ...MAJOR, patchId: 'patch-2' }, history }).action).toMatchObject({ type: 'block' })
    expect(look({ facts: update('5.0.1'), history }).action).toMatchObject({ type: 'job', job: { kind: 'decide' } })
  })
  test('is decided by an agent if the owner wants that', () => {
    const s = { facts: MAJOR, settings: mode('major_dependency_update', 'decide') }
    expect(play(s, { proceed: true }, null)).toMatchObject({ actions: ['decide', 'merge'] })
    expect(play(s, { proceed: false }, null)).toMatchObject({ action: { type: 'block' } })
    expect(play(s, { proceed: null }, null)).toMatchObject({ action: { type: 'block' } })
  })
  test('that is no longer one closes its question', () => {
    const { history } = play({ facts: MAJOR }, { proceed: true }, null)
    expect(look({ facts: MAJOR, history, settings: { dependencyUpdates: 'all' } })).toMatchObject({ action: MERGE, history: { questions: [{ state: 'closed' }], hardCalls: [{ state: 'closed' }] } })
    expect(look({ facts: update('4.2.0'), history }).action).toMatchObject(MERGE)
    // One failed read says nothing.
    const unread = look({ facts: { ...MAJOR, dependencyUpdate: unreadable() }, history })
    expect(unread).toMatchObject({ action: { type: 'none' }, history: { questions: [{ state: 'open' }], hardCalls: [{ state: 'asked' }] } })
  })
  test('without versions says so', () => {
    const facts = { ...MAJOR, dependencyUpdate: read({ changes: [] }) }
    expect(actionOn({ facts })).toMatchObject({ job: { input: { call: { facts: 'What it updates could not be read' } } } })
    const unknown = { ...MAJOR, dependencyUpdate: read({ changes: [{ name: 'left', from: null, to: null }] }) }
    expect(actionOn({ facts: unknown })).toMatchObject({ job: { input: { call: { facts: expect.stringContaining('an unknown version') } } } })
  })
})

describe("a person's question", () => {
  const REPLY = { type: 'forge', action: { type: 'reply', commentId: 'issue-1', resolve: false } }
  test('gets the answer that the owner approves or writes', () => {
    expect(play(asks(), { choice: 'Both.' }, APPROVE)).toMatchObject({ actions: ['decide', 'ask', 'reply'], action: { ...REPLY, action: { text: 'Both.' } } })
    expect(play(asks(), { cannotFix: true }, instead('Only the first.')).action).toMatchObject({ action: { text: 'Only the first.' } })
  })
  test('is over once the answer is posted', () => {
    const { history } = play(asks(), {}, APPROVE)
    const posted = look({ ...asks(), history: { ...history, settledByProgram: new Map([['issue-1', 'v1']]) } })
    expect(posted).toMatchObject({ action: MERGE, history: { hardCalls: [{ state: 'applied' }] }, notes: [] })
  })
  test('is answered without the owner if the mode allows it', () => {
    const { actions, history } = play({ ...asks(), settings: mode('question_from_person', 'decide') }, {}, null)
    expect(actions).toEqual(['decide', 'reply'])
    expect(look({ ...asks(), history: { ...history, settledByProgram: new Map([['issue-1', 'v1']]) } }).notes).toMatchObject([{ type: 'hard_call.decided' }])
  })
  test('waits for a person after a no, and is not asked about again', () => {
    const { action, history } = play(asks(), {}, REJECT)
    expect(action).toMatchObject({ type: 'none', waitsFor: expect.any(String), retryAt: NOW + 15 * MINUTE })
    expect(look({ ...asks(), history }).row).toBe(19)
    const edited = asks(writer('rita'), 'v2')
    expect(look({ facts: edited.facts, history: { ...history, ...edited.history } }).action).toMatchObject({ type: 'job' })
  })
  test('closes when a person answered', () => {
    const { history } = play(asks(), {}, null)
    expect(look({ ...asks(), history })).toMatchObject({ row: 9 })
    const readings = [aReading({ kind: 'none' })]
    expect(look({ facts: asks().facts, history: { ...history, readings } })).toMatchObject({ action: MERGE, history: { questions: [{ state: 'closed' }] } })
    expect(look({ facts: { comments: unreadable() }, history })).toMatchObject({ row: 9 })
  })
  test('an answer to one question is none to another', () => {
    const q = (commentId: string) => ({ situation: 'question_from_person' as const, subject: questionSubject(commentId, 'v1'), problem: `question_from_person ${commentId}` })
    const facts = { comments: read([aComment({ id: 'a' }), aComment({ id: 'b' })]) }
    const readings = ['a', 'b'].map((commentId) => aReading({ commentId, kind: 'question' }))
    const history = { readings, questions: [aQuestion({ ...q('a'), state: 'answered', answer: APPROVE })], hardCalls: [aHardCall({ ...q('b'), state: 'asked', rounds: [aRound()] })] }
    expect(look({ facts, history }).action).toMatchObject({ type: 'ask', question: q('b') })
  })
  test('whose comments cannot be read now is not answered', () => {
    const { history } = play(asks(), {}, APPROVE)
    expect(on({ history, facts: { comments: unreadable() } }).action.type).toBe('none')
  })
})

describe('a superseded PR', () => {
  const s: Situation = { facts: { supersededBy: 9 } }
  const CLOSE = { type: 'forge', action: { type: 'close', text: expect.stringContaining('#9') } }
  test('is closed when the owner approves, whatever the agent thinks', () => {
    for (const proceed of [true, false]) expect(play(s, { proceed }, APPROVE)).toMatchObject({ actions: ['decide', 'ask', 'close'], action: CLOSE })
  })
  test.each([REJECT, instead('keep it')])('stays open and merges after: $choice', (answer) => {
    const { action, history } = play(s, { proceed: true }, answer)
    expect(action).toMatchObject(MERGE)
    expect(look({ facts: { supersededBy: 10 }, history }).action).toMatchObject({ type: 'job' })
  })
  test('is never closed by an agent that wants to keep it', () => {
    const settings = mode('superseded_pr', 'decide')
    expect(play({ ...s, settings }, { proceed: false, cannotFix: true }, null)).toMatchObject({ actions: ['decide', 'merge'] })
    expect(play({ ...s, settings }, { proceed: true }, null)).toMatchObject({ action: CLOSE })
  })
  test('counts as decided once it is closed, and stays open if a person opens it again', () => {
    const { history } = play(s, { proceed: true }, APPROVE)
    const closed = look({ facts: { supersededBy: 9, state: 'closed' }, history })
    expect(closed).toMatchObject({ row: 1, history: { hardCalls: [{ state: 'applied' }] } })
    expect(look({ ...s, history: closed.history }).action).toMatchObject(MERGE)
  })
})

describe('a change that cannot be undone', () => {
  const assessed = (irreversible: boolean, reason?: string) =>
    ({ results: new Map([['patch-1', { kind: 'assess_irreversible' as const, output: { irreversible, reason } }]]) })
  test('is asked about without an agent, and names the line', () =>
    expect(on({ facts: DROP, rest: NO_JOBS }).action).toMatchObject({ type: 'ask', question: { situation: 'irreversible_change', canBeAlways: false, text: expect.stringContaining('DROP TABLE users') } }))
  test('or what the agent found', () =>
    expect(actionOn({ facts: CREATE, history: assessed(true, 'It fills the only backup') })).toMatchObject({ question: { text: expect.stringContaining('only backup') } }))
  test('is not asked about while a job was passed over', () => {
    const change = asks()
    const facts = { ...change.facts, ...DROP }
    expect(on({ facts, history: { readings: [aReading({ kind: 'change' })] }, rest: NO_JOBS })).toMatchObject({ row: 18, action: { type: 'none' } })
    expect(on({ facts: { ...DROP, supersededBy: 9 }, rest: NO_JOBS })).toMatchObject({ row: 18, action: { type: 'none' } })
  })
  test('is asked about once, after two rounds of fixes', () => {
    const failing = (patchId: string) => look({ facts: { ...DROP, patchId, failed: 1 } }).action.type
    expect([failing('patch-1'), failing('patch-2')]).not.toContain('ask')
    expect(play({ facts: { ...DROP, patchId: 'patch-3' } }, {}, APPROVE).actions).toEqual(['ask', 'merge'])
  })
  test('is allowed for this patch only', () => {
    const { history } = play({ facts: DROP }, {}, APPROVE)
    expect(look({ facts: { ...DROP, headSha: OLD_HEAD }, history }).action).toMatchObject(MERGE)
    expect(look({ facts: { ...DROP, patchId: 'patch-2' }, history }).action).toMatchObject({ type: 'ask' })
  })
  test('never merges when refused, and is not asked about again', () => {
    const { action, history } = play({ facts: DROP }, {}, REJECT)
    expect(action).toMatchObject({ type: 'block' })
    expect(look({ facts: { ...DROP, headSha: OLD_HEAD }, history })).toMatchObject({ row: 12, action: { type: 'block' } })
    const closed = history.questions.map((q): Question => ({ ...q, state: 'closed' }))
    expect(look({ facts: DROP, history: { ...history, questions: closed } })).toMatchObject({ row: 17, action: { type: 'block' } })
    expect(look({ facts: { patchId: 'patch-2' }, history }).action).toMatchObject(MERGE)
  })
  test("is changed as the owner says, in two attempts", () => {
    const { action, history } = play({ facts: DROP }, {}, instead('rename it'))
    expect(action).toMatchObject({ type: 'job', job: { kind: 'change', input: { decisions: ['rename it'] } } })
    expect(look({ facts: DROP, history: { ...history, attempts: new Map([['irreversible_change', 2]]) } }).action).toMatchObject({ type: 'block' })
    const silent = history.questions.map((q): Question => ({ ...q, answer: { ...APPROVE, choice: 'instead' } }))
    expect(look({ facts: DROP, history: { ...history, questions: silent } }).action).toMatchObject({ job: { input: { decisions: [''] } } })
  })
  test('is asked about again once eight changes were made, and gets two more only after that answer', () => {
    const { history } = play({ facts: DROP }, {}, instead('rename it'))
    const at = (h: PrHistory, changes: number) => ({ facts: DROP, history: { ...h, attempts: new Map([...h.attempts, [CHANGES, changes]]) } })
    expect(look(at(history, 7)).action).toMatchObject({ type: 'job' })
    expect(look(at(history, 8)).action).toMatchObject({ type: 'ask', question: { text: expect.stringContaining('8 changes by agents') } })
    const again = play(at(history, 8), {}, instead('leave it out'))
    expect(again.actions).toEqual(['ask', 'change'])
    expect(look(at(again.history, 9)).action).toMatchObject({ job: { kind: 'change', input: { decisions: ['leave it out'] } } })
    expect(look(at(again.history, 10)).action).toMatchObject({ type: 'block' })
  })
  test('is no question if the owner merges it, or turned the stop off', () => {
    expect(on({ facts: DROP, settings: { merge: 'never' } }).action).toMatchObject({ type: 'none', outcome: 'merge-ready' })
    const { history } = play({ facts: DROP }, {}, null)
    const settings = { alwaysStop: { ...someSettings().alwaysStop, irreversible_change: false } }
    expect(look({ facts: DROP, history, settings })).toMatchObject({ action: MERGE, history: { questions: [{ state: 'closed' }] } })
  })
  test('in a risky place is looked at once for each patch, and nothing merges before that', () => {
    expect(actionOn({ facts: CREATE })).toMatchObject({ type: 'job', job: { kind: 'assess_irreversible' } })
    expect(on({ facts: CREATE, rest: NO_JOBS })).toMatchObject({ row: 18 })
    expect(actionOn({ facts: CREATE, history: assessed(false) })).toMatchObject(MERGE)
  })
})

test('a closed PR closes its question, and an unread pattern never ends in a merge', () => {
  const closed = look({ facts: { state: 'merged' }, history: { questions: [aQuestion()], hardCalls: [aHardCall()] } })
  expect(closed).toMatchObject({ history: { questions: [{ state: 'closed' }], hardCalls: [{ state: 'closed' }] }, notes: [{ reason: 'the PR is merged' }] })
  expect(actionOn({ facts: { ...DROP, files: unreadable() } }).type).toBe('none')
  expect(on({ facts: { author: stranger('sam'), fromFork: true, supersededBy: 9 } })).toMatchObject({ row: 7 })
})
