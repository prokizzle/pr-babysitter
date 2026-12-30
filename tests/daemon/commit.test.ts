// The commits that the program makes from an agent's files, in real git repositories.
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, test } from 'vitest'
import { commitWork } from '../../src/daemon/commit.js'
import { WorktreeTampered } from '../../src/daemon/worktree-guard.js'
import { aWorktree, OWNER } from '../fakes/worktree.js'

type Tree = ReturnType<typeof aWorktree>
const one = (w: Tree, message: string, ...paths: readonly string[]) => commitWork(w.tree, w.gitFile, [{ message, paths }])
const log = (w: Tree, format: string) => w.git('log', `--format=${format}`, `${w.start}..HEAD`).split('\n').filter((l) => l !== '')

describe('commits', () => {
  test('are made in order, with the owner as author, from new, changed and deleted files', async () => {
    const w = aWorktree()
    w.write('src/a.ts', 'changed\n')
    w.write('new file "x".ts', 'new\n')
    rmSync(join(w.tree, 'app.txt'))
    const done = await commitWork(w.tree, w.gitFile, [
      { message: 'refactor(app): move it\n\n# why\nIt was in the way.', paths: ['src/a.ts', 'app.txt'] },
      { message: 'fix: add it', paths: ['new file "x".ts'] },
    ])
    const shas = log(w, '%H').toReversed()
    expect(done).toEqual({ status: 'done', shas })
    expect(shas).toHaveLength(2)
    expect(log(w, '%an <%ae>|%cn <%ce>')).toEqual([`${OWNER}|${OWNER}`, `${OWNER}|${OWNER}`])
    expect(w.git('log', '-1', '--format=%B', shas[0] ?? '')).toBe('refactor(app): move it\n\n# why\nIt was in the way.')
    expect(w.git('show', '--name-status', '--format=', shas[0] ?? '')).toBe('D\tapp.txt\nM\tsrc/a.ts')
    expect(w.git('status', '--porcelain')).toBe('')
  })
  test('of nothing are none', async () => {
    const w = aWorktree()
    expect(await commitWork(w.tree, w.gitFile, [])).toEqual({ status: 'done', shas: [] })
  })
  test('are not made in a worktree that was tampered with, and git does not even look', async () => {
    const w = aWorktree()
    w.write('src/a.ts', 'b\n')
    w.plant('build/lib')
    await expect(one(w, 'fix: b', 'src/a.ts', 'build/lib/x')).rejects.toThrow(WorktreeTampered)
    w.plant('planted')
    w.write('.git', `gitdir: ${join(w.tree, 'planted/.git')}\n`)
    await expect(one(w, 'fix: b', 'src/a.ts')).rejects.toThrow(WorktreeTampered)
    expect(existsSync(w.mark)).toBe(false)
  })
  test('run no hook, neither of the clone nor of the PR', async () => {
    const w = aWorktree()
    mkdirSync(join(w.clone, '.git/hooks'))
    for (const name of ['pre-commit', 'commit-msg', 'post-commit', 'prepare-commit-msg'])
      symlinkSync(w.program, join(w.clone, '.git/hooks', name))
    w.write('src/a.ts', 'b\n')
    await one(w, 'fix: b', 'src/a.ts')
    w.inClone('config', 'core.hooksPath', '.husky')
    w.write('.husky/pre-commit', readFileSync(w.program, 'utf8'))
    chmodSync(join(w.tree, '.husky/pre-commit'), 0o755)
    await one(w, 'fix: c', '.husky/pre-commit')
    expect(existsSync(w.mark)).toBe(false)
    expect(log(w, '%s')).toEqual(['fix: c', 'fix: b'])
  })
  test('are made too if the owner lets git status show stashes, and has one', async () => {
    const w = aWorktree()
    w.write('src/a.ts', 'stashed\n')
    w.git('stash')
    w.inClone('config', 'status.showStash', 'true')
    w.write('src/a.ts', 'b\n')
    expect(w.git('status', '--porcelain=v2')).toContain('# stash 1')
    expect(await one(w, 'fix: b', 'src/a.ts')).toMatchObject({ status: 'done' })
  })
  test('do not take a path as a pattern', async () => {
    const w = aWorktree()
    w.write('*.ts', 'star\n')
    w.write('b.ts', 'b\n')
    await expect(one(w, 'fix: star', '*.ts')).rejects.toThrow('b.ts')
    await commitWork(w.tree, w.gitFile, [{ message: 'fix: star', paths: ['*.ts'] }, { message: 'fix: b', paths: ['b.ts'] }])
    expect(w.git('show', '--name-only', '--format=', 'HEAD^')).toBe('*.ts')
  })
})

