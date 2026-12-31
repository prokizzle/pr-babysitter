// Secrets in the commits that a push would publish. Each commit counts, because others can read all of them.
import { expect, test } from 'vitest'
import { secretsToPublish } from '../../src/daemon/work-secrets.js'
import { aWorktree } from '../fakes/worktree.js'

const SECRET = ['ghp', 'a1B2'.repeat(9)].join('_')
const FOUND = [{ where: 'key.txt', pattern: 'GitHub token' }]
const aPr = () => {
  const w = aWorktree()
  return { ...w, commit: (files: Readonly<Record<string, string>>) => w.commitIn(w.tree, files) }
}

test('one that a later commit takes out is found', async () => {
  const w = aPr()
  const pr = w.commit({ 'a.txt': 'a\n' })
  w.commit({ 'key.txt': `${SECRET}\n` })
  w.commit({ 'key.txt': 'none\n' })
  expect(await secretsToPublish(w.tree, pr, null)).toEqual(FOUND)
  expect(await secretsToPublish(w.tree, w.git('rev-parse', 'HEAD'), null)).toEqual([])
})

test('of a rebase, one in any of its commits is found, but none that the PR or the base branch shows already', async () => {
  const w = aPr()
  w.commit({ 'key.txt': `${SECRET}\n` })
  const pr = w.commit({ 'key.txt': 'none\n' })
  const onto = w.commitIn(w.clone, { 'base.txt': `${SECRET}\n` })
  w.git('rebase', '-q', onto)
  expect(await secretsToPublish(w.tree, pr, onto)).toEqual([])
  w.commit({ 'other.txt': `${SECRET}\n` })
  w.commit({ 'other.txt': 'none\n' })
  expect(await secretsToPublish(w.tree, pr, onto)).toEqual([{ ...FOUND[0], where: 'other.txt' }])
})

test('of a merge, only what is on neither side is new', async () => {
  const w = aPr()
  const pr = w.commit({ 'a.txt': `${SECRET}\n` })
  const onto = w.commitIn(w.clone, { 'base.txt': `${SECRET}\n` })
  w.git('merge', '-q', '--no-edit', onto)
  expect(await secretsToPublish(w.tree, pr, onto)).toEqual([])
  w.write('key.txt', `${SECRET}\n`)
  w.git('add', '-A')
  w.git('commit', '-q', '--amend', '--no-edit')
  expect(await secretsToPublish(w.tree, pr, onto)).toEqual(FOUND)
})

test('a commit without a parent is new as a whole', async () => {
  const w = aPr()
  const pr = w.git('rev-parse', 'HEAD')
  w.git('checkout', '-q', '--orphan', 'other')
  w.commit({ 'key.txt': `${SECRET}\n` })
  expect(await secretsToPublish(w.tree, pr, null)).toEqual(FOUND)
})
