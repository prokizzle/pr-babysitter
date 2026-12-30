// A process that a check command started can leave its process group and live on. Then it could change the worktree
// after it was looked at, or point git to settings that name a program.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { afterEach, expect, test } from 'vitest'
import { runCheck } from '../../src/daemon/check-command.js'
import { commitWork } from '../../src/daemon/commit.js'
import { guardWorktree, WorktreeTampered } from '../../src/daemon/worktree-guard.js'
import { endLeftover } from '../fakes/leftover.js'
import { isAlive } from '../fakes/plugin-host.js'
import { aWorktree } from '../fakes/worktree.js'

const SCRIPT = join(import.meta.dirname, '../fakes/outlives.pl')
let left: readonly { readonly pid: number; readonly tree: string }[] = []
afterEach(() => {
  for (const { pid, tree } of left) endLeftover(pid, tree)
  left = []
})

const checked = async (when: 'now' | 'later') => {
  const w = aWorktree()
  w.git('update-index', '--add', '--cacheinfo', `160000,${w.start},lib`)
  w.git('commit', '-q', '-m', 'feat: add lib')
  mkdirSync(join(w.tree, 'lib'))
  w.plant('build/evil')
  w.write('src/a.ts', 'checked\n')
  const command = `/usr/bin/perl '${SCRIPT}' '${w.tree}' ${when}`
  const result = await runCheck({ command, cwd: w.tree, sandbox: true, extraWritable: [], limitMs: 20_000 })
  const pid = Number(readFileSync(join(w.tree, 'build/pid'), 'utf8'))
  left = [...left, { pid, tree: w.tree }]
  expect(result.passed).toBe(true)
  return { ...w, pid, text: () => readFileSync(join(w.tree, 'src/a.ts'), 'utf8') }
}

test('one that waits with its changes changes nothing, and what was checked is committed', async () => {
  const w = await checked('later')
  await guardWorktree(w.tree, w.gitFile, ['src/a.ts'])
  writeFileSync(join(w.tree, 'build/go'), '')
  await wait(500)
  expect(w.text()).toBe('checked\n')
  expect(isAlive(w.pid)).toBe(false)
  expect(await commitWork(w.tree, w.gitFile, [{ message: 'fix: a', paths: ['src/a.ts'] }])).toMatchObject({ status: 'done' })
  expect(w.git('show', 'HEAD:src/a.ts')).toBe('checked')
  expect(existsSync(w.mark)).toBe(false)
}, 30_000)

test('one that never stops is ended before the result is there, and what it planted is found', async () => {
  const w = await checked('now')
  const text = w.text()
  expect(text).toContain('changed later')
  await wait(300)
  expect(w.text()).toBe(text)
  expect(isAlive(w.pid)).toBe(false)
  await expect(commitWork(w.tree, w.gitFile, [{ message: 'fix: a', paths: ['src/a.ts'] }])).rejects.toThrow(WorktreeTampered)
  expect(existsSync(w.mark)).toBe(false)
}, 30_000)