describe('work is rejected as a whole, with the list,', () => {
  const rejected = async (w: Tree, commits: Parameters<typeof commitWork>[2], ...problems: readonly string[]) => {
    const error = await commitWork(w.tree, w.gitFile, commits).then(() => null, (e: unknown) => e)
    expect(error).toMatchObject({ name: 'WorkRejected', problems: problems.map((p) => expect.stringContaining(p)) })
    expect(w.git('rev-parse', 'HEAD')).toBe(w.start)
  }
  test('when changed files are in no commit', async () => {
    const w = aWorktree()
    for (const path of ['src/a.ts', 'src/b.ts', 'c/d.ts']) w.write(path, 'x\n')
    await rejected(w, [{ message: 'fix: a', paths: ['src/a.ts'] }], 'c/d.ts', 'src/b.ts')
    await rejected(w, [], 'c/d.ts', 'src/a.ts', 'src/b.ts')
  })
  test.each(['../clone/app.txt', '/etc/hosts', 'src/../../x', '', '.git', 'src/.GIT/config'])('when the path "%s" is not one inside the worktree', async (path) => {
    const w = aWorktree()
    w.write('src/a.ts', 'x\n')
    await rejected(w, [{ message: 'fix: a', paths: ['src/a.ts', path] }], 'is not a path inside the worktree')
  })
  test('when a path was not changed, is behind a link, or is in two commits', async () => {
    const w = aWorktree()
    symlinkSync(w.clone, join(w.tree, 'out'))
    w.write('src/a.ts', 'x\n')
    await rejected(w, [{ message: 'fix: a', paths: ['src/a.ts', 'app.txt', 'out', 'out/app.txt'] }], 'app.txt', 'out/app.txt')
    await rejected(w, [{ message: 'fix: a', paths: ['src/a.ts', 'out'] }, { message: 'fix: b', paths: ['src/a.ts'] }], 'more than once')
  })
  test('when a commit has no paths', async () => {
    const w = aWorktree()
    await rejected(w, [{ message: 'fix: a', paths: [] }], 'fix: a')
  })
  test.each(['Fix it', 'fix it', 'fixes: a', 'fix:', 'fix(): a', '', 'fix: a\nmore', '\nfix: a'])('when the message is "%s"', async (message) => {
    const w = aWorktree()
    w.write('src/a.ts', 'x\n')
    await rejected(w, [{ message, paths: ['src/a.ts'] }], 'conventional')
  })
  test.each(['feat!: a', 'fix(api)!: a', 'ci: a', 'test(a b): c'])('but not when it is "%s"', async (message) => {
    const w = aWorktree()
    w.write('src/a.ts', 'x\n')
    expect(await one(w, message, 'src/a.ts')).toMatchObject({ status: 'done' })
  })
  test('and a commit that git refuses takes the earlier ones back, but keeps the files', async () => {
    const w = aWorktree()
    w.write('src/a.ts', 'x\n')
    w.write('b.ts', 'b\n')
    // git makes no commit if it does not know who the owner is.
    w.inClone('config', 'user.useConfigOnly', 'true')
    writeFileSync(join(w.home, '.gitconfig'), '')
    await expect(one(w, 'fix: a', 'src/a.ts', 'b.ts')).rejects.toThrow('git commit')
    expect(w.git('rev-parse', 'HEAD')).toBe(w.start)
    expect(w.git('status', '--porcelain')).toBe(' M src/a.ts\n?? b.ts')
  })
})

