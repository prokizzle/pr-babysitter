// What the engine does around the PRs: several repos, wakes, settings, problems and the status.
import { mkdirSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, test } from 'vitest'
import type { Engine } from '../../src/daemon/engine.js'
import type { Journal } from '../../src/journal/journal.js'
import { aComment, HEAD, MINUTE, NOW, read } from '../fakes/facts.js'
import { aWorld, APP, type World } from '../fakes/engine.js'
import { settle } from '../fakes/clock.js'

const OTHER = 'b/other'
const BOTH = [APP, OTHER]
const unread = { comments: read([aComment()]) }
const events = (w: World, type: string) => w.journal.since(0, [type])
const factsOf = (w: World, repo = APP) => w.fake.calls('facts').filter((c) => c.repo === repo).length
// A second clone of the same repo.
const movedTo = (w: World): string => {
  const path = join(w.watched().path, '..', 'moved', APP)
  mkdirSync(path, { recursive: true })
  return path
}
const damage = (w: World, pr: number) => {
  const db = new DatabaseSync(w.journalFile)
  db.prepare("INSERT OR REPLACE INTO pr_history (repo, pr, history) VALUES (?, ?, '{}')").run(APP, pr)
  db.close()
}

describe('several repos', () => {
  test('run at the same time, and the actions in one repo run one at a time', async () => {
    const w = aWorld('', BOTH)
    for (const repo of BOTH) for (const number of [7, 8]) w.fake.addPr(repo, { number })
    let running: readonly string[] = []
    let most = 0
    let release: readonly (() => void)[] = []
    w.fake.beforeCall(async ({ method, repo }) => {
      if (method !== 'act') return
      expect(running).not.toContain(repo)
      running = [...running, repo]
      most = Math.max(most, running.length)
      await new Promise<void>((resolve) => { release = [...release, resolve] })
      running = running.filter((r) => r !== repo)
    })
    await w.start()
    for (let i = 0; i < 4; i += 1) {
      const waiting = release
      release = []
      waiting.forEach((r) => r())
      await settle()
    }
    expect(most).toBe(2)
    expect(w.fake.effects()).toHaveLength(4)
  })
  test('are all checked at once after the Mac slept', async () => {
    const w = aWorld('', BOTH)
    await w.start()
    await w.time.pass(60 * MINUTE)
    w.fake.forgetCalls()
    w.time.jump(8 * 60 * MINUTE)
    await w.time.pass(30_000)
    expect(w.fake.calls('overview').map((c) => c.repo).toSorted()).toEqual(BOTH)
  })
  test('a clone that is gone is reported once, the others go on, and it recovers by itself', async () => {
    const w = aWorld('', BOTH)
    for (const repo of BOTH) w.fake.addPr(repo)
    rmSync(w.watched(APP).path, { recursive: true })
    const e = await w.start()
    await w.time.pass(30 * MINUTE)
    expect(events(w, 'repo.problem')).toMatchObject([{ repo: APP, reason: expect.stringContaining(w.watched(APP).path) }])
    expect(e.status().repos[0]?.problem).toContain('is not there')
    expect(w.fake.effects()).toEqual(['merge b/other#7'])
    mkdirSync(w.watched(APP).path)
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toContain('merge a/app#7')
    expect(e.status().repos[0]?.problem).toBeNull()
    rmSync(w.watched(APP).path, { recursive: true })
    await w.time.pass(15 * MINUTE)
    expect(events(w, 'repo.problem')).toHaveLength(2)
  })
  test('one that is added is checked at once, and one that is removed no more', async () => {
    const w = aWorld('', BOTH)
    w.config.saveRepos([w.watched(APP)])
    const e = await w.start()
    w.config.saveRepos([w.watched(OTHER)])
    await settle()
    w.fake.forgetCalls()
    await w.time.pass(5 * MINUTE)
    expect(new Set(w.fake.calls().map((c) => c.repo))).toEqual(new Set([OTHER]))
    expect(e.status().repos.map((r) => r.repo)).toEqual([OTHER])
  })
  test.each<[string, (w: World, e: Engine) => unknown]>([
    ['got another path', (w) => w.config.saveRepos([w.watched(APP, { path: movedTo(w) })])],
    ['was removed and added again', (w) => {
      w.config.saveRepos([])
      w.config.saveRepos([w.watched(APP)])
    }],
    ['is watched by an engine that was started again', (_, e) => {
      void e.stop()
      e.start()
    }],
  ])('one that %s during an action waits for the end of that action', async (_, change) => {
    const w = aWorld()
    for (const number of [7, 8]) w.fake.addPr(APP, { number })
    // The first one fails, so its pass is recorded after the change.
    w.fake.answerNext(new Error('timed out'))
    let release: readonly (() => void)[] = []
    w.fake.beforeCall(async ({ method }) => {
      if (method === 'act') await new Promise<void>((resolve) => { release = [...release, resolve] })
    })
    const e = await w.start()
    expect(release).toHaveLength(1)
    w.fake.forgetCalls()
    change(w, e)
    await w.time.pass(5 * MINUTE)
    expect(w.fake.calls()).toEqual([])
    w.fake.beforeCall(() => {})
    release.forEach((r) => r())
    await settle()
    expect(e.status().repos[0]?.prs.find((p) => p.pr === 7)?.line).toContain('timed out')
    expect(w.fake.effects()).toEqual(['merge a/app#8'])
    await w.time.pass(5 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#8', 'merge a/app#7'])
    expect(events(w, 'repo.problem')).toEqual([])
  })
  test('one that is removed again while it waits is not checked', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    let release = () => {}
    w.fake.beforeCall(async ({ method }) => {
      if (method === 'act') await new Promise<void>((resolve) => { release = resolve })
    })
    await w.start()
    w.fake.forgetCalls()
    for (const repos of [[], [w.watched(APP)], []]) w.config.saveRepos(repos)
    release()
    await w.time.pass(5 * MINUTE)
    expect(w.fake.calls()).toEqual([])
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
})

// Nothing on the forge changes in these, so without a wake no PR gets another look.
describe('changes that the forge cannot show', () => {
  const waiting = async () => {
    const w = aWorld('', BOTH, true)
    w.fake.addPr(APP, unread)
    const e = await w.start()
    await w.time.pass(5 * MINUTE)
    expect(factsOf(w)).toBe(1)
    return { w, e }
  }
  test.each([['all'], [[7]]] as const)('wake(%j)', async (prs) => {
    const { w, e } = await waiting()
    e.wake(APP, prs)
    await settle()
    expect(factsOf(w)).toBe(2)
    e.wake(APP, [99])
    e.wake('c/unknown', 'all')
    await settle()
    expect(factsOf(w)).toBe(2)
  })
  test('a wake during a pass survives the recording of that pass', async () => {
    const w = aWorld()
    w.fake.addPr(APP, unread)
    let wake = () => {}
    w.fake.beforeCall(({ method }) => { if (method === 'facts' && factsOf(w) === 2) wake() })
    const e = await w.start()
    wake = () => e.wake(APP, [7])
    e.wake(APP, [7])
    await settle()
    expect(factsOf(w)).toBe(3)
  })
  test('a setting, for the repo that it is about', async () => {
    const { w } = await waiting()
    w.fake.addPr(OTHER, { ...unread, draft: true })
    w.writeConfig('[repo."a/app"]\nmerge = "never"\n')
    await w.time.pass(5000)
    expect(factsOf(w)).toBe(2)
    expect(factsOf(w, OTHER)).toBe(0)
  })
  test('a standing rule', async () => {
    const { w } = await waiting()
    w.config.addRule({ id: 'r1', repo: APP, situation: 'semantic_conflict', mode: 'decide', guidance: null, date: '2026-12-30', question: 'q1' })
    await settle()
    expect(factsOf(w)).toBe(2)
  })
  test('the file in the repo', async () => {
    const { w } = await waiting()
    w.fake.putFile(APP, 'merge = "never"')
    await w.time.pass(MINUTE)
    expect(factsOf(w)).toBe(2)
    w.fake.putFile(APP, 'merge = "never"')
    await w.time.pass(MINUTE)
    expect(factsOf(w)).toBe(2)
  })
  test('a pause and its end. Meanwhile there is only the overview', async () => {
    const { w, e } = await waiting()
    w.config.saveRepos([w.watched(APP, { paused: true })])
    await settle()
    w.fake.forgetCalls()
    w.fake.change(APP, 7, { failed: 1 })
    await w.time.pass(3 * MINUTE)
    expect(new Set(w.fake.calls().map((c) => c.method))).toEqual(new Set(['overview']))
    expect(e.status().repos[0]).toMatchObject({ paused: true, prs: [{ pr: 7, line: 'waits for the owner to resume' }] })
    w.config.saveRepos([w.watched(APP)])
    await settle()
    expect(factsOf(w)).toBe(1)
  })
  test('a pause stops an action that was about to start', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.beforeCall(({ method }) => {
      if (method === 'facts' && factsOf(w) === 2) w.config.saveRepos([w.watched(APP, { paused: true })])
    })
    await w.start()
    expect(w.fake.effects()).toEqual([])
  })
  test('a PR that leaves the list', async () => {
    const { w } = await waiting()
    w.fake.addPr(APP, { number: 9, draft: true })
    await w.time.pass(MINUTE)
    w.fake.forgetCalls()
    w.fake.change(APP, 9, { state: 'closed' })
    await w.time.pass(MINUTE)
    expect(w.fake.calls('facts').map((c) => c.pr)).toEqual([9, 7])
  })
  test('what happened while the program was not running', async () => {
    const { w, e } = await waiting()
    await e.stop()
    await w.start()
    expect(factsOf(w)).toBe(2)
  })
})

describe('the file in the repo', () => {
  test('is never treated as missing when it is wrong: the last valid one stays in force, also after a restart', async () => {
    const w = aWorld()
    w.fake.putFile(APP, 'merge = "never"')
    const e = await w.start()
    w.fake.addPr(APP)
    w.fake.putFile(APP, 'merg = "never"')
    await w.time.pass(5 * MINUTE)
    await e.stop()
    const again = await w.start()
    await w.time.pass(5 * MINUTE)
    expect(w.fake.effects()).toEqual([])
    expect(again.status().repos[0]?.problem).toContain('merg')
    w.fake.putFile(APP, null)
    await w.time.pass(MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(again.status().repos[0]?.problem).toBeNull()
  })
  test('that was never valid lets nothing merge, and is reported once', async () => {
    const w = aWorld()
    w.fake.putFile(APP, 'merg = "never"')
    w.fake.addPr(APP)
    await w.start()
    await w.time.pass(20 * MINUTE)
    expect(w.fake.effects()).toEqual([])
    expect(events(w, 'repo.problem')).toMatchObject([{ repo: APP, reason: expect.stringContaining('.babysit.toml') }])
    w.fake.putFile(APP, '')
    await w.time.pass(15 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('that could not be read stops the check', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.beforeCall(({ method }) => { if (method === 'readFile') throw new Error('timed out') })
    await w.start()
    expect(w.fake.calls('facts')).toEqual([])
  })
  test('cannot loosen a setting, and the log says so', async () => {
    const w = aWorld('[defaults]\nmerge = "never"\n')
    w.fake.putFile(APP, 'merge = "auto"')
    w.fake.addPr(APP)
    await w.start()
    expect(w.fake.effects()).toEqual([])
    expect(w.logged().join('\n')).toContain('merge')
  })
})

describe('a damaged or refused PR', () => {
  test('whose stored history is damaged is reported once and never merged, and the others go on', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.addPr(APP, { number: 8 })
    damage(w, 7)
    const e = await w.start()
    e.wake(APP, 'all')
    await w.time.pass(20 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#8'])
    expect(events(w, 'repo.problem')).toMatchObject([{ pr: 7, reason: expect.stringContaining('damaged') }])
    expect(e.status().repos[0]?.prs[0]?.line).toContain('damaged')
  })
  test('with an ID that holds a secret is refused before anything is done', async () => {
    const w = aWorld()
    const secret = ['ghp', 'a'.repeat(36)].join('_')
    w.fake.addPr(APP, {
      threads: read([{ id: secret, resolved: false, path: null, line: null, comments: ['inline-1'] }]),
      comments: read([aComment({ id: 'inline-1', threadId: secret })]),
    })
    w.journal.update(APP, 7, { readings: [{ commentId: 'inline-1', version: 'v1', kind: 'none', quote: '', settles: [], waitsForPr: null }] })
    w.fake.addPr(APP, { number: 8 })
    await w.start()
    await w.time.pass(5 * MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#8'])
    expect(events(w, 'repo.problem')).toMatchObject([{ pr: 7 }])
  })
})

describe('the default branch', () => {
  test('is reported once for each commit on which it is red', async () => {
    const w = aWorld()
    const red = [{ workflow: 'ci', url: 'https://forge.example/runs/1' }]
    w.fake.setHealth(APP, { branch: 'main', sha: HEAD, red })
    const e = await w.start()
    await w.time.pass(5 * MINUTE)
    await e.stop()
    await w.start()
    expect(events(w, 'default_branch.red')).toMatchObject([{ repo: APP, data: { sha: HEAD } }])
    w.fake.setHealth(APP, { branch: 'main', sha: 'd'.repeat(40), red })
    await w.time.pass(15 * MINUTE)
    expect(events(w, 'default_branch.red')).toHaveLength(2)
  })
})

describe('the engine itself', () => {
  test('waits for the reset when the rate limit is nearly used up', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.setRate({ remaining: 10, limit: 5000, resetsAt: NOW + 40 * MINUTE })
    const e = await w.start()
    await w.time.pass(39 * MINUTE)
    expect(w.fake.calls().map((c) => c.method)).toEqual(['overview'])
    expect(e.status().repos[0]?.problem).toContain('rate limit')
    w.fake.setRate({ remaining: 5000, limit: 5000, resetsAt: NOW + 100 * MINUTE })
    await w.time.pass(MINUTE)
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('checks at once when asked, one repo or all, and only while it runs', async () => {
    const w = aWorld('', BOTH)
    const e = await w.start()
    w.fake.forgetCalls()
    await e.checkNow(OTHER)
    expect(w.fake.calls().map((c) => c.repo)).toEqual([OTHER])
    await e.checkNow()
    expect(w.fake.calls()).toHaveLength(3)
    await expect(e.checkNow('c/unknown')).rejects.toThrow('c/unknown')
    await e.stop()
    await expect(e.checkNow()).rejects.toThrow('not running')
    e.wake(APP, 'all')
    await w.time.pass(30 * MINUTE)
    expect(w.fake.calls()).toHaveLength(3)
  })
  test('stops after the action that runs, and starts no other', async () => {
    const w = aWorld()
    w.fake.addPr(APP)
    w.fake.addPr(APP, { number: 8 })
    let release = () => {}
    w.fake.beforeCall(async ({ method }) => {
      if (method === 'act') await new Promise<void>((resolve) => { release = resolve })
    })
    const e = await w.start()
    const stopped = e.stop()
    release()
    await stopped
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
    expect(w.types()).toContain('merge.done')
  })
  test('has a status', async () => {
    const w = aWorld('[repo."b/other"]\nmerge = "never"\n', BOTH)
    w.fake.addPr(APP)
    w.fake.addPr(OTHER, { title: 'fix: a bug' })
    w.journal.addSpend(APP, '2026-12-30', 1.5, true)
    const e = await w.start()
    await w.time.pass(20 * MINUTE)
    expect(e.status().repos).toMatchObject([
      { repo: APP, mode: 'act', paused: false, problem: null, working: 0, needYou: 0, prs: [], quietSince: expect.any(Number) },
      { repo: OTHER, needYou: 1, prs: [{ pr: 7, title: 'fix: a bug', line: 'green, waits for the owner to merge it' }] },
    ])
    expect(e.status().today).toEqual({ merged: 1, hardCalls: 0, questions: 0, usd: 1.5, estimated: true })
  })
})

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
