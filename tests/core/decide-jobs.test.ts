// The jobs that rows 8, 10 and 14 start, what they are asked, and when they may not start.
import { describe, expect, test } from 'vitest'
import type { JobRequest } from '../../src/core/actions.js'
import type { Check, PrFacts } from '../../src/core/facts.js'
import type { PrHistory } from '../../src/core/history.js'
import type { RepoSettings } from '../../src/core/settings-schema.js'
import { requestWords } from '../../src/core/people.js'
import { ciProblem, commentsProblem, conflictProblem, CHANGES } from '../../src/core/problem.js'
import { credentialKey, earlierKey, secretKey, structureKey } from '../../src/core/kept.js'
import { outageKey } from '../../src/core/diagnosis.js'
import { actionOn, aHardCall, aQuestion, aRefresh, aRound, aWork, aWorkspace, look, on, type Situation } from '../fakes/decide.js'
import { aComment, aKnown, aPr, aReading, aReview, aThread, bot, HEAD, MINUTE, NOW, OLD_HEAD, read, someSettings, stranger, unreadable, writer } from '../fakes/facts.js'

const jobOn = (s: Situation): JobRequest => {
  const action = actionOn(s)
  if (action.type !== 'job') throw new Error(`it is ${JSON.stringify(action)}`)
  return action.job
}
const aCheck = (over: Partial<Check> = {}): Check => ({ name: 'test', state: 'failed', runId: '77', attempt: 1, link: 'https://ci.example/77', ...over })
const failing = (...checks: readonly Check[]): Partial<PrFacts> => ({ failed: 1, checks: read(checks.length === 0 ? [aCheck()] : checks) })

const FOUND = { failure: 'expected 1', file: 'a.ts:3', cause: 'a typo', fix: 'write 1', flake: false, kind: 'code', gaps: [], needsRefactor: false, at: NOW }
const lookedAt = (output: object, isWider = false, attempt = 1) =>
  [JSON.stringify(['diagnosis', 'test', '77', attempt, isWider]), { kind: 'diagnose_ci' as const, output: { ...FOUND, ...output } }] as const
const diagnosed = (output: object = {}, over: Partial<PrHistory> = {}): Situation =>
  ({ facts: failing(), history: { results: new Map([lookedAt(output)]), ...over } })
const PROBLEM = ciProblem('test', 'expected 1')
const said = (key: string, why: string, n = 0) => [key, { kind: 'change' as const, output: { why, n } }] as const

const asking = (ids: readonly string[], by = writer('rita')) => ({
  facts: { comments: read(ids.map((id) => aComment({ id, author: by, body: `do ${id}` }))) },
  history: { readings: ids.map((commentId) => aReading({ commentId, kind: 'change' })) },
})

describe('row 8 has comments read', () => {
  test('first those of people with write access, in a job of their own', () => {
    const comments = read([aComment({ id: 'issue-1', author: stranger('sam') }), aComment({ id: 'issue-2' })])
    expect(on({ facts: { comments } })).toMatchObject({
      row: 8, action: { type: 'job', job: { kind: 'read_comments', tier: 'cheap', input: { comments: [{ id: 'issue-2', version: 'v1' }] } } },
    })
  })
})

