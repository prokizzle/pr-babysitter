// Looks for secrets in every commit that a push would publish, not only in the difference between its ends: others can
// read a commit also if a later one takes the secret out again.
import { diffBetween } from './diff.js'
import { git } from './git.js'
import { newLinesOf, outgoingProblems, type AddedLine, type OutgoingProblem } from './outgoing.js'

interface Commit {
  readonly sha: string
  readonly parents: readonly string[]
}

const keyOf = (l: AddedLine): string => JSON.stringify([l.path, l.line])

// Those that `tip` has and none of the others has, oldest first.
const commitsOf = async (tree: string, tip: string, without: readonly string[]): Promise<readonly Commit[]> => {
  const output = await git(tree, ['rev-list', '--topo-order', '--reverse', '--parents', tip, ...without.map((c) => `^${c}`), '--'])
  return output.split('\n').filter((l) => l !== '').map((l) => {
    const [sha = '', ...parents] = l.split(' ')
    return { sha, parents }
  })
}

// Of a merge, only what no parent has.
const linesOf = async (tree: string, { sha, parents }: Commit): Promise<readonly AddedLine[]> => {
  const from = parents.length > 0 ? parents : [(await git(tree, ['hash-object', '-t', 'tree', '--stdin'])).trim()]
  let sides: readonly (readonly AddedLine[])[] = []
  for (const parent of from) sides = [...sides, newLinesOf(await diffBetween(tree, parent, sha))]
  const [first = [], ...others] = sides
  const keys = others.map((lines) => new Set(lines.map(keyOf)))
  return first.filter((l) => keys.every((side) => side.has(keyOf(l))))
}

const allLinesOf = async (tree: string, commits: readonly Commit[]): Promise<readonly AddedLine[]> => {
  let all: readonly AddedLine[] = []
  for (const commit of commits) all = [...all, ...(await linesOf(tree, commit))]
  return all
}

/**
 * `published` is the head of the PR, and `onto` the commit of the base branch that a rebase or merge brings in. What
 * the PR shows already is no new secret. Also for a rebase that stopped half way. Call the guard of the worktree before it.
 */
export const secretsToPublish = async (tree: string, published: string, onto: string | null): Promise<readonly OutgoingProblem[]> => {
  const base = onto === null ? [] : [onto]
  const lines = await allLinesOf(tree, await commitsOf(tree, 'HEAD', [published, ...base]))
  const old = new Set((onto === null ? [] : await allLinesOf(tree, await commitsOf(tree, published, base))).map(keyOf))
  return outgoingProblems({ texts: [], addedLines: lines.filter((l) => !old.has(keyOf(l))) })
}
