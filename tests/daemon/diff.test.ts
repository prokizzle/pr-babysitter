// The diff of two commits of a real repository, and what a resolution of conflicts changed in it.
import { execFileSync } from 'node:child_process'
import { mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, test } from 'vitest'
import { changedByResolution, diffBetween, pathsOf, renamesBetween, textAt } from '../../src/daemon/diff.js'
import { afterwards } from '../fakes/babysit.js'

const aRepo = () => {
  const root = mkdtempSync(join(tmpdir(), 'diff-'))
  afterwards(async () => rmSync(root, { recursive: true, force: true }))
  const git = (...args: readonly string[]) => execFileSync('git', ['-c', 'user.name=O', '-c', 'user.email=o@example.com', ...args], { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q', '--template=', '-b', 'main')
  const commit = () => { git('add', '-A'); git('commit', '-q', '--allow-empty', '-m', 'x'); return git('rev-parse', 'HEAD') }
  const write = (path: string, text: string) => writeFileSync(join(root, path), text)
  return { root, git, commit, write }
}
const LINES = Array.from({ length: 20 }, (_, n) => `line ${n}\n`).join('')

test('has every changed file with its headers, whatever its name or its text', async () => {
  const r = aRepo()
  for (const [path, text] of [['gone', 'x\n'], ['old.test.ts', LINES], ['kept', 'a\n'], ['was-file', 'x\n']] as const) r.write(path, text)
  const from = r.commit()
  rmSync(join(r.root, 'gone'))
  renameSync(join(r.root, 'old.test.ts'), join(r.root, 'old.ts'))
  r.write('kept', 'a\ndiff --git a/x b/x\n\rdiff --git a/y b/y\n')
  r.write('new "file" \u00e9', 'n\n')
  rmSync(join(r.root, 'was-file'))
  symlinkSync('kept', join(r.root, 'was-file'))
  const diff = await diffBetween(r.root, from, r.commit())
  expect(diff.map((d) => [d.path, d.status]).toSorted()).toEqual([
    ['gone', 'removed'], ['kept', 'modified'], ['new "file" \u00e9', 'added'], ['old.ts', 'renamed'], ['was-file', 'modified'],
  ])
  const at = (path: string) => diff.find((d) => d.path === path)
  expect(at('kept')?.patch).toContain('+diff --git a/x b/x')
  expect(at('was-file')?.patch).toContain('+kept')
  const renamed = at('old.ts')
  expect(renamed && pathsOf(renamed)).toEqual(['old.ts', 'old.test.ts'])
  expect(await diffBetween(r.root, from, from)).toEqual([])
  expect([...await renamesBetween(r.root, from, 'HEAD')]).toEqual([['old.test.ts', 'old.ts']])
  expect(await textAt(r.root, 'HEAD', 'new "file" \u00e9')).toBe('n\n')
  expect(await textAt(r.root, 'HEAD', 'gone')).toBeNull()
})

test('a resolution changed the files whose lines are other ones than before', () => {
  const file = (path: string, patch: string) => ({ path, status: 'modified', patch })
  const before = [file('a', '--- a/a\n+++ b/a\n@@ -1 +1 @@\n-1\n+2'), file('b', '@@ -1 +1 @@\n-1\n+2')]
  const now = [file('a', '--- a/a\n+++ b/a\n@@ -9 +9 @@ f\n-1\n+2'), file('b', '@@ -1 +1 @@\n-1\n+3'), file('c', '@@ -0,0 +1 @@\n+c')]
  expect(changedByResolution(before, now).map((d) => d.path)).toEqual(['b', 'c'])
})
