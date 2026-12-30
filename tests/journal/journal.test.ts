import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { emptyHistory, type JournalEvent, type PrHistory } from '../../src/core/history.js'
import type { Journal } from '../../src/journal/journal.js'
import { event, folder, FULL, journal, merge, NOW, OK, reopened, REPO, setTime, tamper } from '../fakes/journal.js'

const SECRET = ['gh', 'p_', 'aB3dE5gH7jK9mN1pQ3sT5vW7yZ9bC1'].join('')

describe('actions', () => {
  test('go from new to unfinished to done, also over a restart', () => {
    const first = journal()
    expect(first.intend(merge())).toBe('new')
    expect(first.intend(merge())).toBe('unfinished')
    const second = reopened(first)
    expect(second.intend(merge())).toBe('unfinished')
    second.complete('merge-1', OK)
    expect(second.intend(merge())).toBe('done')
    expect(reopened(second).intend(merge())).toBe('done')
  })
  test('are new again after a failure, with the same ID', () => {
    const j = journal()
    j.intend(merge())
    j.complete('merge-1', { ok: false, detail: 'the forge is down' })
    expect(j.unfinished()).toEqual([])
    const again = reopened(j)
    expect(again.intend(merge())).toBe('new')
    expect(again.intend(merge())).toBe('unfinished')
  })
  test('leave a trace of both steps, and of no repeated question', () => {
    const j = journal()
    j.intend(merge())
    j.intend(merge())
    setTime(NOW + 5)
    j.complete('merge-1', { ...OK, data: { sha: 'm' } })
    j.intend(merge())
    expect(j.timeline(REPO, 5)).toEqual([
      { id: 1, at: NOW, repo: REPO, pr: 5, type: 'merge', actionId: 'merge-1', reason: 'all is green', data: { method: 'squash' } },
      { id: 2, at: NOW + 5, repo: REPO, pr: 5, type: 'merge.done', actionId: 'merge-1', reason: 'merged', data: { sha: 'm' } },
    ])
  })
  test('say when they failed', () => {
    const j = journal()
    j.intend(merge({ pr: null }))
    j.complete('merge-1', { ok: false, detail: 'no' })
    expect(j.since(0).at(-1)).toMatchObject({ type: 'merge.failed', reason: 'no', pr: null, data: null })
  })
  test('that are unfinished are listed with their latest intent', () => {
    const j = journal()
    j.intend(merge())
    j.complete('merge-1', { ok: false, detail: 'no' })
    j.intend(merge({ id: 'push-1', type: 'push' }))
    j.intend(merge({ reason: 'second try' }))
    expect(reopened(j).unfinished().map((e) => [e.actionId, e.type, e.reason])).toEqual([
      ['push-1', 'push', 'all is green'],
      ['merge-1', 'merge', 'second try'],
    ])
  })
  test('cannot end without a start, or twice', () => {
    const j = journal()
    expect(() => j.complete('merge-1', OK)).toThrow('merge-1')
    j.intend(merge())
    j.complete('merge-1', OK)
    expect(() => j.complete('merge-1', { ok: false, detail: 'late' })).toThrow('merge-1')
    expect(j.intend(merge())).toBe('done')
    expect(j.since(0)).toHaveLength(2)
  })
})

