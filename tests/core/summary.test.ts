import { describe, expect, test } from 'vitest'
import type { JournalEvent } from '../../src/core/history.js'
import type { OpenProblem, PrLine, RepoStatus, StatusView } from '../../src/core/status.js'
import { localDay, summarize as summarizeIn, summaryDue } from '../../src/core/summary.js'

const LA = 'America/Los_Angeles'
const summarize = (events: readonly JournalEvent[], view: StatusView) => summarizeIn(events, view, LA)
const HOUR = 60 * 60_000
let id = 0
const event = (type: string, over: Partial<JournalEvent> = {}): JournalEvent =>
  ({ id: ++id, at: 0, repo: 'a/app', pr: 7, type, actionId: null, reason: 'r', data: null, ...over })
const pr = (over: Partial<PrLine> = {}): PrLine => ({ pr: 7, title: 't', line: 'green', stuck: null, neverRead: false, ...over })
const repo = (prs: readonly PrLine[], over: Partial<RepoStatus> = {}): RepoStatus =>
  ({ repo: 'a/app', mode: 'act', paused: false, quietSince: null, problem: null, problemKind: null, checkedAt: null, neverRead: false, working: 0, needYou: 0, prs, ...over })
const status = (repos: readonly RepoStatus[] = [], today: Partial<StatusView['today']> = {}): StatusView =>
  ({ repos, problems: [], agents: null, today: { merged: 0, hardCalls: 0, questions: 0, usd: 0, estimated: false, ...today } })

describe('the summary', () => {
  test('names the repos that could not be read, also when there is nothing else to report', () => {
    const repos = [repo([], { neverRead: true }), repo([], { repo: 'b/lib' }), repo([], { repo: 'c/web', neverRead: true })]
    expect(summarize([], status(repos))).toEqual({ title: 'Daily summary', body: 'Could not be read: a/app, c/web.' })
  })
  test('names the PRs that could not be read, but not those of a repo that it names already', () => {
    const prs = [pr({ neverRead: true }), pr({ pr: 8 })]
    expect(summarize([], status([repo(prs), repo(prs, { repo: 'b/lib', neverRead: true })])))
      .toEqual({ title: 'Daily summary', body: 'Could not be read: a/app#7, b/lib.' })
  })
  test('lists what others asked for, because nobody works on it', () =>
    expect(summarize([event('request.noted', { reason: 'sam asked for a change' })], status())?.body)
      .toBe('Asked for by others, and left to you: a/app#7: sam asked for a change.'))
  test('lists the seven things of the design', () => {
    const events = [
      event('pr.merged'),
      event('pr.merged', { repo: 'b/lib', pr: 3 }),
      event('hard_call.decided', { pr: 8, reason: 'keep both\nsides' }),
      event('note_scope.done', { pr: 9 }),
      event('default_branch.red', { pr: null, reason: 'main fails: test' }),
    ]
    const prs = [
      pr({ pr: 10, line: 'blocked: no checks have started', stuck: 'blocked' }),
      pr({ pr: 11, line: 'green, waits for a review by sam', stuck: 'person' }),
      pr({ pr: 12, line: 'checks run' }),
    ]
    expect(summarize(events, status([repo(prs)], { usd: 4.2, estimated: true }))).toEqual({
      title: 'Daily summary: 2 merged, 1 blocked, 1 waiting for a person',
      body: [
        'Merged: a/app#7, b/lib#3.',
        'Hard calls decided: a/app#8: keep both sides.',
        'Refactored more than the PR was about: a/app#9.',
        'Blocked: a/app#10: no checks have started.',
        'Waiting for a person: a/app#11: green, waits for a review by sam.',
        'The default branch fails: a/app: main fails: test.',
        'Spent on agents: about $4.20 (an estimate).',
        'To see why, run: babysit why a/app#10',
      ].join('\n'),
    })
  })
  describe('while something is wrong for longer', () => {
    const since = Date.parse('2026-12-28T02:00Z')
    const problem = (over: Partial<OpenProblem> = {}): OpenProblem => ({ repo: '', pr: null, reason: 'the agent claude cannot be used: no\nlogin.', since, ...over })
    const withProblems = (problems: readonly OpenProblem[], repos: readonly RepoStatus[] = []) => summarize([], { ...status(repos), problems })
    test('says so first, each day, also when there is nothing else to report', () =>
      expect(withProblems([problem(), problem({ repo: 'a/app', reason: 'The clone /x is not there' })])).toEqual({
        title: 'Daily summary: 2 problems',
        body: [
          'babysit cannot work: the agent claude cannot be used: no login (since 2026-12-27); a/app: The clone /x is not there (since 2026-12-27).',
          'To see how to repair it, run: babysit doctor',
        ].join('\n'),
      }))
    test('says it once for a PR that is blocked by it', () => {
      const ofPr = [problem({ repo: 'a/app', pr: 7, reason: 'odd' }), problem({ repo: 'a/app', pr: 8, reason: 'a job may still run' })]
      const { title, body } = withProblems(ofPr, [repo([pr({ line: 'cannot be handled: odd', stuck: 'blocked' })])]) ?? { title: '', body: '' }
      expect(title).toBe('Daily summary: 1 problem, 1 blocked')
      expect(body).toContain('babysit cannot work: a/app#8: a job may still run (since 2026-12-27).')
      expect(body.match(/odd/g)).toHaveLength(1)
    })
  })
  test('of a day with nothing to report is null', () => {
    expect(summarize([], status())).toBeNull()
    expect(summarize([event('pr.seen'), event('refresh.done')], status([repo([pr()])]))).toBeNull()
  })
  test.each<[string, readonly JournalEvent[], StatusView, string]>([
    ['a merge', [event('pr.merged')], status(), 'Daily summary: 1 merged'],
    ['a hard call', [event('hard_call.decided')], status(), 'Daily summary'],
    ['spending', [], status([], { usd: 1 }), 'Daily summary'],
    ['a PR that waits', [], status([repo([pr({ stuck: 'person' })])]), 'Daily summary: 1 waiting for a person'],
  ])('is sent for %s alone', (_, events, view, title) => expect(summarize(events, view)?.title).toBe(title))
  test('names the repo when an event is of no PR', () =>
    expect(summarize([event('hard_call.decided', { pr: null })], status())?.body).toBe('Hard calls decided: a/app: r.'))
  test('gives reported money as it is', () =>
    expect(summarize([], status([], { usd: 1 }))?.body).toBe('Spent on agents: $1.00.'))
  test('names each repo whose default branch still fails, once and with the latest reason', () => {
    const red = (over: Partial<JournalEvent>) => event('default_branch.red', { pr: null, ...over })
    const events = [
      red({ reason: 'main fails: old' }), red({ reason: 'main fails: new' }),
      red({ repo: 'b/lib' }), event('default_branch.green', { repo: 'b/lib', pr: null }),
    ]
    expect(summarize(events, status())?.body).toBe('The default branch fails: a/app: main fails: new.')
  })
})

