// Makes the commits of a job. The agent only edits files, and says which of them belong to which commit.
import { existsSync, lstatSync, readFileSync } from 'node:fs'
import { isAbsolute, join, normalize } from 'node:path'
import { git, tryGit } from './git.js'
import { guardWorktree } from './worktree-guard.js'

export interface CommitPlan {
  readonly message: string
  // Files, from the top of the worktree.
  readonly paths: readonly string[]
}

export type Committed =
  | { readonly status: 'done'; readonly shas: readonly string[] }
  | { readonly status: 'conflicts'; readonly files: readonly string[] }

// The work cannot be used as the agent returned it. Nothing was committed.
export class WorkRejected extends Error {
  override readonly name = 'WorkRejected'
  readonly problems: readonly string[]
  constructor(problems: readonly string[]) {
    super(`The work was rejected: ${problems.join('; ')}`)
    this.problems = problems
  }
}

interface Change {
  readonly path: string
  readonly isUnmerged: boolean
  // git put it there itself, such as a file that a rebase could merge alone.
  readonly isOnlyStaged: boolean
}

// The path is the last of so many fields.
const FIELDS: Readonly<Record<string, number>> = { '1': 9, u: 11, '?': 2 }

const parseChange = (entry: string): Change => {
  const [kind = '', state = ''] = entry.split(' ', 2)
  const path = entry.split(' ').slice((FIELDS[kind] ?? 1) - 1).join(' ')
  return { path, isUnmerged: kind === 'u', isOnlyStaged: kind === '1' && state.endsWith('.') }
}

const changesIn = async (tree: string): Promise<readonly Change[]> => {
  // The owner's own settings must not change the answer.
  const options = ['--porcelain=v2', '-z', '--no-show-stash', '--untracked-files=all', '--no-renames', '--ignore-submodules=dirty']
  const output = await git(tree, ['status', ...options])
  return output.split('\0').filter((entry) => entry !== '' && !entry.startsWith('# ')).map(parseChange)
}

const CONVENTIONAL = /^(?:feat|fix|refactor|docs|test|chore|perf|ci|build|style|revert)(?:\([^()\n]+\))?!?: \S[^\n]*(?:\n\n[\s\S]*)?\s*$/

const isInside = (path: string): boolean =>
  path !== '' && !isAbsolute(path) && normalize(path) === path && !/^\.{1,2}(?:\/|$)/.test(path) &&
  !path.split('/').some((part) => part.toLowerCase() === '.git')

const problemsOfPaths = (commits: readonly CommitPlan[], changes: readonly Change[]): readonly string[] => {
  const named = commits.flatMap((c) => c.paths)
  const changed = new Set(changes.map((c) => c.path))
  const inside = named.filter(isInside)
  return [
    ...named.filter((p) => !isInside(p)).map((p) => `"${p}" is not a path inside the worktree`),
    ...inside.filter((p) => !changed.has(p)).map((p) => `${p} is named, but was not changed`),
    ...inside.filter((p, i) => inside.indexOf(p) !== i).map((p) => `${p} is named more than once`),
    ...[...changed].filter((p) => !named.includes(p)).toSorted().map((p) => `${p} was changed, but is in no commit`),
  ]
}

const refuse = (problems: readonly string[]): void => {
  if (problems.length > 0) throw new WorkRejected(problems)
}

const stage = (tree: string, paths: readonly string[]): Promise<string> =>
  // A file can have a name that looks like a pattern.
  git(tree, ['--literal-pathspecs', 'add', '--all', '--pathspec-from-file=-', '--pathspec-file-nul'], paths.map((p) => `${p}\0`).join(''))

const headOf = async (tree: string): Promise<string> => (await git(tree, ['rev-parse', 'HEAD'])).trim()

// Of a merge only the merge commit, and not what came with it.
const newSince = async (tree: string, before: string): Promise<readonly string[]> =>
  (await git(tree, ['rev-list', '--reverse', '--first-parent', `${before}..HEAD`])).split('\n').filter((sha) => sha !== '')

const makeCommits = async (tree: string, commits: readonly CommitPlan[]): Promise<Committed> => {
  const before = await headOf(tree)
  // What a try that was interrupted left staged.
  await git(tree, ['reset', '-q'])
  refuse([
    ...commits.filter((c) => !CONVENTIONAL.test(c.message)).map((c) => `"${c.message}" is not a conventional commit message`),
    ...commits.filter((c) => c.paths.length === 0).map((c) => `the commit "${c.message}" has no paths`),
    ...problemsOfPaths(commits, await changesIn(tree)),
  ])
  try {
    for (const { message, paths } of commits) {
      await stage(tree, paths)
      // A line that starts with # is not a comment here.
      await git(tree, ['commit', '-q', '--cleanup=whitespace', '-F', '-'], message)
    }
  } catch (error) {
    // The files stay as they are.
    await git(tree, ['reset', '-q', before])
    throw error
  }
  return { status: 'done', shas: await newSince(tree, before) }
}

const CONFLICT_MARK = /^(?:<{7}|>{7})(?: |\r?$)/m
// A link is not followed: it can lead to a file of the owner.
const hasConflictMark = (file: string): boolean =>
  lstatSync(file, { throwIfNoEntry: false })?.isFile() === true && CONFLICT_MARK.test(readFileSync(file, 'utf8'))

// git keeps the messages of the commits that it was working on.
const goOn = async (tree: string, how: 'rebase' | 'merge', commits: readonly CommitPlan[]): Promise<Committed> => {
  const changes = await changesIn(tree)
  const unresolved = changes.filter((c) => c.isUnmerged && hasConflictMark(join(tree, c.path)))
  refuse([
    ...problemsOfPaths(commits, changes.filter((c) => !c.isOnlyStaged)),
    ...unresolved.map((c) => `${c.path} still has conflict marks`),
  ])
  const before = await headOf(tree)
  await stage(tree, commits.flatMap((c) => c.paths))
  const { code, stderr } = await tryGit(tree, [how, '--continue'])
  if (code === 0) return { status: 'done', shas: await newSince(tree, before) }
  const files = (await changesIn(tree)).filter((c) => c.isUnmerged).map((c) => c.path)
  if (files.length === 0) throw new Error(`git ${how} --continue failed with code ${code}: ${stderr.trim()}`)
  return { status: 'conflicts', files }
}

const unfinished = async (tree: string): Promise<'rebase' | 'merge' | null> => {
  const folder = (await git(tree, ['rev-parse', '--absolute-git-dir'])).trim()
  if (['rebase-merge', 'rebase-apply'].some((name) => existsSync(join(folder, name)))) return 'rebase'
  return existsSync(join(folder, 'MERGE_HEAD')) ? 'merge' : null
}

/**
 * Commits the work, or goes on with the rebase or merge that stopped at conflicts. Rejects with WorkRejected if the
 * returned paths or messages are wrong, and with WorktreeTampered if git could be led to run something. All processes of
 * the job must have ended. `expectedGitFile` is the content of `.git` from when the worktree was made.
 */
export const commitWork = async (worktree: string, expectedGitFile: string, commits: readonly CommitPlan[]): Promise<Committed> => {
  await guardWorktree(worktree, expectedGitFile, commits.flatMap((c) => c.paths))
  const how = await unfinished(worktree)
  return how === null ? makeCommits(worktree, commits) : goOn(worktree, how, commits)
}
