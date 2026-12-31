import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { BRANCH, githubClone, type GithubClone } from '../../fakes/github-clone.js'
import { mustHave } from '../../fakes/must-have.js'

const GONE = 'e'.repeat(40)
const SCRIPT = join(import.meta.dirname, '../../../vendor/babysit-prs/references/pr-branch.sh')

const started = async (g: GithubClone): Promise<string> => {
  const { path, status, detail } = await g.ask('start', g.head)
  if (path === null || status !== 'ok') throw new Error(detail)
  return path
}
// As another session would, in a folder of its own.
const startElsewhere = (g: GithubClone): string => {
  const elsewhere = join(g.gh.folder, 'elsewhere')
  const env = { ...g.gh.env, PR_WORKTREES: elsewhere }
  g.gh.run('bash', [SCRIPT, 'start', '7'], g.clone, env)
  return elsewhere
}

describe('start', () => {
  test('makes a worktree at the head, under the folder', async () => {
    const g = githubClone()
    const { status, path, headSha } = await g.ask('start', g.head)
    expect([status, headSha]).toEqual(['ok', g.head])
    expect(path?.startsWith(`${realpathSync(g.folder)}/`)).toBe(true)
    expect(readFileSync(join(mustHave(path, 'the worktree'), 'button.txt'), 'utf8')).toBe('button\n')
  })
  test('uses the worktree again, with what was done in it, and never marks it as kept', async () => {
    const g = githubClone()
    const path = await started(g)
    const mine = g.change(path, 'fix.txt', 'x')
    const reads = g.reads()
    expect(await g.ask('start', g.head)).toMatchObject({ status: 'ok', path, headSha: mine })
    expect(g.reads()).toBe(reads)
    expect((await g.ask('discard', g.head)).status).toBe('ok')
    expect(g.worktrees()).toEqual([])
  })
  test('at another head than expected: stops, and the new worktree is gone', async () => {
    const g = githubClone()
    expect(await g.ask('start', GONE)).toMatchObject({ status: 'stopped', path: null, headSha: null, detail: expect.stringContaining(g.head) })
    expect(g.worktrees()).toEqual([])
    expect(g.git(g.clone, 'worktree', 'list').split('\n')).toHaveLength(1)
  })
  test('with a worktree of an older head: stops', async () => {
    const g = githubClone()
    const path = await started(g)
    const moved = g.commit(BRANCH, { 'more.txt': 'more\n' })
    expect(await g.ask('start', moved)).toMatchObject({ status: 'stopped', path })
    expect((await g.ask('discard', moved)).status).toBe('ok')
    expect(await g.ask('start', moved)).toMatchObject({ status: 'ok', headSha: moved })
  })
  test('with a worktree elsewhere: it is somebody else’s, and nothing touches it', async () => {
    const g = githubClone()
    const elsewhere = startElsewhere(g)
    for (const op of ['start', 'rebase', 'push', 'leave', 'discard'] as const)
      expect(await g.ask(op, g.head)).toMatchObject({ status: 'stopped', path: null, detail: expect.stringContaining('elsewhere') })
    expect(existsSync(elsewhere)).toBe(true)
    expect(g.git(g.clone, 'worktree', 'list').split('\n')).toHaveLength(2)
    // The script would leave this mark if it was asked to start.
    const records = join(g.clone, '.git/worktrees')
    expect(readdirSync(records).some((name) => existsSync(join(records, name, 'pr-branch-keep')))).toBe(false)
  })
  test('after somebody deleted the folder', async () => {
    const g = githubClone()
    rmSync(await started(g), { recursive: true })
    const { status, path } = await g.ask('start', g.head)
    expect(status).toBe('ok')
    expect(existsSync(join(mustHave(path, 'the worktree'), 'button.txt'))).toBe(true)
  })
  test('the script’s reason to stop is the detail', async () => {
    const g = githubClone()
    g.tell({ state: 'CLOSED' })
    expect(await g.ask('start', g.head)).toEqual({ status: 'stopped', path: null, headSha: null, detail: 'PR 7 is CLOSED' })
  })
  test('a folder inside the clone is refused', async () => {
    const g = githubClone()
    const { signal } = new AbortController()
    const request = { repo: 'octo/app', path: g.clone, pr: 7, folder: join(g.clone, 'trees'), op: 'start', expectSha: g.head } as const
    expect((await g.gh.forge.workspace(request, signal)).status).toBe('stopped')
  })
  test('a clone that is gone is an error that names it', async () => {
    const g = githubClone()
    rmSync(g.clone, { recursive: true })
    await expect(g.ask('start', g.head)).rejects.toThrow(g.clone)
  })
})

