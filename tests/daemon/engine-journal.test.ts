// What the engine does while its journal fails.
import { describe, expect, test } from 'vitest'
import type { Journal } from '../../src/journal/journal.js'
import { aWorld, APP, factsOf, movedTo, unread, type World } from '../fakes/engine.js'
import { MINUTE, NOW } from '../fakes/facts.js'

// Fails in the named methods while `isBroken` says so.
const breaking = (w: World, names: readonly string[], isBroken: () => boolean): Journal =>
  new Proxy(w.journal, {
    get: (target, name) =>
      isBroken() && names.includes(String(name)) ? () => { throw new Error('the disk is full') } : Reflect.get(target, name),
  })

describe('a journal that fails', () => {
  test('to write stops no check for good', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    let isBroken = true
    const e = await w.start({ journal: breaking(w, ['append'], () => isBroken) })
    await w.time.pass(30 * MINUTE)
    expect(w.fake.effects()).toEqual([])
    expect(e.status().repos[0]?.prs[0]?.line).toContain('the disk is full')
    isBroken = false
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test.each(['unsettledPrs', 'since'])('when a repo is first watched is shown, and tried again: %s', async (method) => {
    const w = aWorld()
    w.fake.addPr(APP)
    let isBroken = true
    const e = await w.start({ journal: breaking(w, [method], () => isBroken) })
    await w.time.pass(5 * MINUTE)
    expect(w.fake.effects()).toEqual([])
    isBroken = false
    expect(e.status().repos[0]?.problem).toContain('the disk is full')
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(e.status().repos[0]?.problem).toBeNull()
  })
  test('when a new loop takes over is shown, and tried again', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    // Its pass is recorded after the change, so the new loop has to forget it.
    w.fake.answerNext(new Error('timed out'))
    let release = () => {}
    w.fake.beforeCall(async ({ method }) => {
      if (method === 'act') await new Promise<void>((resolve) => { release = resolve })
    })
    let isBroken = false
    const e = await w.start({ journal: breaking(w, ['unsettledPrs'], () => isBroken) })
    w.config.saveRepos([w.watched(APP, { path: movedTo(w) })])
    isBroken = true
    w.fake.beforeCall(() => {})
    release()
    await w.time.pass(MINUTE)
    expect(e.status().repos[0]?.problem).toContain('the disk is full')
    isBroken = false
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test.each(['unsettledPrs', 'update'])('when a setting changes does not lose that change: %s', async (method) => {
    const w = aWorld('', [APP], true)
    w.fake.addPr(APP, unread)
    let isBroken = false
    await w.start({ journal: breaking(w, [method], () => isBroken) })
    await w.time.pass(5 * MINUTE)
    expect(factsOf(w)).toBe(1)
    isBroken = true
    w.writeConfig('[repo."a/app"]\nmerge = "never"\n')
    await w.time.pass(5000)
    isBroken = false
    await w.time.pass(5 * MINUTE)
    expect(factsOf(w)).toBeGreaterThan(1)
  })
  test('when the repo gets new rules of its own does not lose that change', async () => {
    const w = aWorld()
    w.fake.addPr(APP, unread)
    let isBroken = false
    const e = await w.start({ journal: breaking(w, ['unsettledPrs'], () => isBroken) })
    await w.time.pass(5 * MINUTE)
    expect(factsOf(w)).toBe(1)
    // The disk fails at the very moment when the new rules are known.
    w.fake.putFile(APP, 'merge = "never"\n')
    w.fake.beforeCall(({ method }) => { isBroken = method === 'readFile' })
    await w.time.pass(MINUTE)
    expect(e.status().repos[0]?.problem).toContain('the disk is full')
    w.fake.beforeCall(() => {})
    isBroken = false
    await w.time.pass(5 * MINUTE)
    expect(factsOf(w)).toBeGreaterThan(1)
  })
  test('at the end of a PR notes neither the end nor how its last action ended, and then both', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { state: 'merged' })
    w.journal.append({ at: NOW, repo: APP, pr: 7, type: 'pr.seen', actionId: null, reason: 'r', data: null })
    w.journal.intend({ id: 'merge-1', repo: APP, pr: 7, type: 'merge', reason: 'r', data: null })
    let isBroken = true
    await w.start({ journal: breaking(w, ['complete'], () => isBroken) })
    expect(w.types()).toEqual(['pr.seen', 'merge', 'repo.problem'])
    isBroken = false
    await w.time.pass(MINUTE)
    expect(w.types().slice(3)).toEqual(['pr.merged', 'merge.done'])
    expect(w.journal.unfinished()).toEqual([])
  })
})
