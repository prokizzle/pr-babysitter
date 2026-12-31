// What somebody can leave in the git data of a worktree, which is in the clone, so that git runs it later. Everything
// here is real git.
import { spawnSync } from 'node:child_process'
import { appendFileSync, cpSync, existsSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { commitWork } from '../../src/daemon/commit.js'
import { sharedGitOf } from '../../src/daemon/git-data.js'
import { guardWorktree, WorktreeTampered } from '../../src/daemon/worktree-guard.js'
import { aWorktree } from '../fakes/worktree.js'

type Tree = ReturnType<typeof aWorktree>
const TODO = 'rebase-merge/git-rebase-todo'
const dataOf = (w: Tree) => join(w.clone, '.git/worktrees/tree')

// A worktree in which a rebase stopped at conflicts, and an agent has resolved them.
const resolved = () => {
  const w = aWorktree()
  const onto = w.commitIn(w.clone, { 'src/a.ts': 'of main\n' })
  w.commitIn(w.tree, { 'src/a.ts': 'of the PR\n' })
  expect(spawnSync('git', ['rebase', '-q', onto], { cwd: w.tree, stdio: 'ignore' }).status).not.toBe(0)
  const own = w.ownNow()
  w.write('src/a.ts', 'of both\n')
  return { w, own, commits: [{ message: 'fix: a', paths: ['src/a.ts'] }] }
}

const expectTampered = async (w: Tree, own: Tree['own'], file: string) => {
  const commits = [{ message: 'fix: a', paths: ['src/a.ts'] }]
  for (const use of [() => commitWork(own, commits), () => guardWorktree(own, ['src/a.ts'])]) {
    const error = await use().then(() => null, (e: unknown) => e)
    expect(existsSync(w.mark), 'the planted program ran').toBe(false)
    expect(error).toBeInstanceOf(WorktreeTampered)
    expect(String(error)).toContain(file)
  }
}

test('without a change, the rebase goes on', async () => {
  const { own, commits, w } = resolved()
  expect(await commitWork(own, commits)).toMatchObject({ status: 'done' })
  expect(w.git('show', 'HEAD:src/a.ts')).toBe('of both')
})

test('a command that was added to the rebase never runs', async () => {
  const { w, own } = resolved()
  appendFileSync(join(dataOf(w), TODO), `exec '${w.program}'\n`)
  await expectTampered(w, own, TODO)
})

test('another configuration, to which `commondir` leads, is never read', async () => {
  const w = aWorktree()
  const own = w.ownNow()
  const copy = join(w.root, 'copy')
  cpSync(join(w.clone, '.git'), copy, { recursive: true })
  appendFileSync(join(copy, 'config'), `[filter "x"]\n\tclean = '${w.program}'\n`)
  writeFileSync(join(dataOf(w), 'commondir'), `${copy}\n`)
  w.write('.gitattributes', '* filter=x\n')
  w.write('src/a.ts', 'changed\n')
  await expectTampered(w, own, 'commondir')
})

describe('is found', () => {
  test.each<[string, string, (data: string) => void]>([
    ['another HEAD', 'HEAD', (data) => writeFileSync(join(data, 'HEAD'), 'ref: refs/heads/main\n')],
    ['a new state of git', 'MERGE_HEAD', (data) => writeFileSync(join(data, 'MERGE_HEAD'), 'x\n')],
    ['a file of the rebase that is gone', TODO, (data) => rmSync(join(data, TODO))],
    ['a file that became a link to the same content', TODO, (data) => {
      renameSync(join(data, TODO), join(data, '../todo'))
      symlinkSync('../../todo', join(data, TODO))
    }],
    ['a folder that became a link', 'rebase-merge', (data) => {
      renameSync(join(data, 'rebase-merge'), join(data, '../moved'))
      symlinkSync('../moved', join(data, 'rebase-merge'))
    }],
    ['a configuration for this worktree alone', 'config.worktree', (data) => writeFileSync(join(data, 'config.worktree'), '')],
    ['that all of it is gone', 'commondir', (data) => rmSync(data, { recursive: true })],
  ])('%s', async (_, file, tamper) => {
    const { w, own } = resolved()
    tamper(dataOf(w))
    await expect(guardWorktree(own, [])).rejects.toThrow(file)
  })
  test('nothing if git only looked', async () => {
    const { w, own } = resolved()
    for (const args of [['status'], ['diff'], ['log', '-1'], ['add', '--intent-to-add', '.']]) w.git(...args)
    await guardWorktree(own, [])
  })
  // Its socket and its folder are in the git data of the worktree, and stay there while it runs.
  test('nothing if git started its file watcher', async () => {
    const { w, own } = resolved()
    try {
      w.git('-c', 'core.fsmonitor=true', 'status')
      expect(existsSync(join(dataOf(w), 'fsmonitor--daemon.ipc'))).toBe(true)
      expect(existsSync(join(dataOf(w), 'fsmonitor--daemon'))).toBe(true)
      writeFileSync(join(dataOf(w), 'fsmonitor--daemon/cookies/1'), '')
      await guardWorktree(own, [])
    } finally {
      w.git('fsmonitor--daemon', 'stop')
    }
  })
  test.each(['fsmonitor--daemon.ipc2', 'fsmonitor--daemon2', 'fsmonitor', 'my-fsmonitor--daemon'])('a file that only has a name like the one of the file watcher: %s', async (name) => {
    const { w, own } = resolved()
    writeFileSync(join(dataOf(w), name), '')
    await expect(guardWorktree(own, [])).rejects.toThrow(name)
  })
  test('only a changed link when no state was recorded', async () => {
    const { w, own } = resolved()
    writeFileSync(join(dataOf(w), 'HEAD'), readFileSync(join(dataOf(w), 'ORIG_HEAD')))
    await guardWorktree({ ...own, gitState: null }, [])
    writeFileSync(join(dataOf(w), 'gitdir'), '/elsewhere/.git\n')
    await expect(guardWorktree({ ...own, gitState: null }, [])).rejects.toThrow('gitdir')
  })
})

test('the git folder that must be closed is the real one of the clone', () => {
  const w = aWorktree()
  expect(sharedGitOf(w.own)).toBe(join(w.clone, '.git'))
  expect(() => sharedGitOf({ ...w.own, gitFile: 'x' })).toThrow('does not say where')
})
