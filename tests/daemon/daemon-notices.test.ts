// What the owner is told while the whole program runs, and what the engine journals for it.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test, vi } from 'vitest'
import { startSummaries } from '../../src/daemon/daily-summary.js'
import { startNotices } from '../../src/daemon/notices.js'
import { aBabysit } from '../fakes/babysit.js'
import { APP, aWorld, type World } from '../fakes/engine.js'
import { HEAD, MINUTE, read } from '../fakes/facts.js'
import { fakeNotifier } from '../fakes/notifier.js'

const LA = 'America/Los_Angeles'
const OTHER = 'b/other'
const events = (w: World, type: string) => w.journal.since(0, [type])
const withNotices = (w: World) => {
  const notifier = fakeNotifier()
  const { journal, config, time: { clock } } = w
  startNotices({ journal, config, clock, zone: LA, log: () => {}, startNotifier: notifier.start }, clock.now())
  return notifier
}

describe('a started program', () => {
  test('sends a notice through the notifier, and not again after a restart', async () => {
    const b = await aBabysit([APP])
    await b.run('add', b.clone(APP))
    writeFileSync(join(b.paths.config, 'config.toml'), 'colour = "red"')
    await vi.waitFor(() => expect(b.notifier.shown()).toHaveLength(1), 10_000)
    expect(b.notifier.shown()).toMatchObject([{ plugin: 'macos', event: 'program.problem', body: expect.stringContaining('colour') }])
    await b.daemon.stop()
    expect(b.notifier.stopped()).toEqual(['macos'])
    // Now nothing is watched, which is worse, and is told once.
    for (let i = 0; i < 2; i += 1) await (await b.start()).stop()
    expect(b.notifier.shown().slice(1)).toMatchObject([{ body: expect.stringContaining('Nothing is watched') }])
  }, 20_000)
  test('goes on when its notifier fails', async () => {
    const b = await aBabysit([APP], '[[notify]]\nplugin = "command"\ncommand = ["x"]\nevents = ["pr.seen", "pr.merged"]\n')
    b.notifier.beforeShown(({ event }) => { if (event === 'pr.seen') throw new Error('odd') })
    b.fake.addPr(APP)
    await b.run('add', b.clone(APP))
    await vi.waitFor(() => expect(b.notifier.events()).toEqual(['pr.merged']), 5000)
    expect(b.daemon.logged()).toEqual([expect.stringContaining('odd')])
  })
})

describe('a problem of a repo', () => {
  test('that is still there after a restart is neither journaled nor told again, until it was over', async () => {
    const w = aWorld()
    const notifier = withNotices(w)
    const gone = () => rmSync(w.watched().path, { recursive: true })
    gone()
    await (await w.start()).stop()
    const second = await w.start()
    await w.time.pass(5 * MINUTE)
    expect(events(w, 'repo.problem')).toMatchObject([{ data: { key: 'clone' } }])
    expect(notifier.shown()).toHaveLength(1)
    await second.stop()
    mkdirSync(w.watched().path)
    // It ends while a new program looks.
    await w.start()
    expect(events(w, 'problem.over')).toMatchObject([{ repo: APP, data: { key: 'clone' } }])
    gone()
    await w.time.pass(15 * MINUTE)
    expect(notifier.shown()).toHaveLength(2)
  })
  test('that two PRs have is told for each of them, and not for each try', async () => {
    const w = aWorld()
    const notifier = withNotices(w)
    for (const number of [7, 8]) w.fake.addPr(APP, { number, behindBase: true, mergeable: 'no' }, { rebase: 'conflicts' })
    await w.start()
    w.fake.setRefusesToLeave(true)
    for (const number of [7, 8]) w.fake.change(APP, number, { state: 'closed' })
    await w.time.pass(6 * 60 * MINUTE)
    expect(w.journal.since(0, ['clean_up.failed']).length).toBeGreaterThan(2)
    expect(notifier.shown().map((n) => n.title).toSorted()).toEqual(['a/app#7 has a problem', 'a/app#8 has a problem'])
    w.fake.setRefusesToLeave(false)
    await w.time.pass(24 * 60 * MINUTE)
    expect(w.worktrees()).toEqual([])
    expect(events(w, 'problem.over')).toHaveLength(2)
  })
})

