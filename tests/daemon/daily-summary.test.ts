// Review Focus 5: the Mac sleeps past 09:00, the clocks change, and the program restarts.
import { describe, expect, test } from 'vitest'
import type { StatusView } from '../../src/core/status.js'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import type { Journal } from '../../src/journal/journal.js'
import { testClock } from '../fakes/clock.js'
import { event, journal } from '../fakes/journal.js'

const LA = 'America/Los_Angeles'
const MINUTE = 60_000
const HOUR = 60 * MINUTE

const world = (at: string, firstCheck = async () => {}) => {
  const log: Journal = journal()
  const time = testClock(Date.parse(at))
  let logged: readonly string[] = []
  let checks = 0
  let check: () => Promise<void> = firstCheck
  const config = {
    current: () => ({ repos: [{ repo: 'a/app' }], owner: { global: { summaryAt: '09:00' } } }),
  } as unknown as Parameters<typeof startSummaries>[0]['config']
  let status: StatusView = { repos: [], problems: [], agents: null, today: { merged: 9, hardCalls: 0, questions: 0, usd: 99, estimated: false } }
  const begin = () => startSummaries({
    journal: log, config, clock: time.clock, zone: LA,
    log: (line) => { logged = [...logged, line] },
    engine: { status: () => status, checkNow: () => { checks += 1; return check() }, checkAgents: async () => {} },
  })
  let running = begin()
  return {
    time, log,
    logged: () => logged,
    checks: () => checks,
    onCheck: (f: typeof check) => { check = f },
    setStatus: (next: StatusView) => { status = next },
    merged: (pr = 5) => log.append(event({ at: time.clock.now(), type: 'pr.merged', pr })),
    sent: () => log.since(0, ['summary.ready']),
    empty: () => log.since(0, ['summary.empty']),
    stop: () => running.stop(),
    restart: async () => { await running.stop(); running = begin(); await time.pass(0) },
  }
}

const statusOf = (neverRead: boolean): StatusView => ({
  repos: [{
    repo: 'a/app', mode: 'act', paused: false, quietSince: null, problem: null, problemKind: null, checkedAt: null, neverRead, working: 0, needYou: 0,
    prs: neverRead ? [] : [{ pr: 7, title: 't', line: 'waits for a review', stuck: 'person', neverRead: false }],
  }],
  problems: [], agents: null,
  today: { merged: 0, hardCalls: 0, questions: 0, usd: 0, estimated: false },
})

describe('while a repo was never read', () => {
  test('the summary waits, and is sent within a minute after it was read', async () => {
    const w = world('2026-12-30T17:00Z')
    w.setStatus(statusOf(true))
    await w.time.pass(30 * MINUTE)
    expect(w.log.since(0, ['summary.ready', 'summary.empty'])).toEqual([])
    // The repo looks again by itself, after its own gaps.
    expect(w.checks()).toBe(1)
    w.setStatus(statusOf(false))
    await w.time.pass(MINUTE)
    expect(w.sent()).toMatchObject([{ data: { day: '2026-12-30', body: 'Waiting for a person: a/app#7: waits for a review.' } }])
    await w.time.pass(5 * HOUR)
    expect(w.sent()).toHaveLength(1)
  })
  test('the summary waits for an hour in which the Mac is awake, and then names the repo', async () => {
    const w = world('2026-12-30T17:00Z')
    w.setStatus(statusOf(true))
    await w.time.pass(10 * MINUTE)
    w.time.jump(3 * HOUR)
    await w.time.pass(45 * MINUTE)
    expect(w.sent()).toEqual([])
    await w.time.pass(10 * MINUTE)
    expect(w.sent()).toMatchObject([{ data: { body: 'Could not be read: a/app.' } }])
    expect(w.checks()).toBe(2)
  })
  test('the summary waits for it only once since the start, and names it each day', async () => {
    const w = world('2026-12-30T17:00Z')
    w.setStatus(statusOf(true))
    await w.time.pass(62 * MINUTE)
    expect(w.sent()).toHaveLength(1)
    await w.time.pass(23 * HOUR)
    expect(w.sent()).toMatchObject([{}, { data: { day: '2026-12-31', body: 'Could not be read: a/app.' } }])
    expect(w.sent()[1]?.at).toBeLessThan(Date.parse('2026-12-31T17:03Z'))
    await w.restart()
    await w.time.pass(25 * HOUR)
    expect(w.sent()).toHaveLength(3)
    expect(w.sent()[2]?.at).toBeGreaterThan(Date.parse('2027-01-01T17:55Z'))
  })
  test('the summary still waits for another one that was added later', async () => {
    const w = world('2026-12-30T17:00Z')
    w.setStatus(statusOf(true))
    await w.time.pass(62 * MINUTE)
    const [old] = statusOf(true).repos
    if (old === undefined) throw new Error('no repo')
    w.setStatus({ ...statusOf(true), repos: [old, { ...old, repo: 'b/new' }] })
    await w.time.pass(23 * HOUR + 30 * MINUTE)
    expect(w.sent()).toHaveLength(1)
    await w.time.pass(HOUR)
    expect(w.sent()[1]).toMatchObject({ data: { body: 'Could not be read: a/app, b/new.' } })
  })
  test('the summary waits for a PR that was never read too, and then names it', async () => {
    const w = world('2026-12-30T17:00Z')
    const status = statusOf(false)
    const line = { pr: 8, title: 't', line: 'could not be read', stuck: null, neverRead: true }
    w.setStatus({ ...status, repos: status.repos.map((r) => ({ ...r, prs: [...r.prs, line] })) })
    await w.time.pass(50 * MINUTE)
    expect(w.sent()).toEqual([])
    await w.time.pass(15 * MINUTE)
    expect(w.sent()).toMatchObject([{ data: { body: 'Waiting for a person: a/app#7: waits for a review.\nCould not be read: a/app#8.' } }])
  })
  test('the summary that waits past midnight is still sent, for the day on which it was due', async () => {
    const w = world('2026-12-31T07:50Z')
    w.setStatus(statusOf(true))
    await w.time.pass(20 * MINUTE)
    w.setStatus(statusOf(false))
    await w.time.pass(MINUTE)
    expect(w.sent()).toMatchObject([{ data: { day: '2026-12-30' } }])
    await w.time.pass(10 * HOUR)
    expect(w.sent().map((e) => e.data)).toMatchObject([{ day: '2026-12-30' }, { day: '2026-12-31' }])
  })
})