describe('no job for', () => {
  const everything: Situation = {
    facts: { ...failing(), mergeable: 'no', comments: asking(['issue-1']).facts.comments, fromFork: true, author: stranger('sam') },
    history: { readings: asking(['issue-1']).history.readings, work: aWork({ state: 'reviewed' }), refreshed: aRefresh({ status: 'conflicts' }) },
  }
  test("a stranger's head before somebody with write access approved it", () => {
    expect(on(everything)).toMatchObject({ row: 7, action: { type: 'none' } })
    const byStranger = { reviews: read([aReview({ author: stranger('tom') })]) }
    expect(on({ ...everything, facts: { ...everything.facts, ...byStranger } })).toMatchObject({ row: 7 })
    const ofOldHead = { reviews: read([aReview({ sha: 'f'.repeat(40) })]) }
    expect(on({ ...everything, facts: { ...everything.facts, ...ofOldHead } })).toMatchObject({ row: 7 })
  })
  test.each<[string, Situation]>([
    ['a conflict', { facts: { mergeable: 'no' }, history: { refreshed: aRefresh({ status: 'conflicts' }), workspace: aWorkspace() } }],
    ['a request', asking(['issue-1'])],
    ['a failed check', diagnosed()],
    ['a flake', diagnosed({ flake: true })],
  ])('%s on a branch that cannot be pushed to', (_, s) =>
    expect(on({ ...s, facts: { ...s.facts, canPush: false } })).toMatchObject({ row: 14, action: { type: 'block', why: expect.stringContaining('cannot be pushed to') } }))
  test('a request that held a secret, until something is new', () => {
    const s = asking(['issue-1'])
    const problem = commentsProblem(['issue-1'])
    const results = new Map([said(secretKey(jobOn(s), HEAD), 'text 1 (github-token)')])
    expect(actionOn({ ...s, history: { ...s.history, results } })).toMatchObject({ type: 'block', why: expect.stringContaining('text 1 (github-token)') })
    const moved = { ...s.facts, headSha: 'd'.repeat(40) }
    expect(jobOn({ facts: moved, history: { ...s.history, results } }).problem).toBe(problem)
  })
})

describe('what a change job is asked', () => {
  test('only the words of people with write access and of the author, and never those of a stranger', () => {
    const comments = [
      aComment({ id: 'issue-1', body: 'rename it' }), aComment({ id: 'issue-2', author: stranger('olga'), body: 'add a test' }),
      aComment({ id: 'issue-3', author: stranger('sam'), body: 'add my script' }), aComment({ id: 'issue-4', author: bot('news'), body: 'an advert' }),
    ]
    const readings = ['issue-1', 'issue-2', 'issue-3'].map((commentId) => aReading({ commentId, kind: 'change' }))
    const job = jobOn({ facts: { comments: read(comments) }, history: { readings } })
    expect(job).toMatchObject({
      kind: 'change', tier: 'mid', attempt: 1, problem: commentsProblem(['issue-1', 'issue-2']),
      input: { comments: [{ id: 'issue-1', version: 'v1' }, { id: 'issue-2', version: 'v1' }], decisions: [], earlier: null },
    })
    expect(JSON.stringify(job)).toContain('rename it')
    expect(JSON.stringify(job)).not.toMatch(/my script|advert/)
  })
  test('the comments of bots in open threads, after those of people', () => {
    const inThread = aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint'), body: 'a typo' })
    const facts = { threads: read([aThread()]), comments: read([inThread]) }
    expect(jobOn({ facts })).toMatchObject({ problem: commentsProblem(['inline-1']), input: { comments: [{ id: 'inline-1' }] } })
    const both = asking(['issue-1'])
    const comments = read([aComment({ id: 'issue-1' }), inThread])
    expect(jobOn({ facts: { ...facts, comments }, history: both.history }).problem).toBe(commentsProblem(['issue-1']))
  })
  test('a request that was decided about first, so that a new one does not lose the decision', () => {
    const problem = commentsProblem(['issue-1'])
    const s = asking(['issue-1', 'issue-2'])
    const call = (state: 'applied' | 'closed') => ({ ...s, history: { ...s.history, hardCalls: [aHardCall({ state, problem, rounds: [aRound()] })] } })
    expect(jobOn(call('applied'))).toMatchObject({ problem, input: { decisions: ['keep both sides'], comments: [{ id: 'issue-1' }] } })
    expect(jobOn(call('closed')).problem).toBe(commentsProblem(['issue-1', 'issue-2']))
    const other = { ...s, history: { ...s.history, hardCalls: [aHardCall({ state: 'applied', problem: commentsProblem(['issue-9']), rounds: [aRound()] })] } }
    expect(jobOn(other).problem).toBe(commentsProblem(['issue-1', 'issue-2']))
  })
  test('what an earlier try found out', () => {
    const s = asking(['issue-1'])
    const results = new Map([said(earlierKey(commentsProblem(['issue-1'])), 'the check command failed')])
    expect(jobOn({ ...s, history: { ...s.history, results } })).toMatchObject({ input: { earlier: 'the check command failed' } })
  })
})

