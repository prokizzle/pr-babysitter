// PRs that are built on each other: the base of one is the branch of another.
import { describe, expect, test } from 'vitest'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { MINUTE, NOW, read } from '../fakes/facts.js'

const minutes = (w: World, n: number) => w.time.pass(n * MINUTE)
type Started = Awaited<ReturnType<World['start']>>
const prOf = (e: Started, pr: number) => e.status().repos[0]?.prs.find((p) => p.pr === pr)
const PARENT = { number: 1, headBranch: 'feature-1' }
const CHILD = { number: 2, headBranch: 'feature-2', baseBranch: 'feature-1' }
const DEAD = 'green, waits for a new base: feature-1 is the branch of #1, which has ended. '
  + 'Change the base of this PR on the forge, or protect feature-1 if it is meant to stay'

describe('the child of a PR', () => {
  test('is not merged into the branch of its parent after the program merged the parent, and says so in the same check', async () => {
    const w = aWorld()
    w.fake.addPr(APP, PARENT)
    w.fake.addPr(APP, CHILD)
    const e = await w.start()
    expect(w.fake.effects()).toEqual(['merge a/app#1'])
    expect(prOf(e, 2)).toMatchObject({ line: DEAD, stuck: 'person' })
    await minutes(w, 90)
    w.fake.addPr(APP, { number: 3 })
    await minutes(w, 30)
    expect(w.fake.effects()).toEqual(['merge a/app#1', 'merge a/app#3'])
    expect(prOf(e, 2)).toMatchObject({ line: DEAD, stuck: 'person' })
  })
  test.each(['merged', 'closed'] as const)('nor after a person %s the parent, until its base is another one', async (state) => {
    const w = aWorld()
    w.fake.addPr(APP, { ...PARENT, draft: true })
    w.fake.addPr(APP, CHILD)
    const e = await w.start()
    expect(prOf(e, 2)?.line).toBe('green, waits for #1')
    w.fake.change(APP, 1, { state })
    await minutes(w, 60)
    expect(w.fake.effects()).toEqual([])
    expect(prOf(e, 2)?.line).toBe(DEAD)
    w.fake.change(APP, 2, { baseBranch: 'main' })
    await minutes(w, 1)
    expect(w.fake.effects()).toEqual(['merge a/app#2'])
  })
})

// The workflows run only for PRs into main, and a new base starts none.
describe('a child that never had checks', () => {
  const NO_CHECKS = { total: 0, checks: read([]), lastPushAt: NOW - 120 * MINUTE }
  const moved = async () => {
    const w = aWorld()
    w.fake.addPr(APP, { ...PARENT, draft: true })
    w.fake.addPr(APP, { ...CHILD, ...NO_CHECKS })
    const e = await w.start()
    expect(prOf(e, 2)).toMatchObject({ line: 'no checks, waits for #1', stuck: null })
    w.fake.change(APP, 1, { state: 'merged' })
    w.fake.change(APP, 2, { baseBranch: 'main', behindBase: true })
    await minutes(w, 2)
    return { w, e }
  }
  test('is rebased onto its new base, which starts them, and merges', async () => {
    const { w } = await moved()
    expect(w.fake.effects()).toEqual(['push a/app#2'])
    w.fake.change(APP, 2, { total: 1, checks: read([{ name: 'test', state: 'passed', runId: '1', attempt: 1, link: null }]) })
    await minutes(w, 15)
    expect(w.fake.effects()).toEqual(['push a/app#2', 'merge a/app#2'])
  })
  test('is rebased only once if that starts none either, however often the base moves, and then is a problem', async () => {
    const { w, e } = await moved()
    for (let n = 0; n < 5; n += 1) {
      w.fake.change(APP, 2, { behindBase: true, baseSha: String(n).repeat(40) })
      await minutes(w, 60)
    }
    expect(w.fake.effects()).toEqual(['push a/app#2'])
    expect(prOf(e, 2)).toMatchObject({ line: 'blocked: no checks have started', stuck: 'blocked' })
    w.fake.change(APP, 2, { baseBranch: 'next' })
    await minutes(w, 20)
    expect(w.fake.effects()).toEqual(['push a/app#2', 'push a/app#2'])
  })
})

describe('a release PR', () => {
  test.each([
    ['from the default branch', 'main', ['main']],
    ['from another protected branch', 'develop', ['main', 'develop']],
  ] as const)('%s holds up nothing, neither open nor merged', async (_, branch, lasting) => {
    const w = aWorld()
    w.fake.setLasting(APP, lasting)
    w.fake.addPr(APP, { number: 1, headBranch: branch, baseBranch: 'production', draft: true })
    w.fake.addPr(APP, { number: 7, baseBranch: branch })
    await w.start()
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    w.fake.change(APP, 1, { state: 'merged' })
    w.fake.addPr(APP, { number: 8, baseBranch: branch })
    await minutes(w, 5)
    expect(w.fake.effects()).toEqual(['merge a/app#7', 'merge a/app#8'])
  })
})
