// What each answer of an agent leaves behind. The scenarios show what follows from it.
import { describe, expect, test } from 'vitest'
import type { JobRequest } from '../../src/core/actions.js'
import type { JobKind, PrHistory } from '../../src/core/history.js'
import { credentialKey, earlierKey, keptAt, secretKey, structureKey, withKept } from '../../src/core/kept.js'
import { CHANGES, conflictProblem } from '../../src/core/problem.js'
import { outputOf } from '../../src/core/work-output.js'
import { patchFor, patchForLost, reviewKey, type JobAsked } from '../../src/daemon/job-results.js'
import type { EndedJob } from '../../src/daemon/job-types.js'
import { aHardCall, aHistory, aRound, aWork, aWorkspace } from '../fakes/decide.js'
import { aPr, aReading, HEAD, NOW, OLD_HEAD } from '../fakes/facts.js'

const CHANGE = { summary: 'It is done.', commits: [{ message: 'fix: it', paths: ['a'] }], tests: [], hardCall: null, needsRefactor: null, missingCredential: null, items: [] }
const request = (kind: JobKind, over: Partial<JobRequest> = {}): JobRequest =>
  ({ kind, problem: 'p', tier: 'mid', vendor: 'any', attempt: 1, input: { facts: 'it fails', comments: [{ id: 'c', version: 'v1' }] }, ...over })
const asked = (kind: JobKind, over: Partial<JobAsked> = {}): JobAsked =>
  ({ request: request(kind), facts: aPr(), now: NOW, begun: { startedAt: HEAD, how: null }, hasCheckCommand: false, ...over })
const done = (output: unknown): EndedJob => ({ is: 'done', output, agent: 'x', isWorktreeGone: false }) as EndedJob
const after = (h: PrHistory, a: JobAsked, o: EndedJob): PrHistory => ({ ...h, ...patchFor(h, a, o) })
const start = aHistory({ workspace: aWorkspace() })
const counts = (h: PrHistory) => [h.attempts.get('p') ?? 0, h.attempts.get(CHANGES) ?? 0]
const earlier = (h: PrHistory) => keptAt(h, earlierKey('p'))?.why

