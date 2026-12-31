// From when to when the git data of a worktree has to stay as it is: from before code of others runs until the program
// itself has git change something. It is in the journal, because more than one job, and a crash, can be in between.
import type { Journal } from '../journal/journal.js'
import { stateOf, type OwnGit, type Tree } from './git-data.js'

const keep = (journal: Journal, repo: string, pr: number, path: string, gitState: Tree['gitState']): void => {
  const { workspace } = journal.history(repo, pr)
  if (workspace?.path === path && workspace.gitState !== gitState) journal.update(repo, pr, { workspace: { ...workspace, gitState } })
}

/** Call it after the guard and before an agent or a check command runs. Everything after it compares with what this gives. */
export const watchGit = <T extends OwnGit>(journal: Journal, repo: string, pr: number, tree: T): T => {
  const gitState = tree.gitState ?? stateOf(tree.path, tree.gitFile)
  keep(journal, repo, pr, tree.path, gitState)
  return { ...tree, gitState }
}

/** Call it after the guard and before a git command of the program that changes something. */
export const trustGit = <T extends OwnGit>(journal: Journal, repo: string, pr: number, tree: T): T => {
  keep(journal, repo, pr, tree.path, null)
  return { ...tree, gitState: null }
}
