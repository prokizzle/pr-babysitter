// Checks of a repo that fail or end early: what the owner hears of them, and when the next one comes.
import { rmSync } from 'node:fs'
import { describe, expect, test } from 'vitest'
import { PluginError } from '../../src/daemon/plugin-host.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { MINUTE, NOW } from '../fakes/facts.js'

const HOUR = 60 * MINUTE

const REPOS = [APP, 'b/other', 'c/third']
const problems = (w: World) => w.journal.since(0, ['repo.problem', 'program.problem']).map((e) => `${e.type} ${e.repo}`)
const overviews = (w: World) => w.fake.calls('overview').length
const failing = (w: World, error: () => Error | null) =>
  w.fake.beforeCall(({ method }) => {
    const found = method === 'overview' ? error() : null
    if (found !== null) throw found
  })
const usedUp = (resetsAt: number) => new PluginError('failed', 'github: error: API rate limit already exceeded (rate_limit)', resetsAt)

describe('a rate limit that other programs used up', () => {
  test('is waited for until its reset, and is nothing to tell of, however often it comes', async () => {
    const w = aWorld('', REPOS)
    for (const repo of REPOS) w.fake.addPr(repo)
    let resetsAt = 0
    failing(w, () => (w.time.clock.now() < resetsAt ? usedUp(resetsAt) : null))
    for (let round = 0; round < 3; round += 1) {
      resetsAt = NOW + round * HOUR + 40 * MINUTE
      if (round > 0) await w.time.pass(20 * MINUTE)
      const e = round === 0 ? await w.start() : null
      const before = overviews(w)
      if (e !== null) {
        expect(e.status().repos[0]).toMatchObject({ problemKind: 'rate_limit', problem: expect.stringContaining('rate limit') })
        await w.time.pass(39 * MINUTE)
        expect(overviews(w)).toBe(before)
        await w.time.pass(MINUTE)
        expect(w.fake.effects()).toHaveLength(3)
        expect(e.status().repos[0]).toMatchObject({ problemKind: null, checkedAt: NOW + 40 * MINUTE })
      } else await w.time.pass(40 * MINUTE)
    }
    expect(problems(w)).toEqual([])
  })
  test('does not count as a failure of the forge', async () => {
    const w = aWorld()
    let minute = 0
    failing(w, () => { minute += 1; return minute % 2 === 0 ? usedUp(w.time.clock.now() + MINUTE) : new Error('no answer') })
    await w.start()
    await w.time.pass(8 * MINUTE)
    expect(problems(w)).toEqual([])
  })
  test('that says to wait until a time in the past is asked again after a minute, not at once', async () => {
    const w = aWorld()
    failing(w, () => usedUp(NOW - 1))
    await w.start()
    await w.time.pass(3 * MINUTE)
    expect(overviews(w)).toBe(4)
  })
})

describe('a forge that gives no answer', () => {
  const noNetwork = (w: World) => w.fake.setDown(true)
  test('is told of after a quarter of an hour, and not before', async () => {
    const w = aWorld()
    noNetwork(w)
    const e = await w.start()
    // More failures do not make it a longer time.
    for (let i = 0; i < 14; i += 1) { await w.time.pass(MINUTE); await e.checkNow() }
    expect(problems(w)).toEqual([])
    await w.time.pass(MINUTE)
    await e.checkNow()
    expect(problems(w)).toEqual(['program.problem '])
  })
  test('is nothing to tell of while a Mac without a network wakes only for moments', async () => {
    const w = aWorld()
    await w.start()
    noNetwork(w)
    for (let i = 0; i < 12; i += 1) {
      w.time.jump(HOUR)
      await w.time.pass(35_000)
    }
    expect(problems(w)).toEqual([])
    await w.time.pass(20 * MINUTE)
    expect(problems(w)).toEqual(['program.problem '])
  })
  test('is nothing to tell of when a check fails right after a long sleep', async () => {
    const w = aWorld()
    noNetwork(w)
    await w.start()
    await w.time.pass(14 * MINUTE)
    // The next check comes before anybody else notices the sleep.
    w.time.set(NOW + 8 * HOUR)
    await w.time.pass(0)
    expect(overviews(w)).toBeGreaterThanOrEqual(5)
    expect(problems(w)).toEqual([])
  })
})

// `doctor` reads it as "all is well until then".
describe('a check that ended early', () => {
  const after = async (happens: (w: World) => unknown) => {
    const w = aWorld()
    const e = await w.start()
    expect(e.status().repos[0]?.checkedAt).toBe(NOW)
    happens(w)
    await w.time.pass(5 * MINUTE)
    return e.status().repos[0]?.checkedAt
  }
  test.each<[string, (w: World) => unknown]>([
    ['its clone was gone', (w) => rmSync(w.watched(APP).path, { recursive: true })],
    ['the forge gave no answer', (w) => w.fake.beforeCall(() => { throw new Error('no answer') })],
  ])('because %s does not count as one', async (_, happens) => expect(await after(happens)).toBe(NOW))
  // Nothing is wrong when it goes on, so nobody may take the long gap for a program that hangs.
  test.each<[string, (w: World) => unknown]>([
    ['the rate limit was nearly used up', (w) => w.fake.setRate({ remaining: 1, limit: 5000, resetsAt: NOW + 10 * HOUR })],
    ['the rate limit was used up', (w) => failing(w, () => usedUp(NOW + 10 * HOUR))],
    ['it was paused', (w) => w.config.saveRepos([w.watched(APP, { paused: true })])],
  ])('because %s makes the one before it no longer count', async (_, happens) => expect(await after(happens)).toBeNull())
})