describe('a change', () => {
  const changed = (over: object = {}, a: Partial<JobAsked> = {}, h = start) => after(h, asked('change', a), done({ ...CHANGE, ...over }))
  test('with commits is work to check, and counts as an attempt', () => {
    const h = changed()
    expect(h.work).toMatchObject({ problem: 'p', job: 'change', state: 'returned', headSha: HEAD, needsAnswer: false, then: null })
    expect(counts(h)).toEqual([1, 1])
  })
  const ITEMS = { commits: [], items: [{ commentId: 'c', result: 'no_change', reply: 'No.' }] }
  test('without commits only has comments to answer', () => expect(changed(ITEMS).work?.state).toBe('pushed'))
  test('without commits is still pushed if a refactor before it is not', () => {
    const before = outputOf(after(start, asked('refactor'), done({ ...CHANGE, summary: 'One file.' })).work)
    const refactor = aWork({ job: 'refactor', needsAnswer: true, output: { ...before, files: ['src/one.ts'] } })
    const { work } = changed(ITEMS, { begun: { startedAt: OLD_HEAD, how: null } }, { ...start, work: refactor })
    expect(work).toMatchObject({ state: 'returned', needsAnswer: true, output: { refactored: 'One file.', files: ['src/one.ts'] } })
  })
  test('that needs a refactor asks for one once, and uses no attempt for it', () => {
    const h = changed({ commits: [], needsRefactor: 'two files' })
    expect(keptAt(h, structureKey('p'))?.why).toBe('two files')
    expect(h).toMatchObject({ work: null, workspace: { isSpent: true } })
    expect(counts(h)).toEqual([0, 1])
    const again = changed({ commits: [], needsRefactor: 'two files' }, {}, h)
    expect(counts(again)).toEqual([1, 2])
    expect(earlier(again)).toContain('a refactor is necessary: two files')
  })
  test('that needs a login leaves its name', () => {
    const h = changed({ commits: [], missingCredential: 'TOKEN', hardCall: { situation: 'product_decision', question: 'q' } })
    expect(keptAt(h, credentialKey('p'))).toEqual({ why: 'TOKEN', n: 0 })
    expect(h.hardCalls).toEqual([])
  })
  test('that needs a decision becomes a hard call, but not a second time after one', () => {
    const over = { commits: [], hardCall: { situation: 'product_decision', question: 'For all?' } }
    const h = changed(over)
    expect(h.hardCalls).toMatchObject([{ situation: 'product_decision', problem: 'p', state: 'open', facts: 'it fails\nFor all?' }])
    expect(counts(h)).toEqual([0, 1])
    const decided = changed(over, {}, { ...start, hardCalls: [aHardCall({ situation: 'product_decision', problem: 'p', state: 'applied', rounds: [aRound()] })] })
    expect(decided.hardCalls).toHaveLength(1)
    expect(earlier(decided)).toContain('asked again: For all?')
  })
  const HELD = aHardCall({ situation: 'product_decision', problem: 'p', state: 'asked', rounds: [aRound()] })
  test.each<[string, object, Partial<JobAsked>, PrHistory, string]>([
    ['nothing changed', { commits: [] }, {}, start, 'the agent changed nothing'],
    ['its tests failed', { tests: [{ command: 'pnpm test', passed: false }] }, {}, start, 'these tests failed: pnpm test'],
    ['the owner is asked, and there is no code', ITEMS, {}, { ...start, hardCalls: [HELD] }, 'changed no code'],
  ])('is of no use if %s', (_, over, a, h, why) => {
    const result = changed(over, a, h)
    expect(result).toMatchObject({ work: null, workspace: { isSpent: true } })
    expect(earlier(result)).toContain(why)
    expect(counts(result)).toEqual([1, 1])
  })
  test('is checked by the command of the repo if there is one, whatever the agent says of its tests', () =>
    expect(changed({ tests: [{ command: 'x', passed: false }] }, { hasCheckCommand: true }).work?.state).toBe('returned'))
  test('for a question to the owner is held', () => expect(changed({}, {}, { ...start, hardCalls: [HELD] }).work?.needsAnswer).toBe(true))
  test('of a later conflict in a rebase that the owner is asked about is held with it', () => {
    const [one, two] = [conflictProblem('1'), conflictProblem('2')]
    const h = { ...start, hardCalls: [aHardCall({ situation: 'semantic_conflict', problem: one, state: 'asked', rounds: [aRound()] })] }
    const a = { request: request('change', { problem: two }), begun: { startedAt: OLD_HEAD, how: 'rebase' } } as const
    expect(changed({ commits: [] }, a, h).work).toMatchObject({ problem: one, needsAnswer: true, state: 'returned' })
  })
  test('that failed counts, and the next one hears why', () => {
    const h = after(start, asked('change'), { is: 'failed', why: 'time', detail: 'too slow', isWorktreeGone: true })
    expect([counts(h), earlier(h), h.workspace?.isSpent]).toEqual([[1, 1], 'too slow', true])
  })
})

test('a refactor that broke a test is a hard call, and after a decision only a failed try', () => {
  const broken = done({ ...CHANGE, tests: [{ command: 'pnpm test', passed: false }] })
  const h = after(start, asked('refactor'), broken)
  expect(h.hardCalls).toMatchObject([{ situation: 'refactor_broke_test', problem: 'p', state: 'open' }])
  expect(h.work).toBeNull()
  const call = aHardCall({ situation: 'refactor_broke_test', problem: 'p', state: 'applied', rounds: [aRound()] })
  const again = after({ ...start, hardCalls: [call] }, asked('refactor'), broken)
  expect(again.hardCalls).toHaveLength(1)
  expect(earlier(again)).toBe('pnpm test')
})

