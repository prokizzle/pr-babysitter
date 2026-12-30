// What the work of an agent changed, apart from what came with the rebase that it finished.
import { isTestOrCiFile } from '../core/check-files.js'
import type { PrHistory } from '../core/history.js'
import { findLostTests, type FileTexts } from '../core/lost-tests.js'
import type { Weakening } from '../core/weakening.js'
import type { WorkOutput } from '../core/work-output.js'
import { changedByResolution, diffBetween, pathsOf, renamesBetween, textAt, type FileDiff } from './diff.js'
import { git } from './git.js'

export interface OwnDiff {
  readonly own: readonly FileDiff[]
  // The tests and other checks that the PR changed before, and no longer does. The base branch has something else there.
  readonly gone: readonly FileDiff[]
  // The files of both, as the PR changed them before. Empty for work that is no resolution of conflicts.
  readonly before: readonly FileDiff[]
  // Tests that the PR had added and that are not there any more.
  readonly lost: readonly Weakening[]
}

interface Commits {
  readonly base: string
  readonly old: string
  readonly head: string
}

type Followed = FileTexts & { readonly diff: FileDiff }

// Each file at the three commits. The base branch can have renamed it meanwhile.
const follow = async (tree: string, { base, old, head }: Commits, diffs: readonly FileDiff[]): Promise<readonly Followed[]> => {
  if (diffs.length === 0) return []
  const renamed = await renamesBetween(tree, old, head)
  let all: readonly Followed[] = []
  for (const diff of diffs) {
    const [path = diff.path, former = path] = pathsOf(diff)
    const place = renamed.get(path) ?? path
    // Under such a name nothing runs it any more.
    const isStillCheck = isTestOrCiFile(place) || !isTestOrCiFile(path)
    all = [...all, {
      diff, path, base: await textAt(tree, base, former), was: await textAt(tree, old, path), now: isStillCheck ? await textAt(tree, head, place) : null,
    }]
  }
  return all
}

// If its text is the same, the base branch has by now what the PR wanted.
const isGone = ({ diff, was, now }: Followed): boolean => (was === null ? diff.status !== 'removed' : was !== now)

/** Call the guard of the worktree before it. */
export const ownDiff = async (tree: string, headSha: string, { startedAt, how, head }: WorkOutput, { refreshed }: PrHistory): Promise<OwnDiff> => {
  if (head === null) throw new Error('the work has no commit yet')
  const onto = how === null ? null : (refreshed?.stopped?.onto ?? null)
  if (onto === null) return { own: await diffBetween(tree, startedAt, head), gone: [], before: [], lost: [] }
  const base = (await git(tree, ['merge-base', onto, headSha])).trim()
  const before = await diffBetween(tree, base, headSha)
  const after = await diffBetween(tree, onto, head)
  const own = changedByResolution(before, after)
  const isIn = (diffs: readonly FileDiff[]) => ({ path }: FileDiff) => diffs.some((d) => d.path === path)
  const touched = await follow(tree, { base, old: headSha, head }, before.filter((b) => isIn(own)(b) || !isIn(after)(b)))
  const gone = touched.filter((t) => !isIn(after)(t.diff) && pathsOf(t.diff).some(isTestOrCiFile) && isGone(t)).map((t) => t.diff)
  return { own, gone, before: before.filter((b) => isIn(own)(b) || isIn(gone)(b)), lost: findLostTests(touched) }
}
