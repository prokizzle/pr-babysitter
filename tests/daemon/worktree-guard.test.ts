// What an agent can leave in its folder so that git runs it later. Everything here is real git.
import { chmodSync, cpSync, existsSync, mkdirSync, renameSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { runCheck } from '../../src/daemon/check-command.js'
import { guardWorktree, removeIfTampered, WorktreeTampered } from '../../src/daemon/worktree-guard.js'
import { aWorktree } from '../fakes/worktree.js'

type Tree = ReturnType<typeof aWorktree>
const guard = (w: Tree, ...returned: readonly string[]) => guardWorktree(w.tree, w.gitFile, returned)
const expectTampered = async (w: Tree, ...returned: readonly string[]) => {
  await expect(guard(w, ...returned)).rejects.toThrow(WorktreeTampered)
  expect(existsSync(w.mark)).toBe(false)
}
const asSubmodule = (w: Tree, path: string) => w.git('update-index', '--add', '--cacheinfo', `160000,${w.start},${path}`)

test('a worktree with changes, new files and ignored files passes', async () => {
  const w = aWorktree()
  w.write('src/a.ts', 'changed\n')
  w.write('new/deep/b.ts', 'new\n')
  w.write('build/out.js', 'x\n')
  symlinkSync('/nowhere', join(w.tree, 'link'))
  await guard(w, 'src/a.ts', 'new/deep/b.ts')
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
  ])('%s is found', async (_, tamper) => {
    const w = aWorktree()
    tamper(w)
    await expectTampered(w)
  })
  test('is found when the whole folder is a link', async () => {
    const w = aWorktree()
    renameSync(w.tree, `${w.tree}-2`)
    symlinkSync(`${w.tree}-2`, w.tree)
    await expectTampered(w)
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
  ])('is found %s', async (_, path, returned, prepare) => {
    const w = aWorktree()
    w.plant(path)
    prepare(w)
    await expectTampered(w, ...returned)
  })
  test('is found also when its .git is a file or a link, or is written in capitals', async () => {
    const w = aWorktree()
    w.write('new/.git', 'gitdir: /elsewhere\n')
    await expectTampered(w)
    rmSync(join(w.tree, 'new/.git'))
    symlinkSync(w.clone, join(w.tree, 'new/.git'))
    await expectTampered(w)
    unlinkSync(join(w.tree, 'new/.git'))
    mkdirSync(join(w.tree, 'new/.GIT'))
    await expectTampered(w)
  })
  test('is allowed in an ignored build folder', async () => {
    const w = aWorktree()
    w.plant('build/deps/lib')
    await guard(w, 'src/a.ts')
    w.git('status', '--porcelain', '--ignore-submodules=none')
    expect(existsSync(w.mark)).toBe(false)
  })
  test('is named in the error', async () => {
    const w = aWorktree()
    w.plant('new/lib')
    await expect(guard(w)).rejects.toThrow('new/lib/.git')
  })
})

test.each([true, false])('what a check command plants is caught afterwards, with sandbox = %s', async (sandbox) => {
  const w = aWorktree()
  asSubmodule(w, 'lib')
  await guard(w)
  const command = `git init -q --template= lib && git -C lib config core.fsmonitor '${w.program}'`
  expect(await runCheck({ command, cwd: w.tree, sandbox, extraWritable: [], limitMs: 20_000 })).toMatchObject({ passed: true })
  await expectTampered(w)
}, 30_000)

describe('a folder', () => {
  test('that was tampered with is deleted, and nothing outside of it', async () => {
    const w = aWorktree()
    symlinkSync(w.clone, join(w.tree, 'way-out'))
    w.plant('new/lib')
    expect(await removeIfTampered(w.tree, w.gitFile)).toContain('new/lib/.git')
    expect(existsSync(w.tree)).toBe(false)
    expect(existsSync(join(w.clone, 'app.txt'))).toBe(true)
  })
  test('that is as it should be, or is gone, is left alone', async () => {
    const w = aWorktree()
    expect(await removeIfTampered(w.tree, w.gitFile)).toBeNull()
    expect(existsSync(w.tree)).toBe(true)
    expect(await removeIfTampered(join(w.root, 'gone'), w.gitFile)).toBeNull()
  })
  test.each(['000', '300', '500'])('with a repository and a folder with the permissions %s is deleted too', async (mode) => {
    const w = aWorktree()
    const locked = join(w.tree, 'locked')
    w.write('locked/deep/file', 'x\n')
    w.plant('new/lib')
    chmodSync(locked, Number.parseInt(mode, 8))
    try {
      expect(await removeIfTampered(w.tree, w.gitFile)).toMatch(/new\/lib\/\.git|locked cannot be read/)
      expect(existsSync(w.tree)).toBe(false)
    } finally {
      if (existsSync(locked)) chmodSync(locked, 0o700)
    }
  })
})

test('the walk of a large worktree leaves the program free to do other things', async () => {
  const w = aWorktree()
  for (let folder = 0; folder < 500; folder++) {
    mkdirSync(join(w.tree, `build/${folder}`), { recursive: true })
    for (let file = 0; file < 100; file++) writeFileSync(join(w.tree, `build/${folder}/${file}`), '')
  }
  const began = performance.now()
  let last = began
  let longest = 0
  let ticks = 0
  const tick = () => {
    const now = performance.now()
    longest = Math.max(longest, now - last)
    last = now
    ticks += 1
  }
  const timer = setInterval(tick, 1)
  try {
    await guard(w)
    tick()
  } finally {
    clearInterval(timer)
  }
  // A share of the whole time, so that a busy machine makes no difference.
  expect(ticks).toBeGreaterThan(10)
  expect(longest / (last - began)).toBeLessThan(0.5)
}, 60_000)