describe('the day', () => {
  // The clocks go forward on 8 March 2026 and back on 1 November 2026.
  test.each([
    ['usual', '2026-12-30T08:00Z', 24, '2026-12-30'],
    ['short', '2026-03-08T08:00Z', 23, '2026-03-08'],
    ['long', '2026-11-01T07:00Z', 25, '2026-11-01'],
  ])('is one spending day when it is %s', (_, midnight, hours, day) => {
    const start = Date.parse(midnight)
    const all = Array.from({ length: hours }, (__, i) => localDay(start + i * HOUR, LA))
    expect(new Set(all)).toEqual(new Set([day]))
    expect(localDay(start - 1, LA)).not.toBe(day)
    expect(localDay(start + hours * HOUR, LA)).not.toBe(day)
  })
  test('follows the zone', () => {
    const now = Date.parse('2026-12-31T02:00Z')
    expect([localDay(now, LA), localDay(now, 'Asia/Tokyo')]).toEqual(['2026-12-30', '2026-12-31'])
  })
})

describe('the time of the summary', () => {
  const due = (at: string, last: string | null, time = '09:00') => summaryDue(Date.parse(at), time, last, LA)
  test('comes at 09:00 local time, and once a day', () => {
    expect(due('2026-12-30T16:59Z', '2026-12-29')).toBe(false)
    expect(due('2026-12-30T17:00Z', '2026-12-29')).toBe(true)
    expect(due('2026-12-30T21:00Z', '2026-12-29')).toBe(true)
    expect(due('2026-12-30T17:01Z', '2026-12-30')).toBe(false)
    expect(due('2026-12-30T17:00Z', null)).toBe(true)
  })
  test('is right just after midnight', () => {
    expect(due('2026-12-30T08:00Z', '2026-12-29')).toBe(false)
    expect(due('2026-12-30T08:00Z', '2026-12-29', '00:00')).toBe(true)
  })
  test('does not come again after a trip to the west', () =>
    expect(due('2026-12-30T20:00Z', '2026-12-31')).toBe(false))
  test.each([['2026-03-08', '02:30'], ['2026-11-01', '01:30'], ['2026-03-08', '09:00'], ['2026-11-01', '09:00']])(
    'comes once on %s at %s, when the clocks change', (day, time) => {
      const start = Date.parse(`${day}T07:00Z`)
      let last = ''
      let sent = 0
      for (let now = start; now < start + 26 * HOUR; now += 60_000)
        if (localDay(now, LA) === day && summaryDue(now, time, last, LA)) [last, sent] = [day, sent + 1]
      expect(sent).toBe(1)
    })
})