describe('the daily summary', () => {
  test('is sent at 09:00 while awake, after a fresh look', async () => {
    const w = world('2026-12-30T16:00Z')
    w.merged()
    await w.time.pass(59 * MINUTE)
    expect(w.sent()).toEqual([])
    expect(w.checks()).toBe(0)
    await w.time.pass(2 * MINUTE)
    expect(w.sent()).toMatchObject([{ repo: '', pr: null, data: { day: '2026-12-30', body: 'Merged: a/app#5.' } }])
    expect(w.checks()).toBe(1)
    await w.time.pass(20 * HOUR)
    expect(w.sent()).toHaveLength(1)
  })
  test('is sent once at 13:00 by a Mac that slept from 08:00', async () => {
    const w = world('2026-12-30T16:00Z')
    w.merged()
    await w.time.pass(0)
    w.time.jump(5 * HOUR)
    await w.time.pass(MINUTE)
    expect(w.sent()).toHaveLength(1)
    await w.time.pass(10 * HOUR)
    expect(w.sent()).toHaveLength(1)
  })
  test('is not sent again by a restart at 09:01', async () => {
    const w = world('2026-12-30T17:00Z')
    w.merged()
    await w.time.pass(MINUTE)
    expect(w.sent()).toHaveLength(1)
    w.merged(6)
    await w.restart()
    await w.time.pass(HOUR)
    expect(w.sent()).toHaveLength(1)
  })
  test.each(['2026-03-08', '2026-11-01'])('is sent once on %s, when the clocks change', async (day) => {
    const w = world(`${day}T08:00Z`)
    w.merged()
    await w.time.pass(22 * HOUR)
    expect(w.sent()).toMatchObject([{ data: { day } }])
    expect(new Date(w.sent()[0]?.at ?? 0).toISOString()).toMatch(day === '2026-03-08' ? /T16:0/ : /T17:0/)
  })
  test('of an empty day is not sent, also not when something happens later that day', async () => {
    const w = world('2026-12-30T17:00Z')
    await w.time.pass(HOUR)
    expect(w.empty()).toHaveLength(1)
    w.merged()
    await w.time.pass(HOUR)
    expect(w.sent()).toEqual([])
    await w.time.pass(23 * HOUR)
    expect(w.sent()).toMatchObject([{ data: { day: '2026-12-31', body: 'Merged: a/app#5.' } }])
  })
  test('has each merge once, and the spending of the whole days since the last one', async () => {
    const w = world('2026-12-30T17:00Z')
    w.log.addSpend('a/app', '2026-12-28', 100, false)
    w.log.addSpend('a/app', '2026-12-29', 1.5, false)
    w.log.addSpend('a/app', '2026-12-30', 2, true)
    w.merged(5)
    await w.time.pass(MINUTE)
    expect(w.sent()[0]?.data).toMatchObject({ body: 'Merged: a/app#5.\nSpent on agents: $1.50.' })
    w.merged(6)
    // It sleeps for two days.
    w.log.addSpend('a/app', '2026-12-31', 4, false)
    w.time.jump(48 * HOUR)
    await w.time.pass(MINUTE)
    expect(w.sent()[1]?.data).toMatchObject({ body: 'Merged: a/app#6.\nSpent on agents: about $6.00 (an estimate).' })
  })
  test('names a default branch that has failed for days, but not one that is no longer watched', async () => {
    const w = world('2026-12-30T17:00Z')
    const red = (repo: string) =>
      w.log.append(event({ at: Date.parse('2026-12-20T00:00Z'), repo, pr: null, type: 'default_branch.red', reason: 'main fails: test' }))
    red('a/app')
    red('b/gone')
    await w.time.pass(MINUTE)
    expect(w.sent()[0]?.data).toMatchObject({ body: 'The default branch fails: a/app: main fails: test.' })
  })
  test('is tried again after an error, for the day on which it was due', async () => {
    const w = world('2026-12-31T07:59Z', async () => { throw new Error('The engine is not running') })
    w.merged()
    await w.time.pass(0)
    expect(w.logged()).toEqual([expect.stringContaining('not running')])
    w.onCheck(async () => { w.time.set(Date.parse('2026-12-31T08:05Z')) })
    await w.restart()
    expect(w.sent()).toMatchObject([{ data: { day: '2026-12-30' } }])
  })
  test('is not sent by a program that stops meanwhile', async () => {
    const w = world('2026-12-30T17:00Z')
    w.merged()
    let release = () => {}
    w.onCheck(() => new Promise((resolve) => { release = resolve }))
    await w.restart()
    const stopped = w.stop()
    release()
    await stopped
    expect(w.log.since(0, ['summary.ready', 'summary.empty'])).toHaveLength(0)
  })
})