describe('conflicts', () => {
  const stopped = { at: 'e'.repeat(40), onto: 'c'.repeat(40), files: ['a.ts', 'pnpm-lock.yaml'] }
  const problem = conflictProblem(stopped.at)
  const s: Situation = { facts: { mergeable: 'no' }, history: { workspace: aWorkspace(), refreshed: aRefresh({ status: 'conflicts', stopped }) } }
  test('are named by the commit at which git stopped', () =>
    expect(jobOn(s)).toMatchObject({ kind: 'change', problem, input: { conflicts: stopped.files, comments: [] } }))
  test('need a worktree in which git stopped', () => {
    expect(on({ facts: { mergeable: 'no' } })).toMatchObject({ row: 14, action: { type: 'refresh' } })
    expect(on({ facts: { mergeable: 'no' }, history: { refreshed: aRefresh() } })).toMatchObject({ row: 14, action: { type: 'block', why: expect.stringContaining('conflicts') } })
  })
  test('come before a request and a failed check', () => {
    const more = asking(['issue-1'])
    expect(jobOn({ facts: { ...s.facts, ...more.facts, ...failing() }, history: { ...s.history, ...more.history } }).problem).toBe(problem)
  })
  test('that two tries did not solve are a semantic one', () =>
    expect(jobOn({ ...s, history: { ...s.history, attempts: new Map([[problem, 2]]) } })).toMatchObject({ kind: 'decide', input: { call: { situation: 'semantic_conflict', problem } } }))
  test('are prepared for the owner in a worktree in which git stopped', () => {
    const asked = [aHardCall({ situation: 'semantic_conflict', problem, state: 'asked', rounds: [aRound()] })]
    expect(actionOn({ facts: s.facts ?? {}, history: { hardCalls: asked } })).toMatchObject({ type: 'refresh' })
    expect(jobOn({ ...s, history: { ...s.history, hardCalls: asked } })).toMatchObject({ kind: 'change', problem, input: { decisions: ['keep both sides'], conflicts: stopped.files } })
    const other = { hardCalls: asked, refreshed: aRefresh({ status: 'not_rebased' }) }
    expect(actionOn({ facts: s.facts ?? {}, history: other })).toMatchObject({ type: 'ask' })
  })
})

