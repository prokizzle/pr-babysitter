// GitHub leaves out the patch of a file that only moved, that is binary, or whose change is large. For files in risky
// places, git in the owner's clone knows it.
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { findIrreversible, touchesRiskyPlace } from '../../../src/core/irreversible.js'
import { BRANCH, githubClone, type GithubClone } from '../../fakes/github-clone.js'
import { PR, REPO, valueOf, type Json } from '../../fakes/github.js'

const LISTED = 'pulls/7/files'
const SCHEMA = Array.from({ length: 20 }, (_, n) => `export const table${n} = 1\n`).join('')

// `listed` is what GitHub says about the files of the last commit.
const filesOf = async (g: GithubClone, ...listed: readonly Json[]) => {
  const headRefOid = g.tip(BRANCH)
  g.git(g.olgas, 'push', '-q', '--force', 'origin', `${BRANCH}:refs/pull/7/head`)
  g.gh.pr({ headRefOid, changedFiles: listed.length, baseRef: { ...PR.baseRef, target: { oid: g.tip('main') } } })
  g.gh.rest(LISTED, listed)
  return valueOf((await g.gh.forge.facts({ repo: REPO, path: g.clone, pr: 7 }, g.gh.signal)).files)
}
const moved = (g: GithubClone, from: string, to: string, files: Readonly<Record<string, string>> = {}) => {
  g.git(g.olgas, 'checkout', '-q', BRANCH)
  g.git(g.olgas, 'mv', from, to)
  g.commit(BRANCH, files)
}
// The PR branch begins at the base again, with these files in both.
const withBase = (files: Readonly<Record<string, string>>): GithubClone => {
  const g = githubClone()
  g.commit('main', files)
  g.git(g.olgas, 'checkout', '-q', '-B', BRANCH, 'main')
  return g
}

describe('a file in a risky place without a patch', () => {
  test('that only moved is shown whole, and is no question by itself', async () => {
    const g = withBase({ 'schema.ts': SCHEMA, 'db/keep.txt': 'x' })
    const before = g.ownersView()
    moved(g, 'schema.ts', 'db/schema.ts')
    const files = await filesOf(g, { filename: 'db/schema.ts', previous_filename: 'schema.ts', status: 'renamed', changes: 0 })
    expect(files).toMatchObject([{ path: 'db/schema.ts', status: 'renamed' }])
    expect(files[0]?.patch).toBe(`@@ -0,0 +1,20 @@\n${SCHEMA.trimEnd().split('\n').map((l) => `+${l}`).join('\n')}`)
    expect(findIrreversible(files)).toEqual([])
    expect(touchesRiskyPlace(files)).toBe(true)
    // The refs, the config and the files of the owner's clone stay as they are.
    expect(g.ownersView()).toEqual(before)
  })
  test('that moved to where it runs shows what it deletes, also if GitHub gives the small change that came with it', async () => {
    const g = withBase({ 'notes/old.txt': `DROP TABLE users;\n${'-- a note\n'.repeat(20)}last\n`, 'migrations/keep.txt': 'x' })
    moved(g, 'notes/old.txt', 'migrations/2.sql', { 'migrations/2.sql': `DROP TABLE users;\n${'-- a note\n'.repeat(20)}new\n` })
    const patch = '@@ -19,4 +19,4 @@\n -- a note\n-last\n+new'
    const [file] = await filesOf(g, { filename: 'migrations/2.sql', previous_filename: 'notes/old.txt', status: 'renamed', patch })
    expect(file?.patch).toContain('\n-last\n+new')
    expect(findIrreversible(file === undefined ? [] : [file])).toEqual([{ path: 'migrations/2.sql', line: 'DROP TABLE users;' }])
  })
  test('that is large is read whole, from where the PR left its base', async () => {
    const g = withBase({ 'a.sql': 'SELECT 1;\n' })
    g.commit(BRANCH, { 'a.sql': `SELECT 1;\n${'SELECT 2;\n'.repeat(5000)}DROP TABLE users;\n` })
    g.commit('main', { 'a.sql': 'TRUNCATE users;\n' })
    const files = await filesOf(g, { filename: 'a.sql', status: 'modified', changes: 5001 })
    expect(findIrreversible(files)).toEqual([{ path: 'a.sql', line: 'DROP TABLE users;' }])
    expect(files[0]?.patch).not.toContain('TRUNCATE')
  })
  test('that is empty has no lines', async () => {
    const g = withBase({ 'a.sql': 'SELECT 1;\n' })
    g.commit(BRANCH, { 'b[1].sql': '' })
    expect(await filesOf(g, { filename: 'b[1].sql', status: 'added', changes: 0 })).toEqual([{ path: 'b[1].sql', status: 'added', patch: '' }])
  })
})

describe('a question stays for', () => {
  const asksFor = async (g: GithubClone, listed: Json) =>
    expect(await filesOf(g, listed)).toEqual([{ path: listed.filename, status: listed.status, patch: null }])

  test('a file that git calls binary, such as SQL in UTF-16', async () => {
    const g = withBase({ 'app2.txt': 'x' })
    g.git(g.olgas, 'checkout', '-q', BRANCH)
    writeFileSync(join(g.olgas, 'a.sql'), Buffer.from('DROP TABLE users;\n', 'utf16le'))
    g.commit(BRANCH, {})
    await asksFor(g, { filename: 'a.sql', status: 'added', changes: 0 })
  })
  test('a file that git does not see changed', async () => {
    const g = withBase({ 'a.sql': 'SELECT 1;\n' })
    g.commit(BRANCH, { 'b.txt': 'x' })
    await asksFor(g, { filename: 'a.sql', status: 'modified', changes: 0 })
  })
  test('one that is too large to look at', async () => {
    const g = withBase({ 'app2.txt': 'x' })
    g.commit(BRANCH, { 'a.sql': 'SELECT 1;\n'.repeat(150_000) })
    await asksFor(g, { filename: 'a.sql', status: 'added', changes: 150_000 })
  })
  test('a commit that cannot be read, also if GitHub gave the patch of a renamed file', async () => {
    const g = withBase({ 'a.sql': 'SELECT 1;\n' })
    g.commit(BRANCH, { 'b.sql': 'SELECT 1;\n' })
    g.git(g.clone, 'remote', 'set-url', 'origin', `file://${g.gh.folder}/gone/${REPO}`)
    await asksFor(g, { filename: 'b.sql', previous_filename: 'a.sql', status: 'renamed', patch: '@@ -1 +1 @@\n-a\n+b' })
  })
})

test('nothing is fetched for other files', async () => {
  const g = withBase({ 'a.txt': 'a' })
  const head = g.commit(BRANCH, { 'b.png': 'x' })
  expect(await filesOf(g, { filename: 'b.png', status: 'added', changes: 0 })).toEqual([{ path: 'b.png', status: 'added', patch: null }])
  expect(() => g.git(g.clone, 'cat-file', '-e', head)).toThrow()
})
