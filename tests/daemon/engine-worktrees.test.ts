// The refresh of a PR's branch, and the worktrees that it leaves behind.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { aWork } from '../fakes/decide.js'
import { HEAD, MINUTE } from '../fakes/facts.js'
import { aWorld, APP, type World } from '../fakes/engine.js'

const BEHIND = { behindBase: true, mergeable: 'no' } as const
const history = (w: World) => w.journal.history(APP, 7)
// It must be there: these tests delete and lock what is in it, and an empty path would be the folder of this project.
const treeOf = (w: World) => {
  const { workspace } = history(w)
  if (workspace === null || workspace.path === '') throw new Error('the PR has no worktree')
  return workspace
}
const events = (w: World, type: string) => w.journal.timeline(APP, 7).filter((e) => e.type === type)
const conflicting = async () => {
  const w = aWorld()
  w.fake.addPr(APP, BEHIND, { rebase: 'conflicts' })
  const e = await w.start()
  return { w, e }
}

describe('a refresh', () => {
  test('rebases a new PR that is behind, pushes it, and leaves no worktree', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true })
    await w.start()
    expect(w.fake.effects()).toEqual(['push a/app#7'])
    const { headSha } = w.fake.factsOf(APP, 7)
    expect(history(w)).toMatchObject({ workspace: null, refreshed: { headSha: HEAD, status: 'ok' } })
    expect([...history(w).ourPushes]).toEqual([headSha])
    expect(w.worktrees()).toEqual([])
    await w.time.pass(11 * MINUTE)
    expect(w.fake.effects()).toEqual(['push a/app#7', 'merge a/app#7'])
  })
  test('journals the new SHA before the push', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true })
    let known: boolean | null = null
    w.fake.afterEffect(() => { known = history(w).ourPushes.has(w.fake.factsOf(APP, 7).headSha) })
    await w.start()
    expect(known).toBe(true)
  })
  test('that ends in conflicts keeps its worktree, counts as failed, and is not repeated for each look', async () => {
    const { w, e } = await conflicting()
    expect(history(w)).toMatchObject({ refreshed: { status: 'conflicts', headSha: HEAD }, workspace: { headSha: HEAD, baseBranch: 'main' } })
    const { path, gitFile } = treeOf(w)
    expect(gitFile).toBe(readFileSync(join(path, '.git'), 'utf8'))
    expect(events(w, 'refresh.failed')).toHaveLength(1)
    e.wake(APP, 'all')
    await w.time.pass(5 * MINUTE)
    expect(events(w, 'refresh')).toHaveLength(1)
  })
  test('runs again at once after the worktree and its result are gone', async () => {
    const { w, e } = await conflicting()
    w.journal.update(APP, 7, { work: aWork({ state: 'dropped' }) })
    w.fake.set(APP, 7, { rebase: 'ok' })
    e.wake(APP, [7])
    await w.time.pass(0)
    expect(events(w, 'clean_up')).toHaveLength(1)
    expect(w.fake.effects()).toEqual(['push a/app#7'])
  })
  test('that stops is tried again after growing gaps, from a fresh worktree', async () => {
    const w = aWorld()
    w.fake.addPr(APP, BEHIND, { rebase: 'stopped' })
    const e = await w.start()
    expect(e.status().repos[0]?.prs[0]?.line).toBe('blocked: the rebase ended as stopped')
    expect(w.types()).toContain('pr.blocked')
    await w.time.pass(0.5 * MINUTE)
    expect(events(w, 'refresh')).toHaveLength(1)
    await w.time.pass(0.5 * MINUTE)
    expect(events(w, 'refresh')).toHaveLength(2)
    await w.time.pass(1.5 * MINUTE)
    expect(events(w, 'refresh')).toHaveLength(2)
    w.fake.set(APP, 7, { rebase: 'ok' })
    await w.time.pass(0.5 * MINUTE)
    expect(w.fake.effects()).toEqual(['push a/app#7'])
    expect(w.worktrees()).toEqual([])
  })
  test('that is left out goes on without it', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true }, { rebase: 'not_rebased' })
    await w.start()
    expect(w.worktrees()).toEqual([])
    expect(w.fake.effects()).toEqual(['merge a/app#7'])
  })
  test('whose worktree cannot be made, because the head moved, starts again for the new head', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true })
    w.fake.beforeCall(({ method }) => {
      if (method === 'workspace' && w.fake.calls('workspace').length === 2) w.fake.moveHead(APP, 7)
    })
    await w.start()
    expect(events(w, 'refresh.failed')).toHaveLength(1)
    expect(w.fake.effects()).toEqual(['push a/app#7'])
    expect(w.worktrees()).toEqual([])
  })
  test('that could not be asked for is tried again', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true })
    let fails = true
    w.fake.beforeCall(({ method }) => { if (fails && method === 'workspace') throw new Error('timed out') })
    await w.start()
    expect(events(w, 'refresh.failed')).toHaveLength(1)
    fails = false
    await w.time.pass(MINUTE)
    expect(w.fake.effects()).toEqual(['push a/app#7'])
  })
})