// Not every machine has jj.
const hasJj = (process.env['PATH'] ?? '').split(':').some((folder) => existsSync(join(folder, 'jj')))
test.skipIf(!hasJj)('a jj clone without a .git of its own', async () => {
  const g = githubClone()
  const jjClone = join(g.gh.folder, 'jj-clone')
  const url = g.git(g.clone, 'remote', 'get-url', 'origin')
  g.gh.run('jj', ['git', 'clone', '--no-colocate', url, jjClone], g.gh.folder, g.gh.env)
  const ask = (op: 'start' | 'leave') =>
    g.gh.forge.workspace({ repo: 'octo/app', path: jjClone, pr: 7, folder: g.folder, op, expectSha: g.head }, g.gh.signal)
  const { status, path } = await ask('start')
  expect(status).toBe('ok')
  expect((await ask('start')).path).toBe(path)
  expect((await ask('leave')).status).toBe('ok')
  expect(g.worktrees()).toEqual([])
})

describe('rebase', () => {
  test('onto the new base', async () => {
    const g = githubClone()
    const path = await started(g)
    const base = g.commit('main', { 'app.txt': 'two\n' })
    const { status, headSha } = await g.ask('rebase', g.head)
    expect(status).toBe('ok')
    expect(g.git(path, 'rev-parse', 'HEAD')).toBe(headSha)
    expect(g.git(path, 'merge-base', 'HEAD', base)).toBe(base)
  })
  test('with conflicts', async () => {
    const g = githubClone()
    const path = await started(g)
    g.commit('main', { 'button.txt': 'other\n' })
    expect(await g.ask('rebase', g.head)).toMatchObject({ status: 'conflicts', path, detail: expect.stringContaining('conflicts') })
    expect(g.git(path, 'status', '--porcelain')).toContain('AA button.txt')
  })
  test('is left out if other PRs are based on this one', async () => {
    const g = githubClone()
    await started(g)
    g.commit('main', { 'app.txt': 'two\n' })
    g.gh.answer('pr list', { json: [{ number: 9 }] })
    expect(await g.ask('rebase', g.head)).toMatchObject({ status: 'not_rebased', headSha: g.head, detail: expect.stringContaining('#9') })
  })
})

describe('push', () => {
  test('pushes, and tells the new head', async () => {
    const g = githubClone()
    const mine = g.change(await started(g), 'fix.txt', 'x')
    expect(await g.ask('push', g.head)).toMatchObject({ status: 'ok', headSha: mine, detail: expect.stringContaining(`pushed ${mine}`) })
    expect(g.tip(BRANCH)).toBe(mine)
  })
  test('turns auto-merge off first', async () => {
    const g = githubClone()
    g.change(await started(g), 'fix.txt', 'x')
    g.tell({ autoMergeRequest: { enabledAt: '2026-12-30T10:00:00Z' } })
    expect((await g.ask('push', g.head)).status).toBe('ok')
    expect(g.gh.writes().map((c) => c.args)).toEqual([['pr', 'merge', '7', '--disable-auto']])
  })
  test('stops if somebody pushed in the meantime', async () => {
    const g = githubClone()
    g.change(await started(g), 'fix.txt', 'x')
    const moved = g.commit(BRANCH, { 'more.txt': 'more\n' })
    expect((await g.ask('push', g.head)).status).toBe('stopped')
    expect(g.tip(BRANCH)).toBe(moved)
  })
  test('no hook of the PR runs', async () => {
    const g = githubClone()
    const mark = join(g.gh.folder, 'hook-ran')
    g.git(g.clone, 'config', 'core.hooksPath', '.husky')
    const hook = `#!/bin/sh\ntouch '${mark}'\n`
    const head = g.commit(BRANCH, Object.fromEntries(['pre-push', 'post-checkout', 'pre-rebase', 'post-rewrite'].map((h) => [`.husky/${h}`, hook])))
    const { path, status } = await g.ask('start', head)
    expect([status, existsSync(mark)]).toEqual(['ok', false])
    g.change(mustHave(path, 'the worktree'), 'fix.txt', 'x')
    g.commit('main', { 'app.txt': 'two\n' })
    // The test's own commits run the hooks.
    rmSync(mark, { force: true })
    expect((await g.ask('rebase', head)).status).toBe('ok')
    expect((await g.ask('push', head)).status).toBe('ok')
    expect(existsSync(mark)).toBe(false)
  })
})