describe('during a rebase', () => {
  // Both commits of the PR change the line that the base changed too.
  const conflicting = () => {
    const w = aWorktree()
    const base = w.commitIn(w.clone, { 'app.txt': 'base\n', 'other.txt': 'base\n' })
    w.commitIn(w.tree, { 'app.txt': 'first\n', 'clean.txt': 'clean\n' }, 'my first')
    w.commitIn(w.tree, { 'app.txt': 'second\n' }, 'my second')
    expect(() => w.git('rebase', '-q', base)).toThrow()
    return { ...w, base }
  }
  test('the files take the place of a commit, and new conflicts are the result', async () => {
    const w = conflicting()
    w.write('app.txt', 'base and first\n')
    expect(await one(w, '', 'app.txt')).toEqual({ status: 'conflicts', files: ['app.txt'] })
    expect(readFileSync(join(w.tree, 'app.txt'), 'utf8')).toContain('<<<<<<<')
    w.write('app.txt', 'base, first and second\n')
    const done = await one(w, '', 'app.txt')
    expect(log({ ...w, start: w.base }, '%s')).toEqual(['my second', 'my first'])
    expect(done).toEqual({ status: 'done', shas: [w.git('rev-parse', 'HEAD')] })
    expect(w.git('status', '--porcelain')).toBe('')
    expect(readFileSync(join(w.tree, 'app.txt'), 'utf8')).toBe('base, first and second\n')
  })
  test('a commit that is empty after all is left out', async () => {
    const w = conflicting()
    w.write('app.txt', 'base\n')
    await one(w, '', 'app.txt')
    w.write('app.txt', 'base\n')
    expect(await one(w, '', 'app.txt')).toEqual({ status: 'done', shas: [] })
    expect(log({ ...w, start: w.base }, '%s')).toEqual(['my first'])
  })
  test('a file that still has conflict marks, or that nobody names, is rejected', async () => {
    const w = conflicting()
    await expect(one(w, '', 'app.txt')).rejects.toMatchObject({ problems: [expect.stringContaining('conflict')] })
    w.write('app.txt', 'x\n')
    w.write('new.txt', 'x\n')
    await expect(one(w, '', 'app.txt')).rejects.toMatchObject({ problems: [expect.stringContaining('new.txt')] })
    expect(w.git('status', '--porcelain', 'app.txt')).toMatch(/^UU/)
  })
  test('runs no hook', async () => {
    const w = conflicting()
    mkdirSync(join(w.clone, '.git/hooks'))
    for (const name of ['pre-commit', 'post-rewrite', 'commit-msg', 'post-checkout']) symlinkSync(w.program, join(w.clone, '.git/hooks', name))
    for (const text of ['x\n', 'y\n']) { w.write('app.txt', text); await one(w, '', 'app.txt') }
    expect(existsSync(w.mark)).toBe(false)
  })
})

test('during a merge, the merge is ended', async () => {
  const w = aWorktree()
  const base = w.commitIn(w.clone, { 'app.txt': 'base\n', 'other.txt': 'base\n' })
  w.commitIn(w.tree, { 'app.txt': 'mine\n' }, 'mine')
  expect(() => w.git('merge', '-q', '--no-ff', '-m', "Merge branch 'main' into x", base)).toThrow()
  w.write('app.txt', 'both\n')
  const head = w.git('rev-parse', 'HEAD')
  const done = await one(w, '', 'app.txt')
  expect(done).toEqual({ status: 'done', shas: [w.git('rev-parse', 'HEAD')] })
  expect(w.git('log', '-1', '--format=%P|%s')).toBe(`${head} ${base}|Merge branch 'main' into x`)
})