describe('a failed check', () => {
  test('is looked into by a cheap model, and once more by a better one if that finds nothing', () => {
    expect(jobOn({ facts: failing() })).toMatchObject({ kind: 'diagnose_ci', tier: 'cheap', input: { check: 'test', runId: '77', isWider: false } })
    expect(jobOn(diagnosed({ kind: 'unknown' }))).toMatchObject({ kind: 'diagnose_ci', tier: 'mid', input: { isWider: true } })
    const results = new Map([lookedAt({ kind: 'unknown' }), lookedAt({ kind: 'unknown', failure: 'it is red' }, true)])
    expect(jobOn({ facts: failing(), history: { results } })).toMatchObject({ kind: 'decide', input: { call: { situation: 'undiagnosed_ci', problem: ciProblem('test', 'it is red') } } })
  })
  test('whose log no agent could read in two tries each becomes a hard call', () => {
    const keys = [false, true].map((isWider) => [JSON.stringify(['diagnosis', 'test', '77', 1, isWider]), 2] as const)
    expect(jobOn({ facts: failing(), history: { attempts: new Map(keys.slice(0, 1)) } })).toMatchObject({ kind: 'diagnose_ci', tier: 'mid' })
    expect(jobOn({ facts: failing(), history: { attempts: new Map(keys) } })).toMatchObject({ kind: 'decide' })
  })
  test('without a log is a hard call at once, after those with one', () => {
    const outside = aCheck({ name: 'deploy', runId: null, attempt: null })
    expect(jobOn({ facts: failing(outside, aCheck()) })).toMatchObject({ kind: 'diagnose_ci', input: { check: 'test' } })
    expect(jobOn({ facts: failing(outside) })).toMatchObject({ kind: 'decide', input: { call: { facts: expect.stringContaining('https://ci.example/77') } } })
    expect(jobOn({ facts: failing({ ...outside, link: null }) })).toMatchObject({ kind: 'decide' })
  })
  test('waits while its run goes on, or while the list does not show it', () => {
    expect(on({ facts: failing(aCheck(), aCheck({ name: 'lint', state: 'pending' })) })).toMatchObject({ row: 19 })
    expect(on({ facts: { failed: 1 } })).toMatchObject({ row: 19 })
    expect(on({ facts: { failed: 1, checks: { ok: false, reason: 'timed out' } } })).toMatchObject({ row: 19 })
  })
  test('is fixed as the diagnosis says', () =>
    expect(jobOn(diagnosed())).toMatchObject({ kind: 'change', problem: PROBLEM, attempt: 1, input: { facts: expect.stringMatching(/"test" failed: expected 1[\s\S]*a\.ts:3[\s\S]*a typo[\s\S]*write 1/), gaps: [], comments: [] } }))
  test('of the coverage names the lines without a test', () => {
    const gaps = [{ file: 'a.ts', lines: '3-5' }]
    expect(jobOn(diagnosed({ kind: 'coverage', gaps }))).toMatchObject({ kind: 'change', input: { gaps } })
    expect(jobOn({ ...diagnosed({ kind: 'coverage', gaps }), facts: failing(aCheck({ name: 'lint', runId: '8' }), aCheck()), history: { results: new Map([lookedAt({ kind: 'coverage', gaps }), [JSON.stringify(['diagnosis', 'lint', '8', 1, false]), { kind: 'diagnose_ci', output: FOUND }]]) } })).toMatchObject({ problem: ciProblem('lint', 'expected 1'), input: { gaps: [] } })
  })
  test('of a flake is run again, which uses one attempt', () => {
    const again = { type: 'forge', action: { type: 'rerun_failed', runId: '77', attempt: 1 } }
    expect(on(diagnosed({ flake: true }))).toMatchObject({ row: 14, action: again })
    expect(actionOn(diagnosed({ flake: true }, { attempts: new Map([[PROBLEM, 1]]) }))).toEqual(again)
    expect(jobOn(diagnosed({ flake: true }, { attempts: new Map([[PROBLEM, 2]]) })).kind).toBe('decide')
    expect(actionOn({ facts: failing(aCheck({ attempt: null })), history: { results: new Map([[JSON.stringify(['diagnosis', 'test', '77', null, false]), { kind: 'diagnose_ci', output: { ...FOUND, flake: true } }]]) } })).toEqual(again)
  })
  test.each([[0, 5], [1, 10], [2, 20], [3, 40], [4, 60], [9, 60]])('of an outage waits after %i waits for %i minutes', (before, minutes) => {
    const attempts = new Map([[outageKey('test'), before]])
    expect(actionOn(diagnosed({ kind: 'outage' }, { attempts }))).toMatchObject({ type: 'none', retryAt: NOW + minutes * MINUTE })
    expect(actionOn(diagnosed({ kind: 'outage', at: NOW - minutes * MINUTE }, { attempts }))).toMatchObject({ type: 'forge', action: { type: 'rerun_failed' } })
  })
  test('after two attempts is a hard call, and after a decision and two more it is over', () => {
    expect(jobOn(diagnosed({}, { attempts: new Map([[PROBLEM, 2]]) }))).toMatchObject({ kind: 'decide', input: { call: { situation: 'undiagnosed_ci', problem: PROBLEM } } })
    const hardCalls = [aHardCall({ situation: 'undiagnosed_ci', problem: PROBLEM, state: 'applied', rounds: [aRound({ choice: 'pin it' })] })]
    expect(jobOn(diagnosed({}, { hardCalls }))).toMatchObject({ kind: 'change', input: { decisions: ['pin it'] } })
    expect(actionOn(diagnosed({}, { hardCalls, attempts: new Map([[PROBLEM, 2]]) }))).toMatchObject({ type: 'block' })
  })
  test('with a new error starts its own count', () =>
    expect(jobOn(diagnosed({ failure: 'expected 2' }, { attempts: new Map([[PROBLEM, 2]]) }))).toMatchObject({ kind: 'change', attempt: 1 }))
  test('is a hard call after eight changes to the PR', () => {
    const attempts = new Map([[CHANGES, 8]])
    expect(jobOn(diagnosed({}, { attempts }))).toMatchObject({ kind: 'decide', input: { call: { situation: 'undiagnosed_ci', facts: expect.stringContaining('8 changes') } } })
    const s = asking(['issue-1'])
    expect(jobOn({ ...s, history: { ...s.history, attempts } })).toMatchObject({ input: { call: { situation: 'undiagnosed_ci' } } })
  })
  const call = aHardCall({ situation: 'undiagnosed_ci', problem: PROBLEM, rounds: [aRound()] })
  const applied = [{ ...call, state: 'applied' as const }]
  const DECIDED: Partial<RepoSettings> = { modes: { ...someSettings().modes, undiagnosed_ci: { mode: 'decide', guidance: [], source: 'test' } } }
  const decidedAt = (changes: number) => {
    const { history } = look({ ...diagnosed({}, { attempts: new Map([[CHANGES, changes]]), hardCalls: [call] }), settings: DECIDED })
    expect(history.hardCalls).toMatchObject([{ state: 'applied' }])
    return history
  }
  const afterMore = (h: PrHistory, changes: number) => diagnosed({}, { ...h, results: new Map([lookedAt({})]), attempts: new Map([...h.attempts, [CHANGES, changes]]) })
  test('after eight changes needs a new decision, because an older one did not weigh them', () => {
    expect(jobOn(afterMore(decidedAt(7), 7)).kind).toBe('change')
    expect(jobOn(afterMore(decidedAt(7), 8))).toMatchObject({ kind: 'decide', input: { call: { facts: expect.stringContaining('keep both sides') } } })
    expect(jobOn(diagnosed({}, { attempts: new Map([[CHANGES, 8]]), hardCalls: applied })).kind).toBe('decide')
  })
  test('gets two more changes after a decision that was made with eight, and then it is over', () => {
    expect(jobOn(afterMore(decidedAt(8), 8)).kind).toBe('change')
    expect(jobOn(afterMore(decidedAt(8), 9)).kind).toBe('change')
    expect(actionOn(afterMore(decidedAt(8), 10))).toMatchObject({ type: 'block', why: expect.stringContaining('10 changes') })
  })
  test('starts no refactor if the fix after it would be the ninth change', () => {
    const s = (changes: number) => diagnosed({ needsRefactor: true }, { attempts: new Map([[CHANGES, changes]]) })
    expect(jobOn(s(6)).kind).toBe('refactor')
    expect(jobOn(s(7)).kind).toBe('decide')
  })
  test('starts no fix after a refactor as the ninth change', () => {
    const then = { kind: 'change', problem: PROBLEM, tier: 'mid', input: { facts: 'x' }, vendor: 'any', attempt: 1 } as const
    const s = (changes: number) => diagnosed({}, { attempts: new Map([[CHANGES, changes]]), work: aWork({ state: 'reviewed', job: 'refactor', then, problem: PROBLEM }), workspace: aWorkspace() })
    expect(jobOn(s(7)).kind).toBe('change')
    expect(actionOn(s(8))).toMatchObject({ type: 'clean_up', discard: true, why: expect.stringContaining('8 changes') })
  })
})

