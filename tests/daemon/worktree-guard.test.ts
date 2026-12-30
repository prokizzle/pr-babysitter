// What an agent can leave in its folder so that git runs it later. Everything here is real git.
import { cpSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { runCheck } from '../../src/daemon/check-command.js'
import { guardWorktree, removeIfTampered, WorktreeTampered } from '../../src/daemon/worktree-guard.js'
import { aWorktree } from '../fakes/worktree.js'

type Tree = ReturnType<typeof aWorktree>
const guard = (w: Tree, ...returned: readonly string[]) => guardWorktree(w.tree, w.gitFile, returned)
const expectTampered = (w: Tree, ...returned: readonly string[]) => {
  expect(() => guard(w, ...returned)).toThrow(WorktreeTampered)
  expect(existsSync(w.mark)).toBe(false)
}
const asSubmodule = (w: Tree, path: string) => w.git('update-index', '--add', '--cacheinfo', `160000,${w.start},${path}`)

test('a worktree with changes, new files and ignored files passes', () => {
  const w = aWorktree()
  w.write('src/a.ts', 'changed\n')
  w.write('new/deep/b.ts', 'new\n')
  w.write('build/out.js', 'x\n')
  symlinkSync('/nowhere', join(w.tree, 'link'))
  expect(() => guard(w, 'src/a.ts', 'new/deep/b.ts')).not.toThrow()
})

describe('the .git of the worktree', () => {
  const git = (w: Tree) => join(w.tree, '.git')
  const elsewhere = (w: Tree) => {
    w.plant('build/repo')
    const found = join(w.root, 'planted')
    renameSync(join(w.tree, 'build/repo/.git'), found)
    return found
  }
  test.each<[string, (w: Tree) => void]>([
    ['with other content', (w) => writeFileSync(git(w), `gitdir: ${elsewhere(w)}\n`)],
    ['with one more line', (w) => writeFileSync(git(w), `${w.gitFile}\n`)],
    ['that is a folder', (w) => { const planted = elsewhere(w); rmSync(git(w)); cpSync(planted, git(w), { recursive: true }) }],
    ['that is a link to a folder', (w) => { const planted = elsewhere(w); rmSync(git(w)); symlinkSync(planted, git(w)) }],
    ['that is a link to a file with the same content', (w) => {
      writeFileSync(join(w.root, 'copy'), w.gitFile)
      rmSync(git(w))
      symlinkSync(join(w.root, 'copy'), git(w))
    }],
    ['that is gone', (w) => rmSync(git(w))],
  ])('%s is found', (_, tamper) => {
    const w = aWorktree()
    tamper(w)
    expectTampered(w)
  })
  test('is found when the whole folder is a link', () => {
    const w = aWorktree()
    renameSync(w.tree, `${w.tree}-2`)
    symlinkSync(`${w.tree}-2`, w.tree)
    expectTampered(w)
  })
})

describe('another repository in the worktree', () => {
  test('is a danger: git status runs what its settings name', () => {
    const w = aWorktree()
    w.plant('lib')
    asSubmodule(w, 'lib')
    w.git('status', '--porcelain')
    expect(existsSync(w.mark)).toBe(true)
  })
  test.each<[string, string, readonly string[], (w: Tree) => void]>([
    ['in a folder that is not ignored', 'new/lib', [], () => {}],
    ['in a folder that is named like a pattern', ':(top)build', [], () => {}],
    ['in a folder with files of the PR', 'src', [], () => {}],
    ['at a submodule entry', 'lib', [], (w) => asSubmodule(w, 'lib')],
    ['at a submodule entry that is also ignored', 'build/lib', [], (w) => asSubmodule(w, 'build/lib')],
    ['below a submodule entry', 'build/lib/deep', [], (w) => asSubmodule(w, 'build/lib')],
    ['at a returned path', 'build/lib', ['build/lib'], () => {}],
    ['below a returned path', 'build/lib', ['./build/'], () => {}],
    ['above a returned path', 'build/lib', ['build/lib/a.ts'], () => {}],
  ])('is found %s', (_, path, returned, prepare) => {
    const w = aWorktree()
    w.plant(path)
    prepare(w)
    expectTampered(w, ...returned)
  })
  test('is found also when its .git is a file or a link, or is written in capitals', () => {
    const w = aWorktree()
    w.write('new/.git', 'gitdir: /elsewhere\n')
    expectTampered(w)
    rmSync(join(w.tree, 'new/.git'))
    symlinkSync(w.clone, join(w.tree, 'new/.git'))
    expectTampered(w)
    unlinkSync(join(w.tree, 'new/.git'))
    mkdirSync(join(w.tree, 'new/.GIT'))
    expectTampered(w)
  })
  test('is allowed in an ignored build folder', () => {
    const w = aWorktree()
    w.plant('build/deps/lib')
    expect(() => guard(w, 'src/a.ts')).not.toThrow()
    w.git('status', '--porcelain', '--ignore-submodules=none')
    expect(existsSync(w.mark)).toBe(false)
  })
  test('is named in the error', () => {
    const w = aWorktree()
    w.plant('new/lib')
    expect(() => guard(w)).toThrow('new/lib/.git')
  })
})

test.each([true, false])('what a check command plants is caught afterwards, with sandbox = %s', async (sandbox) => {
  const w = aWorktree()
  asSubmodule(w, 'lib')
  expect(() => guard(w)).not.toThrow()
  const command = `git init -q --template= lib && git -C lib config core.fsmonitor '${w.program}'`
  expect(await runCheck({ command, cwd: w.tree, sandbox, limitMs: 20_000 })).toMatchObject({ passed: true })
  expectTampered(w)
}, 30_000)

describe('a folder', () => {
  test('that was tampered with is deleted, and nothing outside of it', () => {
    const w = aWorktree()
    symlinkSync(w.clone, join(w.tree, 'way-out'))
    w.plant('new/lib')
    expect(removeIfTampered(w.tree, w.gitFile)).toContain('new/lib/.git')
    expect(existsSync(w.tree)).toBe(false)
    expect(existsSync(join(w.clone, 'app.txt'))).toBe(true)
  })
  test('that is as it should be, or is gone, is left alone', () => {
    const w = aWorktree()
    expect(removeIfTampered(w.tree, w.gitFile)).toBeNull()
    expect(existsSync(w.tree)).toBe(true)
    expect(removeIfTampered(join(w.root, 'gone'), w.gitFile)).toBeNull()
  })
})