describe('a worktree that was tampered with', () => {
  const tamper = (path: string) => { rmSync(join(path, '.git')); mkdirSync(join(path, '.git')) }
  test('is deleted before the forge is asked to clean up', async () => {
    const { w } = await conflicting()
    const path = treeOf(w).path
    tamper(path)
    let wasThere: readonly boolean[] = []
    w.fake.beforeCall(({ method }) => { if (method === 'workspace') wasThere = [...wasThere, existsSync(path)] })
    w.fake.change(APP, 7, { state: 'closed' })
    await w.time.pass(MINUTE)
    expect(wasThere).toEqual([false])
    expect(events(w, 'clean_up.done')).toHaveLength(1)
    expect(w.logged()).toEqual([expect.stringContaining('.git')])
  })
  test('is never pushed', async () => {
    const w = aWorld()
    w.fake.addPr(APP, { behindBase: true })
    let isDone = false
    w.fake.beforeCall(({ method }) => {
      const path = method === 'workspace' ? history(w).workspace?.path : undefined
      if (path === undefined || isDone) return
      isDone = true
      tamper(path)
    })
    await w.start()
    expect(isDone).toBe(true)
    expect(w.fake.effects()).toEqual([])
    expect(events(w, 'refresh.failed')).toMatchObject([{ reason: expect.stringContaining('.git') }])
    expect(w.worktrees()).toEqual([])
    await w.time.pass(5 * MINUTE)
    expect(w.fake.effects()).toEqual(['push a/app#7'])
  })
})

describe('the worktree', () => {
  test.each<[string, (w: World) => void]>([
    ['the PR is closed', (w) => w.fake.change(APP, 7, { state: 'closed' })],
    ['its head moved', (w) => { w.fake.moveHead(APP, 7) }],
    ['its work was dropped', (w) => w.journal.update(APP, 7, { work: aWork({ state: 'dropped' }) })],
    ['the repo is only watched and the PR changed', (w) => {
      w.config.saveRepos([w.watched(APP, { mode: 'watch-only' })])
      w.journal.update(APP, 7, { last: { signature: 'old', headSha: HEAD, baseBranch: 'main', outcome: 'blocked', unresolved: 0, retryAt: 0 } })
    }],
  ])('is discarded when %s, and the journal says first what goes', async (_, happens) => {
    const { w, e } = await conflicting()
    const path = treeOf(w).path
    w.fake.set(APP, 7, { rebase: 'not_rebased' })
    let journaled = false
    w.fake.beforeCall(({ method }) => {
      if (method !== 'workspace') return
      journaled ||= events(w, 'clean_up').some((e) => (e.data as { path: string }).path === path)
      expect(journaled).toBe(true)
    })
    happens(w)
    if (history(w).work !== null) e.wake(APP, [7])
    await w.time.pass(MINUTE)
    expect(existsSync(path)).toBe(false)
    expect(events(w, 'clean_up.done')).toHaveLength(1)
    expect(history(w)).toMatchObject({ workspace: null, work: null })
    expect(history(w).refreshed?.status).not.toBe('conflicts')
  })
  test('with a folder that nobody may write to is removed like any other', async () => {
    const { w } = await conflicting()
    const path = treeOf(w).path
    const locked = join(path, 'locked')
    mkdirSync(join(locked, 'deep'), { recursive: true })
    chmodSync(locked, 0o500)
    try {
      w.fake.change(APP, 7, { state: 'closed' })
      await w.time.pass(MINUTE)
      expect(existsSync(path)).toBe(false)
    } finally {
      if (existsSync(locked)) chmodSync(locked, 0o700)
    }
  })
  test('that cannot be removed is reported once with its path', async () => {
    const { w } = await conflicting()
    const path = treeOf(w).path
    w.fake.setRefusesToLeave(true)
    w.fake.change(APP, 7, { state: 'closed' })
    await w.time.pass(30 * MINUTE)
    const problems = w.journal.since(0, ['repo.problem'])
    expect(problems).toMatchObject([{ pr: 7, reason: expect.stringContaining(path) }])
    expect(events(w, 'pr.closed')).toHaveLength(1)
    w.fake.setRefusesToLeave(false)
    await w.time.pass(60 * MINUTE)
    expect(existsSync(path)).toBe(false)
  })
})