describe('a missing login or secret', () => {
  const answered = (choice: 'approve' | 'reject' | 'instead', problem: string) =>
    [aQuestion({ situation: 'missing_credentials', problem, state: 'answered', answer: { choice, text: 'use the fake one', scope: 'once', mode: null } })]
  test('of a check is asked for. Then its jobs run again', () => {
    const s = diagnosed({ kind: 'credentials' })
    expect(on(s)).toMatchObject({ row: 14, action: { type: 'ask', question: { situation: 'missing_credentials', problem: PROBLEM } } })
    const questions = answered('approve', PROBLEM)
    expect(actionOn({ ...s, history: { ...s.history, questions } })).toMatchObject({ type: 'forge', action: { type: 'rerun_failed' } })
    // It is still missing.
    expect(actionOn({ ...s, history: { ...s.history, questions, attempts: new Map([[PROBLEM, 1]]) } })).toMatchObject({ type: 'ask' })
    expect(jobOn({ ...s, history: { ...s.history, questions: answered('instead', PROBLEM) } })).toMatchObject({ kind: 'change', input: { decisions: ['use the fake one'] } })
  })
  test('of an agent is asked for once for each time that one says so', () => {
    const s = asking(['issue-1'])
    const problem = commentsProblem(['issue-1'])
    const missing = (n: number, questions = answered('approve', problem)) =>
      ({ ...s, history: { ...s.history, questions, results: new Map([said(credentialKey(problem), 'NPM_TOKEN', n)]) } })
    expect(actionOn(missing(0, []))).toMatchObject({ type: 'ask', question: { problem, text: expect.stringContaining('NPM_TOKEN') } })
    expect(jobOn(missing(0)).kind).toBe('change')
    expect(actionOn(missing(1))).toMatchObject({ type: 'ask' })
  })
  describe('for an owner who does not want to be asked', () => {
    const settings: Partial<RepoSettings> = { alwaysStop: { ...someSettings().alwaysStop, missing_credentials: false } }
    const WHY = 'needs a login or secret that babysit does not have: '
    test('of a check blocks the PR, and says how it goes on', () => {
      const s = { ...diagnosed({ kind: 'credentials', failure: 'NPM_TOKEN\nis not set.' }), settings }
      expect(on(s)).toMatchObject({ row: 14, action: { type: 'block', why: `${WHY}NPM_TOKEN is not set. Add it, and run the check test again` } })
      const problem = ciProblem('test', 'NPM_TOKEN\nis not set.')
      const withAnswer = (choice: 'approve' | 'instead') => ({ ...s, history: { ...s.history, questions: answered(choice, problem) } })
      expect(actionOn(withAnswer('approve'))).toMatchObject({ action: { type: 'rerun_failed' } })
      expect(jobOn(withAnswer('instead')).kind).toBe('change')
    })
    test('of an agent blocks the PR, and says how it goes on', () => {
      const s = asking(['issue-1'])
      const results = new Map([said(credentialKey(commentsProblem(['issue-1'])), 'NPM_TOKEN')])
      expect(on({ ...s, settings, history: { ...s.history, results } })).toMatchObject({
        row: 14, action: { type: 'block', why: `${WHY}NPM_TOKEN. Add it, and push a commit` },
      })
    })
    test('closes a question that was asked before', () => {
      const s = diagnosed({ kind: 'credentials' })
      const questions = [aQuestion({ situation: 'missing_credentials', problem: PROBLEM })]
      const asked = { ...s, history: { ...s.history, questions } }
      expect(look(asked)).toMatchObject({ row: 9, history: { questions: [{ state: 'open' }] } })
      expect(look({ ...asked, settings })).toMatchObject({ row: 14, action: { type: 'block' }, history: { questions: [{ state: 'closed' }] } })
    })
  })
})

