// What the work of an agent changed, apart from what came with the rebase that it finished.
import type { PrHistory } from '../core/history.js'
import type { WorkOutput } from '../core/work-output.js'
import { changedByResolution, diffBetween, type FileDiff } from './diff.js'
import { git } from './git.js'

export interface OwnDiff {
  readonly own: readonly FileDiff[]
  // The same files as the PR had them before. Empty for work that is no resolution of conflicts.
  readonly before: readonly FileDiff[]
}

/** Call the guard of the worktree before it. */
export const ownDiff = async (tree: string, headSha: string, { startedAt, how, head }: WorkOutput, { refreshed }: PrHistory): Promise<OwnDiff> => {
  if (head === null) throw new Error('the work has no commit yet')
  const onto = how === null ? null : (refreshed?.stopped?.onto ?? null)
  if (onto === null) return { own: await diffBetween(tree, startedAt, head), before: [] }
  const base = (await git(tree, ['merge-base', onto, headSha])).trim()
  const before = await diffBetween(tree, base, headSha)
  const own = changedByResolution(before, await diffBetween(tree, onto, head))
  return { own, before: before.filter((b) => own.some((o) => o.path === b.path)) }
}