describe('a login that expired', () => {
  const expired = { ok: false, problems: [{ what: 'GitHub does not accept the login', fix: 'Log in: gh auth login' }] }
  test('is one problem of the program for all repos, once until it works again', async () => {
    const w = aWorld('', [APP, OTHER])
    const notifier = withNotices(w)
    let isExpired = true
    w.fake.beforeCall(({ method }) => { if (isExpired && method === 'overview') throw new Error('HTTP 401') })
    const forge = { ...w.fake.forge, check: async () => (isExpired ? expired : { ok: true, problems: [] }) }
    const first = await w.start({ forge })
    await w.time.pass(10 * MINUTE)
    expect(notifier.shown()).toEqual([])
    await w.time.pass(60 * MINUTE)
    await first.stop()
    await w.start({ forge })
    await w.time.pass(60 * MINUTE)
    expect(notifier.shown()).toMatchObject([{
      event: 'program.problem', title: 'babysit has a problem', body: expect.stringContaining('gh auth login'),
    }])
    expect(events(w, 'repo.problem')).toEqual([])
    isExpired = false
    await w.time.pass(15 * MINUTE)
    expect(events(w, 'problem.over')).toMatchObject([{ repo: '', data: { key: 'forge' } }])
    isExpired = true
    await w.time.pass(120 * MINUTE)
    expect(notifier.shown()).toHaveLength(2)
  })
  test('is not over only because another repo can still be read', async () => {
    const w = aWorld('', [APP, OTHER])
    const notifier = withNotices(w)
    w.fake.beforeCall(({ method, repo }) => { if (method === 'overview' && repo === APP) throw new Error('odd') })
    await w.start({ forge: { ...w.fake.forge, check: async () => expired } })
    await w.time.pass(5 * 60 * MINUTE)
    expect(notifier.shown()).toHaveLength(1)
  })
  test('is told apart from a repo that alone cannot be read', async () => {
    const w = aWorld('', [APP, OTHER])
    const notifier = withNotices(w)
    w.fake.beforeCall(({ method, repo }) => { if (method === 'overview' && repo === APP) throw new Error('HTTP 404') })
    await w.start()
    await w.time.pass(2 * 60 * MINUTE)
    expect(notifier.shown()).toMatchObject([{ title: 'a/app has a problem', body: expect.stringContaining('404') }])
  })
})