describe('history', () => {
  test('of an unknown PR is empty', () => expect(journal().history(REPO, 5)).toEqual(emptyHistory()))
  test('survives storage in full, sets and maps included', () => {
    const j = journal()
    j.update(REPO, 5, FULL)
    expect(reopened(j).history(REPO, 5)).toEqual(FULL)
  })
  test('changes only what the patch names, for that PR only', () => {
    const j = journal()
    j.update(REPO, 5, FULL)
    j.update(REPO, 5, { last: null, ours: new Set(['c2', 'c9']) })
    expect(j.history(REPO, 5)).toEqual({ ...FULL, last: null, ours: new Set(['c2', 'c9']) })
    expect(j.history(REPO, 6)).toEqual(emptyHistory())
    expect(j.history('b/app', 5)).toEqual(emptyHistory())
  })
  test('refuses a value that could not be read back, and keeps the old one', () => {
    const j = journal()
    j.update(REPO, 5, { seenBefore: true })
    expect(() => j.update(REPO, 5, { attempts: new Map([['a', Number.NaN]]) })).toThrow('a/app#5')
    expect(j.history(REPO, 5)).toEqual({ ...emptyHistory(), seenBefore: true })
  })
  test.each([
    ['no JSON', '{"last":'],
    ['empty', ''],
    ['an empty object', '{}'],
    ['null', 'null'],
    ['a list', '[]'],
    ['a field of the wrong type', JSON.stringify({ seenBefore: 'yes' })],
  ])('that is damaged is an error, not an empty history: %s', (_, stored) => {
    const j = journal()
    j.update(REPO, 5, FULL)
    tamper('UPDATE pr_history SET history = ?', stored)
    expect(() => j.history(REPO, 5)).toThrow('The stored history of a/app#5 is damaged')
    expect(() => j.update(REPO, 5, { seenBefore: true })).toThrow('damaged')
    expect(j.history(REPO, 6)).toEqual(emptyHistory())
  })
  test.each(Object.keys(FULL))('without its field %s is damaged', (field) => {
    const j = journal()
    j.update(REPO, 5, FULL)
    tamper('UPDATE pr_history SET history = json_remove(history, ?)', `$.${field}`)
    expect(() => j.history(REPO, 5)).toThrow(field)
  })
})

describe('events', () => {
  test('come back as they were given, with a rising ID', () => {
    const j = journal()
    const stored = [event(), event({ pr: null, actionId: 'x', data: { a: [1, 'b', null] } })].map(j.append)
    expect(stored.map((e) => e.id)).toEqual([1, 2])
    expect(reopened(j).since(0)).toEqual(stored)
  })
  test('sets and maps in the data are kept as lists', () => {
    const data = { a: new Set([1]), b: new Map([['k', new Set(['v'])]]), c: undefined }
    expect(journal().append(event({ data })).data).toEqual({ a: [1], b: [['k', ['v']]] })
    expect(journal().append(event({ data: undefined })).data).toBeNull()
  })
  test('the timeline has one PR only', () => {
    const j = journal()
    ;[event(), event({ pr: 6 }), event({ repo: 'b/app' }), event({ type: 'last' })].forEach((e) => j.append(e))
    expect(j.timeline(REPO, 5).map((e) => e.type)).toEqual(['pr.seen', 'last'])
  })
  test('since takes a time, included, and types', () => {
    const j = journal()
    ;[1, 2, 3].forEach((at) => j.append(event({ at, type: `t${at}` })))
    const types = (events: readonly JournalEvent[]) => events.map((e) => e.type)
    expect(types(j.since(2))).toEqual(['t2', 't3'])
    expect(types(j.since(1, ['t3', 't1', "'"]))).toEqual(['t1', 't3'])
    expect(j.since(1, [])).toEqual([])
  })
  test.each([
    ['UPDATE events SET data = ?', 'no JSON'],
    ['UPDATE events SET pr = ?', -1],
  ])('a damaged one is an error: %s', (sql, value) => {
    const j = journal()
    j.append(event())
    tamper(sql, value)
    expect(() => j.since(0)).toThrow('Event 1 in the journal is damaged')
  })
})

