// What one repo's PRs get from the engine: merges, waits, and what is remembered about them.
import { describe, expect, test } from 'vitest'
import { aComment, aReading, aReview, aThread, bot, HEAD, MINUTE, NOW, read, unreadable } from '../fakes/facts.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { aBotReview, VIEWER } from '../fakes/forge.js'

const ANYTIME = '[defaults]\nmerge_when = "anytime"\n'
const minutes = (w: World, n: number) => w.time.pass(n * MINUTE)
const factsCalls = (w: World) => w.fake.calls('facts').length
const mergeCalls = (w: World) => w.journal.timeline(APP, 7).filter((e) => e.type === 'merge').length
const history = (w: World, pr = 7) => w.journal.history(APP, pr)
const lineOf = (e: { status(): { repos: readonly { prs: readonly { pr: number; line: string }[] }[] } }, pr = 7) =>
  e.status().repos[0]?.prs.find((p) => p.pr === pr)?.line
const hold = { comments: read([aComment({ at: NOW })]) }
const readAs = (w: World, kind: 'hold' | 'none', over = {}) =>
  w.journal.update(APP, 7, { readings: [aReading({ kind, ...over })] })

describe('a merge', () => {
  test('of a green, settled PR, with a reason for each step', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    await w.start()
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(w.types()).toEqual(['pr.seen', 'pr.decided', 'merge', 'merge.done', 'pr.merged'])
    expect(w.journal.timeline(APP, 7).every((e) => e.reason !== '')).toBe(true)
    expect(history(w)).toMatchObject({ queuedHead: HEAD, armingUnfinished: false, seenBefore: true })
    await minutes(w, 30)
    expect(w.fake.effects()).toHaveLength(1)
    expect(w.types()).toHaveLength(5)
  })
  test('reads everything again first: a new comment stops it', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.beforeCall(({ method }) => {
      if (method === 'facts' && factsCalls(w) === 2) w.fake.change(APP, 7, hold)
    })
    const e = await w.start()
    expect(w.fake.effects()).toEqual([])
    expect(w.types()).not.toContain('merge')
    expect(lineOf(e)).toContain('rita')
  })
  test('that a harmless comment interrupted succeeds later on the same commit', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.beforeCall(({ method }) => {
      if (method === 'facts' && factsCalls(w) === 2) w.fake.change(APP, 7, hold)
    })
    const e = await w.start()
    readAs(w, 'none')
    e.wake(APP, [7])
    await minutes(w, 0)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('that is not possible yet is tried again after 1, 2, 4, up to 60 minutes, whatever happens on the PR', async () => {
    const w = aWorld()
    w.fake.addPr(APP, {}, { missing: 'a check never reported' })
    const e = await w.start()
    expect(lineOf(e)).toBe('merge failed and is tried again later: a check never reported')
    for (const gap of [1, 2, 4, 8, 16, 32, 60, 60]) {
      const before = mergeCalls(w)
      w.fake.change(APP, 7, {})
      e.wake(APP, 'all')
      await minutes(w, gap - 0.5)
      expect(mergeCalls(w)).toBe(before)
      await minutes(w, 0.5)
      expect(mergeCalls(w)).toBe(before + 1)
    }
    w.fake.set(APP, 7, { missing: null })
    await minutes(w, 60)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('keeps counting its failures over a disarm', async () => {
    const w = aWorld(ANYTIME)
    w.fake.addPr(APP)
    w.fake.answerNext(new Error('timed out'), new Error('timed out'), new Error('timed out'))
    const e = await w.start()
    await minutes(w, 3)
    expect(mergeCalls(w)).toBe(3)
    w.journal.update(APP, 7, { lastDisarmId: 'disarm-1' })
    e.wake(APP, [7])
    await minutes(w, 3.5)
    expect(mergeCalls(w)).toBe(3)
    await minutes(w, 0.5)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('that is done while the PR stays open is waited for, not repeated', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.answerNext({ done: true, detail: 'the PR is merged', armedAt: null })
    const e = await w.start()
    await minutes(w, 40)
    expect(w.types().filter((t) => t.startsWith('merge'))).toEqual(['merge', 'merge.done'])
    expect(lineOf(e)).toBe('waits for the forge to show what merge did')
  })
  test('by somebody else is noted too, and so is a PR that was closed', async () => {
    const w = aWorld('[defaults]\nmerge = "never"\n')
    w.fake.addPr(APP)
    w.fake.addPr(APP, { number: 8 })
    await w.start()
    w.fake.change(APP, 7, { state: 'merged' })
    w.fake.change(APP, 8, { state: 'closed' })
    await minutes(w, 1)
    expect(w.types(7).at(-1)).toBe('pr.merged')
    expect(w.types(8).at(-1)).toBe('pr.closed')
  })
})

describe('auto-merge', () => {
  test("joins `ourArmings` with the forge's own time, also when the clocks differ", async () => {
    const w = aWorld(ANYTIME)
    w.fake.setSkew(-2 * MINUTE)
    w.fake.addPr(APP, {}, { missing: 'checks' })
    const e = await w.start()
    expect(w.fake.effects()).toEqual(['arm a/app#7'])
    expect([...history(w).ourArmings]).toEqual([NOW - 2 * MINUTE])
    expect(lineOf(e)).toBe('green, waits for the forge to merge it')
  })
  test('joins them also when the merge is not done', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.answerNext({ done: false, detail: 'may still be on', armedAt: NOW + 5 })
    await w.start()
    expect([...history(w).ourArmings]).toEqual([NOW + 5])
    expect(history(w)).toMatchObject({ armingUnfinished: false, queuedHead: null })
  })
  test('is turned off a second time after a person armed the PR and asked to wait again', async () => {
    const w = aWorld(ANYTIME)
    w.fake.addPr(APP, { armed: true, autoMerge: { at: NOW - 9 * MINUTE, by: { login: 'rita', kind: 'person', canWrite: true } } })
    w.fake.change(APP, 7, { comments: read([aComment({ at: NOW - 5 * MINUTE })]) })
    readAs(w, 'hold')
    await w.start()
    expect(w.fake.effects()).toEqual(['disarm a/app#7'])
    const second = aComment({ id: 'issue-2', at: NOW + 2 * MINUTE })
    w.fake.change(APP, 7, {
      armed: true, autoMerge: { at: NOW + MINUTE, by: { login: 'rita', kind: 'person', canWrite: true } },
      comments: read([aComment({ at: NOW - 5 * MINUTE }), second]),
    })
    w.journal.update(APP, 7, { readings: [aReading({ kind: 'hold' }), aReading({ kind: 'hold', commentId: 'issue-2' })] })
    await minutes(w, 3)
    expect(w.fake.effects()).toEqual(['disarm a/app#7', 'disarm a/app#7'])
  })
  test('is on again after a hold is settled', async () => {
    const w = aWorld(ANYTIME)
    w.fake.addPr(APP, {}, { missing: 'checks' })
    await w.start()
    w.fake.change(APP, 7, hold)
    readAs(w, 'hold')
    await minutes(w, 1)
    const settles = aComment({ id: 'issue-2', at: NOW + 2 * MINUTE })
    w.fake.change(APP, 7, { comments: read([aComment({ at: NOW }), settles]) })
    w.journal.update(APP, 7, { readings: [aReading({ kind: 'hold' }), aReading({ commentId: 'issue-2', settles: ['issue-1'] })] })
    await minutes(w, 1)
    expect(w.fake.effects()).toEqual(['arm a/app#7', 'disarm a/app#7', 'arm a/app#7'])
  })
  test('whose answer got lost is known as our own afterwards', async () => {
    const w = aWorld(ANYTIME)
    w.fake.addPr(APP)
    w.fake.answerNext(new Error('timed out'))
    await w.start()
    expect(history(w).armingUnfinished).toBe(true)
    w.fake.change(APP, 7, { armed: true, autoMerge: { at: NOW + 3, by: { login: VIEWER, kind: 'person', canWrite: true } } })
    await minutes(w, 1)
    expect([...history(w).ourArmings]).toEqual([NOW + 3])
    expect(history(w).armingUnfinished).toBe(false)
  })
  test('a PR that we queued leaves the queue for a requested change, with a new action each time', async () => {
    const w = aWorld()
    w.fake.profile(APP, { mergeQueue: true })
    w.fake.addPr(APP)
    await w.start()
    expect(history(w).queuedHead).toBe(HEAD)
    w.fake.change(APP, 7, { reviews: read([aReview({ vote: 'changes_requested' })]), reviewDecision: 'changes_requested' })
    await minutes(w, 1)
    expect(w.fake.effects()).toEqual(['queue a/app#7', 'disarm a/app#7'])
    expect(history(w).queuedHead).toBeNull()
  })
})

describe('other actions', () => {
  test('a finished thread is resolved once, and a dismissed review follows it', async () => {
    const w = aWorld()
    w.fake.addPr(APP, {
      threads: read([aThread()]),
      comments: read([aComment({ id: 'inline-1', threadId: 'thread-1', author: bot('lint[bot]') })]),
      reviews: read([aBotReview]), reviewDecision: 'changes_requested',
    })
    w.journal.update(APP, 7, { handled: new Map([['inline-1', 'v1']]) })
    await w.start()
    expect(w.fake.effects()).toEqual(['resolve a/app#7', 'dismiss a/app#7', 'merge a/app#7'])
    expect(history(w).resolvedOnce.size).toBe(1)
  })
  test('a watch-only repo is left alone', async () => {
    const w = aWorld()
    w.config.saveRepos([w.watched(APP, { mode: 'watch-only' })])
    w.fake.addPr(APP)
    const e = await w.start()
    await minutes(w, 20)
    expect(w.fake.calls('act')).toEqual([])
    expect(lineOf(e)).toBe('only watched, would now do: merge')
  })
})

describe('looking again', () => {
  test('an unchanged repo costs one overview for each check', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { comments: read([aComment()]) })
    await w.start()
    w.fake.forgetCalls()
    await minutes(w, 5)
    expect(w.fake.calls().map((c) => c.method)).toEqual(Array(5).fill('overview'))
  })
  test('a PR that waits on time gets its look at that time', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { lastPushAt: NOW - 9.5 * MINUTE })
    const e = await w.start()
    expect(lineOf(e)).toContain('less than 10 minutes')
    await minutes(w, 0.4)
    expect(w.fake.effects()).toEqual([])
    await minutes(w, 0.2)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('a failed read is tried again after a minute and never merges', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { reviews: unreadable() })
    await w.start()
    await minutes(w, 2)
    expect(factsCalls(w)).toBe(3)
    expect(w.fake.effects()).toEqual([])
  })
  test('while the forge is down nothing merges and nothing crashes, and it goes on by itself', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.setDown(true)
    const e = await w.start()
    await minutes(w, 60)
    expect(e.status().repos[0]?.problem).toContain('the forge is down')
    expect(w.journal.since(0, ['repo.problem'])).toHaveLength(1)
    w.fake.setDown(false)
    await minutes(w, 15)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(e.status().repos[0]?.problem).toBeNull()
  })
  test('one PR that cannot be read does not stop the others, and is read again', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.addPr(APP, { number: 8 })
    let fails = true
    w.fake.beforeCall(({ method, pr }) => { if (fails && method === 'facts' && pr === 7) throw new Error('odd') })
    const e = await w.start()
    expect(w.fake.effects()).toEqual(['merge a/app#8'])
    expect(lineOf(e)).toBe('could not be read, and is tried again: odd')
    fails = false
    await minutes(w, 1)
    expect(w.fake.effects()).toHaveLength(2)
  })
  test('an open fork PR whose head is called main holds up nothing, a PR of the repo does', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.addPr(APP, { number: 8, headBranch: 'main', fromFork: true, draft: true })
    w.fake.addPr(APP, { number: 9, headBranch: 'base', draft: true })
    w.fake.addPr(APP, { number: 10, baseBranch: 'base' })
    const e = await w.start()
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(lineOf(e, 10)).toBe('green, waits for #9')
    expect(lineOf(e, 8)).toBe('waits for the author, because the PR is a draft')
  })
  test('a hold until another PR merges ends with that merge', async () => {
    const w = aWorld()
    w.fake.addPr(APP, hold)
    w.fake.addPr(APP, { number: 9, draft: true })
    readAs(w, 'hold', { waitsForPr: 9 })
    await w.start()
    expect(w.fake.effects()).toEqual([])
    w.fake.change(APP, 9, { state: 'merged' })
    await minutes(w, 1)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
})
