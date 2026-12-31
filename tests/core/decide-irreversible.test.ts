// Row 17: a change that cannot be undone. The owner is asked, whatever the mode.
import { describe, expect, test } from 'vitest'
import type { PrHistory, Question } from '../../src/core/history.js'
import { tooLongToJudge } from '../../src/core/irreversible.js'
import { CHANGES } from '../../src/core/problem.js'
import { actionOn, look, on } from '../fakes/decide.js'
import { aComment, aReading, OLD_HEAD, read, someSettings } from '../fakes/facts.js'
import { APPROVE, CREATE, DROP, instead, MERGE, NO_JOBS, play, REJECT } from '../fakes/owner.js'

describe('a change that cannot be undone', () => {
  const assessed = (irreversible: boolean, reason?: string) =>
    ({ results: new Map([['patch-1', { kind: 'assess_irreversible' as const, output: { irreversible, reason } }]]) })
  test('is asked about without an agent, and names the line', () =>
    expect(on({ facts: DROP, rest: NO_JOBS }).action).toMatchObject({ type: 'ask', question: { situation: 'irreversible_change', canBeAlways: false, text: expect.stringContaining('DROP TABLE users') } }))
  test('or what the agent found', () =>
    expect(actionOn({ facts: CREATE, history: assessed(true, 'It fills the only backup') })).toMatchObject({ question: { text: expect.stringContaining('only backup') } }))
  test('that is too long for an agent is asked about without paying one, for this patch only', () => {
    const filesOf = (sizes: readonly number[]) => sizes.map((size, i) => ({ path: `migrations/${i}.sql`, status: 'added' as const, patch: '+SELECT 1;\n'.repeat(size / 11) }))
    const long = (...sizes: readonly number[]) => ({ files: read(filesOf(sizes)) })
    const tooLong = { type: 'ask', question: { situation: 'irreversible_change', text: expect.stringMatching(/In migrations\/1\.sql: .*too long for an agent/) } }
    expect(on({ facts: long(100_000, 200_000), rest: NO_JOBS }).action).toMatchObject(tooLong)
    expect(on({ facts: long(...Array.from({ length: 3000 }, () => 22)) }).action).toMatchObject({ type: 'ask' })
    expect(on({ facts: long(100_000, 100_000) }).action).toMatchObject({ type: 'job', job: { kind: 'assess_irreversible' } })
    expect(on({ facts: long(300_300) }).action).toMatchObject({ question: { text: expect.stringContaining('the change of this file is too long') } })
    expect(play({ facts: long(100_000, 200_000) }, {}, APPROVE).actions).toEqual(['ask', 'merge'])
    const app = { path: 'src/data.ts', status: 'added' as const, patch: 'x'.repeat(500_000) }
    expect(on({ facts: { files: read([app, ...filesOf([110])]) } }).action).toMatchObject({ type: 'job' })
  })
  test('that nobody can see is not called too long: it is asked about for another reason', () => {
    const unseen = { path: 'migrations/1.sql', status: 'added', patch: null } as const
    expect(tooLongToJudge([unseen])).toEqual([])
    expect(on({ facts: { files: read([unseen]) } }).action).toMatchObject({ question: { text: expect.stringContaining('the diff is not available') } })
  })
  test('is not asked about while a job was passed over', () => {
    const facts = { ...DROP, comments: read([aComment()]) }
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
    const settings = { alwaysStop: { ...someSettings().alwaysStop, irreversible_change: false } }
    expect(look({ facts: DROP, history, settings }).action).toMatchObject({ type: 'block' })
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
