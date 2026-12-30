// What a repo costs in which nothing happens.
import { describe, expect, test } from 'vitest'
import { aWorld, APP, unread, type World } from '../fakes/engine.js'
import { MINUTE, read } from '../fakes/facts.js'

describe('a quiet repo', () => {
  const methods = (w: World) => new Set(w.fake.calls().map((c) => c.method))
  const quiet = async (isHeadKnown: boolean) => {
    const w = aWorld()
    w.fake.addPr(APP, unread)
    w.fake.addPr(APP, { number: 8, draft: true })
    if (!isHeadKnown) w.fake.setHealth(APP, null)
    await w.start()
    w.fake.forgetCalls()
    return w
  }
  test('costs one overview for each check, also over many hours', async () => {
    const w = await quiet(true)
    await w.time.pass(5 * 60 * MINUTE)
    expect(w.fake.calls().length).toBeGreaterThan(20)
    expect(methods(w)).toEqual(new Set(['overview']))
  })
  test('costs no more while the head of the default branch is not known, but for its file once an hour', async () => {
    const w = await quiet(false)
    await w.time.pass(50 * MINUTE)
    expect(methods(w)).toEqual(new Set(['overview']))
    await w.time.pass(4 * 60 * MINUTE)
    expect(methods(w)).toEqual(new Set(['overview', 'readFile']))
    expect(w.fake.calls('readFile').length).toBeLessThanOrEqual(5)
  })
  test('whose head is not known has its file read again before a PR gets a pass', async () => {
    const w = await quiet(false)
    w.fake.putFile(APP, 'merge = "never"')
    w.fake.setHealth(APP, null)
    w.fake.change(APP, 7, { comments: read([]) })
    await w.time.pass(MINUTE)
    expect(w.fake.calls().map((c) => c.method).slice(0, 2)).toEqual(['overview', 'readFile'])
    expect(w.fake.effects()).toEqual([])
  })
  test('gets a new profile when a PR needs a pass and the old one is over an hour old', async () => {
    const w = await quiet(true)
    await w.time.pass(2 * 60 * MINUTE)
    w.fake.change(APP, 7, {})
    await w.time.pass(15 * MINUTE)
    expect(w.fake.calls('profile')).toHaveLength(1)
  })
})