describe('redaction', () => {
  const text = `see ${SECRET}!`
  const clean = 'see [redacted]!'
  test('covers every text that append, intend and complete store', () => {
    const j = journal()
    const stored = j.append(event({ type: text, reason: text, data: { [text]: [text, { deep: text }], m: new Map([[text, text]]) } }))
    expect(stored).toMatchObject({ type: clean, reason: clean, data: { [clean]: [clean, { deep: clean }], m: [[clean, clean]] } })
    j.intend(merge({ reason: text, data: text }))
    j.complete('merge-1', { ok: true, detail: text, data: [text] })
    expect(j.since(0).slice(1).map((e) => [e.reason, e.data])).toEqual([[clean, clean], [clean, [clean]]])
    j.close()
    for (const name of readdirSync(folder)) expect(readFileSync(join(folder, name), 'latin1')).not.toContain(SECRET)
  })
  test('covers every free text in the history', () => {
    const j = journal()
    const free = (t: string): Partial<PrHistory> => ({
      readings: FULL.readings.map((r) => ({ ...r, quote: t })),
      results: new Map([['r1', { kind: 'diagnose_ci', output: { [t]: [t, { deep: t }, 1, null] } }]]),
      refreshed: { headSha: 'h', baseSha: 'b', status: 'stopped', detail: t, retryAt: null, stopped: null },
      work: {
        id: 'w1', problem: 'p', job: 'refactor', headSha: 'h', state: 'returned', needsAnswer: true, output: t,
        then: { kind: 'change', problem: 'p', tier: 'mid', input: [t], vendor: 'any', attempt: 1 },
      },
      hardCalls: FULL.hardCalls.map((c) => ({
        ...c,
        facts: t,
        rounds: c.rounds.map((r) => ({
          ...r, choice: t, reason: t, alternatives: [t], verdict: { agrees: false, reason: t },
        })),
      })),
      questions: FULL.questions.map((q) => ({
        ...q, text: t, proposal: t, answer: { choice: 'instead', text: t, scope: 'once', mode: null },
      })),
    })
    j.update(REPO, 5, { ...FULL, ...free(text) })
    expect(j.history(REPO, 5)).toEqual({ ...FULL, ...free(clean) })
    j.close()
    for (const name of readdirSync(folder)) expect(readFileSync(join(folder, name), 'latin1')).not.toContain(SECRET)
  })
})