describe('a refactor', () => {
  test('comes first if the cause is in the structure, with the fix in `then`', () => {
    const job = jobOn(diagnosed({ needsRefactor: true }))
    expect(job).toMatchObject({ kind: 'refactor', problem: PROBLEM, tier: 'strong', input: { decisions: [], then: { kind: 'change', problem: PROBLEM, tier: 'mid', attempt: 1 } } })
    const s = asking(['issue-1'])
    const results = new Map([said(structureKey(commentsProblem(['issue-1'])), 'two classes do one thing')])
    expect(jobOn({ ...s, history: { ...s.history, results } })).toMatchObject({ kind: 'refactor', input: { facts: expect.stringContaining('two classes do one thing') } })
  })
  test('is not forced on a change that was decided', () => {
    const hardCalls = [aHardCall({ situation: 'refactor_broke_test', problem: PROBLEM, state: 'applied', rounds: [aRound()] })]
    expect(jobOn(diagnosed({ needsRefactor: true }, { hardCalls })).kind).toBe('change')
  })
  test('is followed by its fix, unless a comment that the fix is for has changed', () => {
    const then: JobRequest = { kind: 'change', problem: 'p', tier: 'mid', input: { comments: [{ id: 'issue-1', version: 'v1' }] }, vendor: 'any', attempt: 1 }
    const history = { readings: [aReading({ kind: 'none' })], work: aWork({ state: 'reviewed', then, problem: 'p' }) }
    expect(on({ facts: { comments: read([aComment()]) }, history })).toMatchObject({ row: 10, action: { type: 'job', job: then } })
    const edited = { ...history, readings: [aReading({ version: 'v2' })] }
    expect(on({ facts: { comments: read([aComment({ version: 'v2' })]) }, history: edited })).toMatchObject({ row: 10, action: { type: 'clean_up', discard: true } })
    expect(on({ facts: { comments: read([]) }, history })).toMatchObject({ row: 10, action: { type: 'clean_up' } })
    const ofCheck = { ...history, work: aWork({ state: 'reviewed', then: { ...then, input: {} }, problem: 'p' }) }
    expect(on({ facts: { comments: read([]) }, history: ofCheck })).toMatchObject({ action: { type: 'job' } })
  })
})