describe('the other answers', () => {
  test('readings replace those of the same version', () => {
    const [old, other] = [aReading(), aReading({ commentId: 'issue-9' })]
    const now = aReading({ kind: 'none' })
    expect(after(aHistory({ readings: [old, other] }), asked('read_comments'), done({ readings: [now] })).readings).toEqual([other, now])
  })
  test('a diagnosis has its time', () =>
    expect(after(start, asked('diagnose_ci'), done({ failure: 'x' })).results.get('p')).toEqual({ kind: 'diagnose_ci', output: { failure: 'x', at: NOW } }))
  test('a review belongs to the commit that it is about', () => {
    const work = aWork({ output: outputOf(after(start, asked('change'), done(CHANGE)).work) })
    const h = after({ ...start, work }, asked('review_change'), done({ weakensChecks: false, where: [], reason: 'r' }))
    expect([...h.results.keys()]).toEqual([reviewKey(work)])
    expect(after(start, asked('review_change'), done({})).results.size).toBe(0)
  })
  test('a decision starts new attempts, and a verdict belongs to its round', () => {
    const { id, subject, situation, problem, facts } = aHardCall({ problem: 'p', rounds: [] })
    const input = { call: { id, subject, situation, problem, facts } }
    const decided = after(aHistory({ attempts: new Map([['p', 2]]) }), asked('decide', { request: request('decide', { input }) }), done({ choice: 'c', reason: 'r', alternatives: [], confidence: 'high', cannotFix: false, proceed: null }))
    expect(decided.hardCalls[0]?.rounds).toMatchObject([{ choice: 'c', verdict: null }])
    expect(decided.attempts.get('p')).toBe(0)
    const checked = after(decided, asked('check_decision', { request: request('check_decision', { input }) }), done({ agrees: true, reason: 'ok' }))
    expect(checked.hardCalls[0]?.rounds[0]?.verdict).toEqual({ agrees: true, reason: 'ok' })
  })
  test('a look at lines that cannot be undone is kept for its patch', () =>
    expect(after(start, asked('assess_irreversible', { request: request('assess_irreversible', { input: { patch: 'x1' } }) }), done({ irreversible: true, reason: 'r' })).results.has('x1')).toBe(true))
  test('a failed diagnosis counts, and any other look does not', () => {
    const failed: EndedJob = { is: 'failed', why: 'time', detail: 'slow', isWorktreeGone: false }
    expect(counts(after(start, asked('diagnose_ci'), failed))).toEqual([1, 0])
    expect(after(start, asked('decide'), failed)).toEqual(start)
  })
})

describe('a secret in an answer', () => {
  const secret: EndedJob = { is: 'secret', problems: [{ where: 'items[0].reply', pattern: 'GitHub token' }], isWorktreeGone: true }
  test('is remembered by its place, for this head', () => {
    const h = after(start, asked('change'), secret)
    expect(keptAt(h, secretKey(request('change'), HEAD))?.why).toBe('items[0].reply (GitHub token)')
    expect(keptAt(h, secretKey(request('change'), OLD_HEAD))).toBeNull()
    expect(h.workspace?.isSpent).toBe(true)
  })
  test('of the review stops the change that it was about', () => {
    const h = after(start, asked('review_change'), secret)
    expect(keptAt(h, secretKey(request('change'), HEAD))).not.toBeNull()
  })
})

test('what is said about a head that has moved meanwhile is of no use, except how comments are read', () => {
  const moved = { ...start, headSeen: { sha: OLD_HEAD, at: 1 } }
  expect(after(moved, asked('change'), done(CHANGE))).toEqual({ ...moved, workspace: { ...aWorkspace(), isSpent: true } })
  expect(after(moved, asked('read_comments'), done({ readings: [aReading()] })).readings).toHaveLength(1)
})

test('a job that a crash ended counts like a failed one', () => {
  const lost = (kind: JobKind, isWorktreeGone: boolean) =>
    ({ ...start, ...patchForLost(start, { repo: 'a/app', pr: 7, kind, problem: 'p', jobId: 'j', isWorktreeGone }) })
  expect([counts(lost('change', true)), lost('change', true).workspace?.isSpent]).toEqual([[1, 1], true])
  expect(counts(lost('diagnose_ci', true))).toEqual([1, 0])
  expect(lost('decide', false)).toEqual(start)
  expect(after(start, asked('change'), { is: 'cancelled', isWorktreeGone: true }).workspace?.isSpent).toBe(true)
  expect(withKept(start, 'k', 'w').get('k')?.output).toEqual({ why: 'w', n: 0 })
})