describe('an ID that holds a secret is refused, not changed:', () => {
  const id = `x:${SECRET}`
  const refused = (f: () => unknown) => {
    expect(f).toThrow('GitHub token')
    expect(f).not.toThrow(SECRET)
  }
  const [reading] = FULL.readings
  const [call] = FULL.hardCalls
  const [question] = FULL.questions
  if (!reading || !call || !question || !FULL.last || !FULL.workspace || !FULL.refreshed || !FULL.work?.then)
    throw new Error('FULL is not full')
  const patches: readonly (readonly [string, Partial<PrHistory>])[] = [
    ['last.signature', { last: { ...FULL.last, signature: id } }],
    ['last.headSha', { last: { ...FULL.last, headSha: id } }],
    ['last.baseBranch', { last: { ...FULL.last, baseBranch: id } }],
    ['headSeen.sha', { headSeen: { sha: id, at: NOW } }],
    ['baseSeen.branch', { baseSeen: { branch: id, isRefreshed: false } }],
    ['judgedHead.sha', { judgedHead: { sha: id, patchId: null } }],
    ['judgedHead.patchId', { judgedHead: { sha: 'h', patchId: id } }],
    ['readings.commentId', { readings: [{ ...reading, commentId: id }] }],
    ['readings.version', { readings: [{ ...reading, version: id }] }],
    ['readings.settles', { readings: [{ ...reading, settles: [id] }] }],
    ['ours', { ours: new Set([id]) }],
    ['a key of handled', { handled: new Map([[id, 'v']]) }],
    ['a version in handled', { handled: new Map([['c', id]]) }],
    ['a key of settledByProgram', { settledByProgram: new Map([[id, 'v']]) }],
    ['a version in settledByProgram', { settledByProgram: new Map([['c', id]]) }],
    ['resolvedOnce', { resolvedOnce: new Set([id]) }],
    ['lastDisarmId', { lastDisarmId: id }],
    ['ourPushes', { ourPushes: new Set([id]) }],
    ['a key of attempts', { attempts: new Map([[id, 1]]) }],
    ['a key of results', { results: new Map([[id, { kind: 'change', output: null }]]) }],
    ['runningJob', { runningJob: { kind: 'change', jobId: id } }],
    ['workspace.path', { workspace: { ...FULL.workspace, path: id } }],
    ['workspace.headSha', { workspace: { ...FULL.workspace, headSha: id } }],
    ['workspace.baseBranch', { workspace: { ...FULL.workspace, baseBranch: id } }],
    ['workspace.gitFile', { workspace: { ...FULL.workspace, gitFile: id } }],
    ['a name in workspace.gitLinks', { workspace: { ...FULL.workspace, gitLinks: new Map([[id, 'd']]) } }],
    ['a digest in workspace.gitState', { workspace: { ...FULL.workspace, gitState: new Map([['HEAD', id]]) } }],
    ['refreshed.stopped.at', { refreshed: { ...FULL.refreshed, stopped: { at: id, onto: 'b', files: [] } } }],
    ['refreshed.headSha', { refreshed: { ...FULL.refreshed, headSha: id } }],
    ['refreshed.baseSha', { refreshed: { ...FULL.refreshed, baseSha: id } }],
    ['work.id', { work: { ...FULL.work, id } }],
    ['work.problem', { work: { ...FULL.work, problem: id } }],
    ['work.headSha', { work: { ...FULL.work, headSha: id } }],
    ['work.then.problem', { work: { ...FULL.work, then: { ...FULL.work.then, problem: id } } }],
    ['hardCalls.id', { hardCalls: [{ ...call, id }] }],
    ['hardCalls.subject', { hardCalls: [{ ...call, subject: id }] }],
    ['hardCalls.problem', { hardCalls: [{ ...call, problem: id }] }],
    ['questions.id', { questions: [{ ...question, id }] }],
    ['questions.subject', { questions: [{ ...question, subject: id }] }],
    ['questions.problem', { questions: [{ ...question, problem: id }] }],
    ['questions.patchId', { questions: [{ ...question, patchId: id }] }],
    ['questions.headSha', { questions: [{ ...question, headSha: id }] }],
  ]
  test.each(patches)('update, %s', (_, patch) => {
    const j = journal()
    j.update(REPO, 5, FULL)
    refused(() => j.update(REPO, 5, patch))
    expect(j.history(REPO, 5)).toEqual(FULL)
  })
  test('append, intend and update, with their repo and action ID', () => {
    const j = journal()
    refused(() => j.append(event({ repo: id })))
    refused(() => j.append(event({ actionId: id })))
    refused(() => j.intend(merge({ id })))
    refused(() => j.intend(merge({ repo: id })))
    refused(() => j.update(id, 5, { seenBefore: true }))
    expect(j.since(0)).toEqual([])
    expect(j.unfinished()).toEqual([])
    expect(j.history(id, 5)).toEqual(emptyHistory())
  })
})

describe('a transaction', () => {
  const change = (j: Journal) => {
    j.append(event())
    j.intend(merge())
    j.update(REPO, 5, { seenBefore: true })
    j.addSpend(REPO, '2026-12-30', 1, false)
  }
  test('gives back the result and keeps everything', () => {
    const j = journal()
    expect(j.transaction(() => (change(j), 7))).toBe(7)
    const after = reopened(j)
    expect(after.since(0)).toHaveLength(2)
    expect(after.history(REPO, 5).seenBefore).toBe(true)
  })
  test('undoes everything when it throws', () => {
    const j = journal()
    const seen = vi.fn()
    j.onEvent(seen)
    expect(() => j.transaction(() => { change(j); throw new Error('stop') })).toThrow('stop')
    expect(j.since(0)).toEqual([])
    expect(j.history(REPO, 5)).toEqual(emptyHistory())
    expect(j.spend(REPO, '2026-12-30').usd).toBe(0)
    expect(j.intend(merge())).toBe('new')
    expect(seen).toHaveBeenCalledTimes(1)
  })
  test('inside another one undoes only its own part', () => {
    const j = journal()
    const seen: string[] = []
    j.onEvent((e) => seen.push(e.type))
    j.transaction(() => {
      j.append(event({ type: 'one' }))
      expect(() => j.transaction(() => { change(j); throw new Error('stop') })).toThrow('stop')
      j.append(event({ type: 'two' }))
    })
    expect(j.since(0).map((e) => e.type)).toEqual(['one', 'two'])
    expect(seen).toEqual(['one', 'two'])
    expect(j.history(REPO, 5)).toEqual(emptyHistory())
  })
  test('refuses work that goes on later', () => {
    const j = journal()
    expect(() => j.transaction(async () => change(j))).toThrow('synchronous')
    expect(j.since(0)).toEqual([])
  })
})