describe('a program that starts while the forge is down', () => {
  const requested = read([{ name: 'sam', kind: 'person' as const, members: [], at: 0 }])
  const summaries = (w: World) => events(w, 'summary.ready').map((e) => (e.data as { body: string }).body)
  const startedWhileDown = async (method: 'overview' | 'profile') => {
    const w = aWorld('[summary]\nat = "00:00"\n')
    w.fake.addPr(APP, { requested })
    let isDown = true
    w.fake.beforeCall((call) => { if (isDown && call.method === method) throw new Error('no network') })
    const engine = await w.start()
    const { journal, config, time: { clock } } = w
    const running = startSummaries({ journal, config, engine, clock, zone: LA, log: () => {} })
    return { w, engine, running, up: () => { isDown = false } }
  }
  test.each(['overview', 'profile'] as const)('sends one summary, with the PR that waits, once %s works', async (method) => {
    const { w, engine, running, up } = await startedWhileDown(method)
    await w.time.pass(MINUTE)
    expect(engine.status().repos).toMatchObject([{ neverRead: true }])
    expect(w.journal.since(0, ['summary.ready', 'summary.empty'])).toEqual([])
    up()
    await w.time.pass(6 * MINUTE)
    expect(engine.status().repos).toMatchObject([{ neverRead: false }])
    expect(summaries(w)).toEqual([expect.stringMatching(/^Waiting for a person: a\/app#7: /)])
    await w.time.pass(60 * MINUTE)
    expect(summaries(w)).toHaveLength(1)
    await running.stop()
  })
  test('waits for a PR whose facts alone cannot be read, and then has it', async () => {
    const w = aWorld('[summary]\nat = "00:00"\n')
    w.fake.addPr(APP, { number: 7, requested })
    w.fake.addPr(APP, { number: 8, requested })
    let isDown = true
    w.fake.beforeCall((call) => { if (isDown && call.method === 'facts' && call.pr === 8) throw new Error('odd') })
    const engine = await w.start()
    const { journal, config, time: { clock } } = w
    const running = startSummaries({ journal, config, engine, clock, zone: LA, log: () => {} })
    const unread = () => engine.status().repos[0]?.prs.map((p) => p.neverRead)
    await w.time.pass(10 * MINUTE)
    expect(unread()).toEqual([false, true])
    expect(summaries(w)).toEqual([])
    isDown = false
    await w.time.pass(30 * MINUTE)
    expect(summaries(w)).toEqual([expect.stringMatching(/a\/app#7: .*a\/app#8: /)])
    // It was read once, so a later failure is no reason to wait.
    isDown = true
    engine.wake(APP, 'all')
    await w.time.pass(MINUTE)
    expect(unread()).toEqual([false, false])
    await running.stop()
  })
  test('does not wait for a repo that is paused, or whose clone is gone', async () => {
    const { w, engine, running } = await startedWhileDown('overview')
    w.config.saveRepos([w.watched(APP, { paused: true })])
    expect(engine.status().repos).toMatchObject([{ neverRead: false }])
    w.config.saveRepos([w.watched()])
    expect(engine.status().repos).toMatchObject([{ neverRead: true }])
    rmSync(w.watched().path, { recursive: true })
    await w.time.pass(20 * MINUTE)
    expect(engine.status().repos).toMatchObject([{ neverRead: false }])
    await running.stop()
  })
})

test('a hook for pr.updated gets each push of the program once', async () => {
  const w = aWorld('[[notify]]\nplugin = "command"\ncommand = ["hook"]\nevents = ["pr.updated"]\n')
  const notifier = withNotices(w)
  w.fake.addPr(APP, { behindBase: true, mustBeCurrent: true, pending: 1 })
  await w.start()
  const first = w.fake.factsOf(APP, 7).headSha
  expect(notifier.shown()).toMatchObject([{ plugin: 'command', event: 'pr.updated', data: { repo: APP, pr: 7, data: { headSha: first } } }])
  await w.time.pass(30 * MINUTE)
  expect(notifier.shown()).toHaveLength(1)
  w.fake.change(APP, 7, { behindBase: true, pending: 1 })
  await w.time.pass(30 * MINUTE)
  expect(w.fake.effects()).toEqual(['push a/app#7', 'push a/app#7'])
  expect(notifier.events()).toEqual(['pr.updated', 'pr.updated'])
})

test('a refresh that keeps stopping gives one notice of a blocked PR', async () => {
  const w = aWorld('[[notify]]\nplugin = "command"\ncommand = ["hook"]\nevents = ["pr.blocked"]\n')
  const notifier = withNotices(w)
  w.fake.addPr(APP, { behindBase: true, mustBeCurrent: true }, { rebase: 'stopped' })
  await w.start()
  await w.time.pass(6 * 60 * MINUTE)
  expect(events(w, 'pr.blocked').length).toBeGreaterThan(2)
  expect(notifier.shown()).toHaveLength(1)
})

test('a default branch that recovers is journaled once', async () => {
  const w = aWorld()
  await w.start()
  w.fake.setHealth(APP, { branch: 'main', sha: HEAD, red: [{ workflow: 'test', url: 'u' }], pending: false, completed: true })
  await w.time.pass(5 * MINUTE)
  expect(events(w, 'default_branch.green')).toEqual([])
  w.fake.setHealth(APP, { branch: 'main', sha: HEAD, red: [], pending: false, completed: true })
  await w.time.pass(5 * MINUTE)
  expect(events(w, 'default_branch.green')).toHaveLength(1)
  expect(events(w, 'default_branch.red')).toHaveLength(1)
})

test('status says for each PR whether it is blocked or waits for a person', async () => {
  const w = aWorld()
  const requested = read([{ name: 'sam', kind: 'person' as const, members: [], at: 0 }])
  w.fake.addPr(APP, { number: 1, requested })
  w.fake.addPr(APP, { number: 2, behindBase: true, mustBeCurrent: true }, { rebase: 'stopped' })
  w.fake.addPr(APP, { number: 3, draft: true })
  w.fake.addPr(APP, { number: 4, pending: 1 })
  w.fake.addPr(APP, { number: 5 })
  w.fake.addPr(APP, { number: 6, reviewDecision: 'required' })
  w.fake.answerNext({ done: false, detail: 'the forge says no', armedAt: null })
  const e = await w.start()
  const stuck = e.status().repos[0]?.prs.map(({ pr, stuck }) => [pr, stuck])
  expect(stuck).toEqual([[1, 'person'], [2, 'blocked'], [3, null], [4, null], [5, 'blocked'], [6, 'person']])
})
