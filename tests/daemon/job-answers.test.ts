import { describe, expect, test } from 'vitest'
import type { JobRequest } from '../../src/core/actions.js'
import { decideJob } from '../../src/core/hard-calls.js'
import type { JobKind } from '../../src/core/history.js'
import type { Situation } from '../../src/core/settings-schema.js'
import { checkAnswer } from '../../src/daemon/job-answers.js'
import { ANSWERS } from '../fakes/agent.js'
import { aHardCall } from '../fakes/decide.js'
import { aComment, aKnown, aPr, read, someSettings } from '../fakes/facts.js'

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const REFS = { comments: [{ id: 'issue-1', version: 'v1' }] }
const request = (kind: JobKind, input: unknown = {}): JobRequest => ({ kind, problem: 'p', tier: 'mid', input, vendor: 'any', attempt: 1 })
const check = (r: JobRequest, output: unknown) =>
  checkAnswer({ request: r, facts: aPr({ comments: read([aComment({ body: 'some text' })]) }), known: aKnown() }, output)
const good = (kind: JobKind) => ANSWERS[kind] as Record<string, unknown>

test('an output that fits is given back', () =>
  expect(check(request('check_decision'), good('check_decision'))).toEqual({ is: 'good', output: good('check_decision') }))
test.each([null, undefined, {}, 'text'])('%j does not fit', (output) =>
  expect(check(request('check_decision'), output)).toEqual({ is: 'unfit' }))

describe('a secret', () => {
  test('is named by its place and pattern, and nothing of the output is given back', () => {
    const items = [{ commentId: 'issue-1', result: 'fixed', reply: `I used ${SECRET}` }]
    const commits = [{ message: `fix: ${SECRET}`, paths: [`${SECRET}.txt`] }]
    const answer = check(request('change', REFS), { ...good('change'), items, commits })
    expect(answer).toEqual({
      is: 'secret',
      problems: [
        { where: 'commits.0.message', pattern: 'GitHub token' }, { where: 'commits.0.paths.0', pattern: 'GitHub token' }, { where: 'items.0.reply', pattern: 'GitHub token' },
      ],
    })
    expect(JSON.stringify(answer)).not.toContain(SECRET)
  })
  test('is also found in a reading', () => {
    const [reading] = (good('read_comments')['readings'] as object[])
    expect(check(request('read_comments', REFS), { readings: [{ ...reading, quote: SECRET }] })).toMatchObject({ is: 'secret', problems: [{ where: 'readings.0.quote' }] })
  })
})

describe('proceed', () => {
  const decided = (situation: Situation, proceed: boolean | null) =>
    check(decideJob(aHardCall({ situation }), someSettings(), null), { ...good('decide'), proceed })
  test.each(['major_dependency_update', 'superseded_pr'] as const)('is required for %s', (situation) => {
    expect(decided(situation, null)).toEqual({ is: 'unfit' })
    expect(decided(situation, false)).toMatchObject({ is: 'good', output: { proceed: false } })
  })
  test('means nothing for the others', () => expect(decided('product_decision', true)).toMatchObject({ is: 'good', output: { proceed: null } }))
})

test('readings are checked against the comments', () => {
  expect(check(request('read_comments', REFS), good('read_comments'))).toMatchObject({ is: 'good', output: { readings: [{ kind: 'none', quote: 'text' }] } })
  expect(check(request('read_comments', REFS), { readings: [] })).toMatchObject({ is: 'good', output: { readings: [{ kind: 'hold', quote: 'some text' }] } })
})
test('answers to comments that were not asked about are left out', () => {
  const [item] = good('change')['items'] as object[]
  const items = [item, { ...item, commentId: 'other' }]
  expect(check(request('change', REFS), { ...good('change'), items })).toMatchObject({ is: 'good', output: { items: [item] } })
  expect(check(request('change', { facts: '', decisions: [] }), { ...good('change'), items })).toMatchObject({ output: { items: [] } })
})