describe('listeners', () => {
  test('hear of each event after the commit, in order, until they leave', () => {
    const j = journal()
    const heard: (readonly [string, number])[] = []
    const leave = j.onEvent((e) => heard.push([e.type, j.since(0).length]))
    j.transaction(() => {
      j.append(event({ type: 'one' }))
      j.append(event({ type: 'two' }))
      expect(heard).toEqual([])
    })
    leave()
    j.append(event({ type: 'three' }))
    expect(heard).toEqual([['one', 2], ['two', 2]])
  })
  test('keep the order when one of them appends', () => {
    const j = journal()
    const heard: string[] = []
    j.onEvent((e) => { if (e.type === 'one') j.append(event({ type: 'two' })) })
    j.onEvent((e) => heard.push(e.type))
    j.append(event({ type: 'one' }))
    expect(heard).toEqual(['one', 'two'])
  })
  test('that throw do not disturb the journal or the others', () => {
    const warn = vi.spyOn(process, 'emitWarning').mockReturnValue()
    const j = journal()
    const heard = vi.fn()
    j.onEvent(() => { throw new Error('broken listener') })
    j.onEvent(heard)
    expect(j.append(event()).id).toBe(1)
    expect(heard).toHaveBeenCalledTimes(1)
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('broken listener'))
    warn.mockRestore()
  })
})

describe('spending', () => {
  test('adds up per repo and day, and one estimate makes the sum an estimate', () => {
    const j = journal()
    expect(j.spend(REPO, '2026-12-30')).toEqual({ usd: 0, estimated: false })
    j.addSpend(REPO, '2026-12-30', 1.5, false)
    j.addSpend(REPO, '2026-12-30', 0.25, true)
    j.addSpend(REPO, '2026-12-30', 1, false)
    j.addSpend(REPO, '2026-12-31', 9, false)
    j.addSpend('b/app', '2026-12-30', 9, false)
    expect(reopened(j).spend(REPO, '2026-12-30')).toEqual({ usd: 2.75, estimated: true })
  })
  test.each([-1, Number.NaN, Number.POSITIVE_INFINITY])('refuses %s', (usd) => {
    const j = journal()
    j.addSpend(REPO, 'd', 5, false)
    expect(() => j.addSpend(REPO, 'd', usd, false)).toThrow('amount')
    expect(j.spend(REPO, 'd').usd).toBe(5)
  })
  test('refuses a repo name that holds a secret', () => {
    const j = journal()
    expect(() => j.addSpend(`a/${SECRET}`, 'd', 1, false)).toThrow(/repo cannot be stored.*GitHub token/)
    expect(j.spend(`a/${SECRET}`, 'd').usd).toBe(0)
  })
})

test('PRs that were open when last seen, or still have a worktree, are unsettled', () => {
  const j = journal()
  const see = (pr: number, type: string, repo = REPO) => j.append(event({ pr, type, repo }))
  see(1, 'pr.seen')
  see(2, 'pr.seen'); see(2, 'pr.merged')
  see(3, 'pr.seen'); see(3, 'pr.closed'); see(3, 'pr.seen'); see(3, 'pr.decided')
  see(4, 'pr.seen'); see(4, 'pr.merged')
  see(9, 'pr.seen', 'b/other')
  j.update(REPO, 4, { workspace: FULL.workspace })
  j.update(REPO, 6, { work: FULL.work })
  j.update(REPO, 7, { seenBefore: true })
  j.update(REPO, 8, {})
  tamper("UPDATE pr_history SET history = 'x' WHERE pr = 8")
  expect(reopened(j).unsettledPrs(REPO)).toEqual([1, 3, 4, 6])
})