test('a file watcher that the clone names never runs', async () => {
  const g = githubClone()
  const mark = join(g.gh.folder, 'watcher-ran')
  const watcher = join(g.gh.folder, 'watcher')
  writeFileSync(watcher, `#!/bin/sh\ntouch '${mark}'\n`, { mode: 0o755 })
  g.git(g.clone, 'config', 'core.fsmonitor', watcher)
  // The test's own commands run it, so it is a real one.
  const wasRun = () => {
    const ran = existsSync(mark)
    rmSync(mark, { force: true })
    return ran
  }
  g.git(g.clone, 'status')
  expect(wasRun()).toBe(true)

  const path = await started(g)
  expect(wasRun()).toBe(false)
  g.change(path, 'fix.txt', 'x')
  g.commit('main', { 'list.txt': 'b\n' })
  expect(wasRun()).toBe(true)
  expect((await g.ask('rebase', g.head)).status).toBe('ok')
  expect(wasRun()).toBe(false)
  const { status, headSha } = await g.ask('push', g.head)
  expect([status, wasRun()]).toEqual(['ok', false])
  expect((await g.ask('leave', mustHave(headSha, 'the pushed commit'))).status).toBe('ok')
  expect(wasRun()).toBe(false)
})

describe('rebase and push', () => {
  test.each(['rebase', 'push'] as const)('%s with another head than expected: nothing runs', async (op) => {
    const g = githubClone()
    const path = await started(g)
    g.change(path, 'fix.txt', 'x')
    const reads = g.reads()
    expect(await g.ask(op, GONE)).toMatchObject({ status: 'stopped', path })
    expect(g.reads()).toBe(reads)
    expect(g.tip(BRANCH)).toBe(g.head)
  })
  test.each(['rebase', 'push'] as const)('%s without a worktree', async (op) => {
    const g = githubClone()
    expect(await g.ask(op, g.head)).toMatchObject({ status: 'stopped', path: null })
  })
})

describe('leave and discard', () => {
  test('without a worktree there is nothing to do', async () => {
    const g = githubClone()
    expect(await g.ask('leave', GONE)).toMatchObject({ status: 'ok', path: null })
    expect(await g.ask('discard', GONE)).toMatchObject({ status: 'ok', path: null })
  })
  test('leave keeps what was not pushed; discard does not. Neither looks at the expected head', async () => {
    const g = githubClone()
    const path = await started(g)
    g.change(path, 'fix.txt', 'x')
    expect(await g.ask('leave', GONE)).toMatchObject({ status: 'stopped', path, detail: expect.stringContaining('fix: fix.txt') })
    expect(existsSync(path)).toBe(true)
    expect(await g.ask('discard', GONE)).toMatchObject({ status: 'ok', path: null, headSha: null })
    expect(g.worktrees()).toEqual([])
  })
})

test('the owner’s checkout, branches and stashes stay as they are', async () => {
  const g = githubClone()
  g.git(g.clone, 'checkout', '-q', BRANCH)
  writeFileSync(join(g.clone, 'app.txt'), 'stashed\n')
  g.git(g.clone, 'stash')
  writeFileSync(join(g.clone, 'app.txt'), 'unsaved\n')
  mkdirSync(join(g.clone, 'notes'))
  writeFileSync(join(g.clone, 'notes/a.txt'), 'mine\n')
  writeFileSync(join(g.clone, 'staged.txt'), 'staged\n')
  g.git(g.clone, 'add', 'staged.txt')
  g.commit('main', { 'list.txt': 'b\n' })
  const before = g.ownersView()

  g.change(await started(g), 'fix.txt', 'x')
  expect((await g.ask('rebase', g.head)).status).toBe('ok')
  const pushed = await g.ask('push', g.head)
  expect(pushed).toMatchObject({ status: 'ok', headSha: g.tip(BRANCH) })
  expect((await g.ask('leave', mustHave(pushed.headSha, 'the pushed commit'))).status).toBe('ok')

  expect(g.ownersView()).toEqual(before)
  expect(g.worktrees()).toEqual([])
})
