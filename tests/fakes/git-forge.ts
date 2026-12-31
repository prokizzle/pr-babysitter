// The fake forge over a real clone: its branches, worktrees, rebases and pushes are those of git, as the workflow's
// script makes them. People push to it too, and its CI looks at the files of the branch.
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import type { Actor, Check, ChangedFile } from '../../src/core/facts.js'
import type { Forge, WorkspaceRequest, WorkspaceResult } from '../../src/core/ports.js'
import { diffBetween } from '../../src/daemon/diff.js'
import { VIEWER, type FakeForge } from './forge.js'
import { read, writer } from './facts.js'

export type Files = Readonly<Record<string, string | null>>
// What a check says about the files of the branch. `attempt` is 1 for a new commit.
export type Ci = (file: (path: string) => string | null, attempt: number) => Readonly<Record<string, Check['state']>>

interface Tree {
  readonly path: string
  readonly oid: string
  readonly onto: string | null
}

const run = (cwd: string, ...args: readonly string[]): string =>
  execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
const works = (cwd: string, ...args: readonly string[]): boolean =>
  spawnSync('git', args, { cwd, stdio: 'ignore', env: { ...process.env, GIT_EDITOR: 'true' } }).status === 0

const writeAll = (folder: string, files: Files): void => {
  for (const [path, text] of Object.entries(files)) {
    if (text === null) {
      rmSync(join(folder, path))
      continue
    }
    mkdirSync(dirname(join(folder, path)), { recursive: true })
    writeFileSync(join(folder, path), text)
  }
}
const commit = (folder: string, files: Files, message: string): void => {
  writeAll(folder, files)
  run(folder, 'add', '-A')
  run(folder, 'commit', '-q', '--allow-empty', '-m', message)
}

