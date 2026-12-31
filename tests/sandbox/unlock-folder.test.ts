import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, linkSync, mkdirSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, expect, test } from 'vitest'
import { unlockFolder } from '../../src/sandbox/unlock-folder.js'
import { aWorktree } from '../fakes/worktree.js'

const run = (program: string, ...args: readonly string[]) => execFileSync(program, args, { stdio: 'pipe' })
const chflags = (path: string) => run('/usr/bin/chflags', 'uchg', path)
const forbid = (path: string, what: string) => run('/bin/chmod', '+a', `everyone deny ${what}`, path)

// Runs before the temporary folder is removed, which a test that failed would stop. From the outside to the inside.
let locked: readonly string[] = []
afterEach(() => {
  for (const folder of locked.filter((f) => existsSync(f))) {
    // A rule can stop the first of the three, and the mark the second.
    for (const [program, what] of [['/usr/bin/chflags', 'nouchg'], ['/bin/chmod', '-N'], ['/usr/bin/chflags', 'nouchg']] as const)
      spawnSync(program, [what, folder])
    chmodSync(folder, 0o700)
    if (existsSync(join(folder, 'file'))) run('/usr/bin/chflags', 'nouchg', join(folder, 'file'))
  }
  locked = []
})

const LOCKS: readonly (readonly [string, (folder: string) => void])[] = [
  ['has no permissions', (f) => chmodSync(f, 0)],
  ['can only be read', (f) => chmodSync(f, 0o500)],
  ['cannot be changed', chflags],
  ['has a file that cannot be changed', (f) => chflags(join(f, 'file'))],
  ['has a rule against reading it', (f) => forbid(f, 'list,search')],
  ['has a rule against going into it', (f) => forbid(f, 'search')],
  ['has that rule and a file that cannot be changed', (f) => { chflags(join(f, 'file')); forbid(f, 'search') }],
  ['has a rule against reading what it is', (f) => forbid(f, 'readattr,readextattr,readsecurity')],
  ['has a file with a rule against reading what it is', (f) => forbid(join(f, 'file'), 'readattr,readextattr,readsecurity')],
  ['has a rule against deleting in it', (f) => forbid(f, 'delete_child')],
  ['has all of it', (f) => { forbid(f, 'list,delete_child,delete'); chmodSync(f, 0); chflags(f) }],
]

test.each(LOCKS)('git can remove a worktree with a folder that %s', async (_, lock) => {
  const w = aWorktree()
  const [outer, inner] = [join(w.tree, 'one'), join(w.tree, 'one/two')]
  locked = [outer, inner]
  for (const folder of ['one', 'one/two']) w.write(`${folder}/file`, 'x\n')
  for (const folder of [inner, outer]) lock(folder)
  await unlockFolder(w.tree)
  w.inClone('worktree', 'remove', '-f', '-f', w.tree)
  expect(existsSync(w.tree)).toBe(false)
})

test('nothing outside the folder is changed', async () => {
  const w = aWorktree()
  const outside = join(w.root, 'outside')
  mkdirSync(outside)
  writeFileSync(join(outside, 'file'), 'x')
  chmodSync(join(outside, 'file'), 0o400)
  // As a package manager does it with its store.
  linkSync(join(outside, 'file'), join(w.tree, 'hard'))
  symlinkSync(outside, join(w.tree, 'soft'))
  chmodSync(outside, 0o500)
  locked = [outside]
  await unlockFolder(w.tree)
  expect(statSync(outside).mode & 0o777).toBe(0o500)
  expect(statSync(join(outside, 'file')).mode & 0o777).toBe(0o400)
})

test('a folder that is gone is no error', async () => unlockFolder('/nowhere/at/all'))