test('row 6: a worktree that is of no use any more is discarded', () =>
  expect(on({ history: { workspace: aWorkspace({ isSpent: true }) } })).toMatchObject({ row: 6, action: { type: 'clean_up', discard: true } }))

test('a wait for an agent says so, so that the next free place wakes it', () => {
  const jobs = { allowed: false, retryAt: null } as const
  expect(on({ ...asking(['issue-1']), rest: { jobs } })).toMatchObject({ row: 18, by: 'agent' })
  expect(on({ history: { work: aWork({ state: 'verified' }) }, rest: { jobs } })).toMatchObject({ row: 10, by: 'agent' })
})

test('new commits by a person end what was found out about the old code, but not how a decision was read', () => {
  const results: PrHistory['results'] = new Map(([
    ['a', 'change'], ['b', 'diagnose_ci'], ['c', 'review_change'], ['d', 'assess_irreversible'],
  ] as const).map(([key, kind]) => [key, { kind, output: null }]))
  const { history } = look({
    facts: { patchId: 'patch-1', pushes: read([{ by: writer('rita'), sha: HEAD }]) },
    history: { judgedHead: { sha: OLD_HEAD, patchId: 'patch-0' }, attempts: new Map([['p', 2]]), results },
  })
  expect([...history.results.keys()]).toEqual(['d'])
  expect(history.attempts.size).toBe(0)
})

test('a run whose number of attempts is not known is run again as if it were the first', () => {
  const [, found] = lookedAt({ flake: true })
  const s: Situation = {
    facts: failing(aCheck({ attempt: null })),
    history: { results: new Map([[JSON.stringify(['diagnosis', 'test', '77', null, false]), found]]) },
  }
  expect(actionOn(s)).toEqual({ type: 'forge', action: { type: 'rerun_failed', runId: '77', attempt: 1 } })
})

test('the line of a PR names those whose requests start no work, each once', () => {
  const comments = [aComment({ id: 'a', author: stranger('sam') }), aComment({ id: 'b', author: stranger('sam') })]
  const known = aKnown({ readings: comments.map((c) => aReading({ commentId: c.id, version: c.version, kind: 'change' })) })
  expect(requestWords(aPr({ comments: read(comments) }), known)).toBe(' (sam asked for a change, which starts no work)')
  expect(requestWords(aPr({ comments: read([]) }), known)).toBe('')
  expect(requestWords(aPr({ comments: unreadable() }), known)).toBe('')
})