export const gitForge = (fake: FakeForge, repo: string, clone: string, ci: () => Ci) => {
  let trees: ReadonlyMap<number, Tree> = new Map()
  let runs = 0
  const branchOf = (pr: number) => `refs/heads/branch-${pr}`
  const git = (...args: readonly string[]) => run(clone, ...args)
  const contains = (commitId: string, base: string) => works(clone, 'merge-base', '--is-ancestor', base, commitId)

  const checksAt = (sha: string, runId: string, attempt: number): readonly Check[] => {
    const file = (path: string) => {
      const found = spawnSync('git', ['show', `${sha}:${path}`], { cwd: clone, encoding: 'utf8' })
      return found.status === 0 ? found.stdout : null
    }
    return Object.entries(ci()(file, attempt)).map(([name, state]) => ({ name, state, runId, attempt, link: null }))
  }
  const counted = (checks: readonly Check[]) => {
    const count = (state: Check['state']) => checks.filter((c) => c.state === state).length
    return { checks: read(checks), failed: count('failed'), pending: count('pending'), total: checks.length }
  }
  // What the forge shows after the branch or its base has moved.
  const show = async (pr: number, by: Actor | null): Promise<void> => {
    const [sha, base] = [git('rev-parse', branchOf(pr)), git('rev-parse', 'main')]
    const files: readonly ChangedFile[] = await diffBetween(clone, git('merge-base', base, sha), sha)
    const facts = fake.factsOf(repo, pr)
    const isNew = facts.headSha !== sha
    fake.change(repo, pr, {
      headSha: sha, baseSha: base, behindBase: !contains(sha, base), files: read(files),
      mergeable: works(clone, 'merge-tree', '--write-tree', base, sha) ? 'yes' : 'no',
      patchId: createHash('sha256').update(JSON.stringify(files.map((f) => f.patch?.replace(/^(?:index|@@).*$/gm, '')))).digest('hex'),
      ...(isNew ? counted(checksAt(sha, `run-${++runs}`, 1)) : {}),
      ...(isNew && by !== null
        ? { pushes: read([...(facts.pushes.ok ? facts.pushes.value : []), { by, sha }]) } : {}),
    })
  }

  const stopped = (detail: string, path: string | null = null): WorkspaceResult => ({ status: 'stopped', path, headSha: null, detail })
  const isUnfinished = ({ path }: Tree) => {
    const at = run(path, 'rev-parse', '--absolute-git-dir')
    return ['rebase-merge', 'MERGE_HEAD'].some((name) => existsSync(join(at, name)))
  }
  const setTree = (pr: number, tree: Tree | null) => {
    const others = [...trees].filter(([n]) => n !== pr)
    trees = new Map(tree === null ? others : [...others, [pr, tree]])
  }
  const start = ({ pr, folder, expectSha }: WorkspaceRequest): WorkspaceResult => {
    if (trees.has(pr)) return stopped('the PR already has a worktree')
    mkdirSync(folder, { recursive: true })
    const path = mkdtempSync(join(folder, `pr-${pr}-`))
    git('worktree', 'add', '-q', '--detach', path, expectSha)
    setTree(pr, { path, oid: expectSha, onto: null })
    return { status: 'ok', path, headSha: expectSha, detail: 'started' }
  }
  const rebase = (pr: number, tree: Tree): WorkspaceResult => {
    if (isUnfinished(tree)) return stopped('a rebase is not finished', tree.path)
    setTree(pr, { ...tree, onto: git('rev-parse', 'main') })
    // As the script does it, so that no merge is lost.
    const hasMerge = run(tree.path, 'rev-list', '--merges', 'main..HEAD') !== ''
    const isDone = works(tree.path, ...(hasMerge ? ['merge', '-q', 'main'] : ['rebase', '-q', 'main']))
    return { status: isDone ? 'ok' : 'conflicts', path: tree.path, headSha: run(tree.path, 'rev-parse', 'HEAD'), detail: isDone ? 'rebased onto main' : 'conflicts' }
  }
  const push = async (pr: number, tree: Tree): Promise<WorkspaceResult> => {
    const head = run(tree.path, 'rev-parse', 'HEAD')
    if (isUnfinished(tree)) return stopped('a rebase or merge is in progress', tree.path)
    if (run(tree.path, 'status', '--porcelain', '--untracked-files=no') !== '') return stopped('there are uncommitted changes', tree.path)
    if (git('rev-parse', branchOf(pr)) !== tree.oid) return stopped('the PR has a new head', tree.path)
    if (!contains(head, tree.onto ?? tree.oid)) return stopped('HEAD is not built on the PR', tree.path)
    git('update-ref', branchOf(pr), head)
    setTree(pr, { ...tree, oid: head, onto: null })
    await show(pr, writer(VIEWER))
    return { status: 'ok', path: tree.path, headSha: head, detail: 'pushed' }
  }
  const leave = (pr: number, tree: Tree, isDiscard: boolean): WorkspaceResult => {
    if (!isDiscard && existsSync(tree.path) && run(tree.path, 'rev-parse', 'HEAD') !== tree.oid) return stopped('it is not pushed', tree.path)
    git('worktree', 'remove', '-f', '-f', tree.path)
    setTree(pr, null)
    return { status: 'ok', path: null, headSha: null, detail: 'removed' }
  }
  const workspace = async (p: WorkspaceRequest): Promise<WorkspaceResult> => {
    const tree = trees.get(p.pr)
    if (p.op === 'start') return start(p)
    if (p.op === 'leave' || p.op === 'discard')
      return tree === undefined ? { status: 'ok', path: null, headSha: null, detail: 'there is no worktree' } : leave(p.pr, tree, p.op === 'discard')
    if (tree === undefined) return stopped('no worktree')
    if (tree.oid !== p.expectSha) return stopped(`the worktree is of ${tree.oid}`, tree.path)
    return p.op === 'rebase' ? rebase(p.pr, tree) : push(p.pr, tree)
  }

  // Somebody works in a clone of their own.
  const elsewhere = (branch: string, files: Files, message: string): void => {
    const path = mkdtempSync(join(dirname(clone), 'elsewhere-'))
    git('worktree', 'add', '-q', '--detach', path, branch)
    commit(path, files, message)
    git('update-ref', branch, run(path, 'rev-parse', 'HEAD'))
    git('worktree', 'remove', '-f', path)
  }

  return {
    workspace: workspace satisfies Forge['workspace'],
    make: (files: Files): void => {
      run(clone, 'init', '-q', '--template=', '-b', 'main')
      run(clone, 'config', 'user.name', 'Olga Owner')
      run(clone, 'config', 'user.email', 'olga@example.com')
      commit(clone, files, 'chore: begin')
      git('checkout', '-q', '--detach')
    },
    branch: async (pr: number, commits: readonly { readonly files: Files; readonly message: string }[], by: Actor): Promise<void> => {
      git('branch', `branch-${pr}`, 'main')
      for (const c of commits) elsewhere(branchOf(pr), c.files, c.message)
      await show(pr, by)
    },
    pushes: async (pr: number, by: Actor, files: Files, message: string): Promise<void> => {
      elsewhere(branchOf(pr), files, message)
      await show(pr, by)
    },
    // The author presses the button that merges the base branch into the PR.
    mergesMain: async (pr: number, by: Actor): Promise<void> => {
      const path = mkdtempSync(join(dirname(clone), 'elsewhere-'))
      git('worktree', 'add', '-q', '--detach', path, branchOf(pr))
      run(path, 'merge', '-q', '--no-edit', 'main')
      git('update-ref', branchOf(pr), run(path, 'rev-parse', 'HEAD'))
      git('worktree', 'remove', '-f', path)
      await show(pr, by)
    },
    mainGets: async (files: Files, message: string, prs: readonly number[]): Promise<void> => {
      elsewhere('refs/heads/main', files, message)
      for (const pr of prs) await show(pr, null)
    },
    // Somebody takes the last commit of main away again.
    mainLosesLast: async (prs: readonly number[]): Promise<void> => {
      git('update-ref', 'refs/heads/main', git('rev-parse', 'main~1'))
      for (const pr of prs) await show(pr, null)
    },
    // The jobs that were started again come to their end.
    finishRerun: (pr: number): void => {
      const { checks, headSha } = fake.factsOf(repo, pr)
      const all = checks.ok ? checks.value : []
      const ended = all.map((c) => (c.state !== 'pending' || c.runId === null ? c
        : (checksAt(headSha, c.runId, c.attempt ?? 1).find((n) => n.name === c.name) ?? c)))
      fake.change(repo, pr, counted(ended))
    },
    // The commits of the branch that main does not have, oldest first.
    log: (pr: number): readonly string[] => git('log', '--reverse', '--format=%s', `main..${branchOf(pr)}`).split('\n').filter((l) => l !== ''),
    file: (pr: number, path: string): string | null => {
      const found = spawnSync('git', ['show', `${branchOf(pr)}:${path}`], { cwd: clone, encoding: 'utf8' })
      return found.status === 0 ? found.stdout : null
    },
  }
}
