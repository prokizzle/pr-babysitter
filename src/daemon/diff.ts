// The difference between two commits, in the form in which a forge gives it, but whole.
import { git, tryGit } from './git.js'

export interface FileDiff {
  readonly path: string
  readonly status: string
  readonly patch: string
}

const OPTIONS = ['-M', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'] as const

const STATUS: Readonly<Record<string, string>> = { A: 'added', D: 'removed', R: 'renamed', C: 'added' }

interface Named {
  readonly path: string
  // The path before it was renamed.
  readonly former: string | null
  readonly status: string
  // A file that became a link, or the reverse, is shown as one that went and one that came.
  readonly parts: number
}

// One entry is a letter and a path. That of a renamed file has its old path before the new one.
const namesIn = (output: string): readonly Named[] => {
  const fields = output.split('\0').filter((f) => f !== '')
  let names: readonly Named[] = []
  for (let at = 0; at < fields.length;) {
    const letter = fields[at]?.[0] ?? ''
    const size = letter === 'R' || letter === 'C' ? 3 : 2
    names = [...names, {
      path: fields[at + size - 1] ?? '', former: letter === 'R' ? (fields[at + 1] ?? '') : null, status: STATUS[letter] ?? 'modified', parts: letter === 'T' ? 2 : 1,
    }]
    at += size
  }
  return names
}

// All lines of a file's content have a sign before them, so no text in a file can look like a header. Only \n ends a
// line for git.
const patchesIn = (output: string): readonly string[] => output.split(/(?<=\n)(?=diff --git )/).filter((p) => p !== '')

const namesBetween = async (tree: string, from: string, to: string): Promise<readonly Named[]> =>
  namesIn(await git(tree, ['diff', ...OPTIONS, '--name-status', '-z', from, to, '--']))

/** The new paths of the files that were renamed, by their old ones. Call the guard of the worktree before it. */
export const renamesBetween = async (tree: string, from: string, to: string): Promise<ReadonlyMap<string, string>> =>
  new Map((await namesBetween(tree, from, to)).flatMap(({ path, former }) => (former === null ? [] : [[former, path] as const])))

/** null: the commit has no such file. Call the guard of the worktree before it. */
export const textAt = async (tree: string, commit: string, path: string): Promise<string | null> => {
  const { code, stdout } = await tryGit(tree, ['cat-file', 'blob', `${commit}:${path}`])
  return code === 0 ? stdout : null
}

/** Call the guard of the worktree before it. A patch has its headers, also those of a renamed file. */
export const diffBetween = async (tree: string, from: string, to: string): Promise<readonly FileDiff[]> => {
  const names = await namesBetween(tree, from, to)
  const patches = patchesIn(await git(tree, ['diff', ...OPTIONS, from, to, '--']))
  const expected = names.reduce((sum, n) => sum + n.parts, 0)
  if (expected !== patches.length) throw new Error(`git names ${expected} changed files, and shows ${patches.length}`)
  let at = 0
  return names.map(({ path, status, parts }) => ({ path, status, patch: patches.slice(at, (at += parts)).join('') }))
}

const FORMER = /^rename from (.+)$/m
// Its paths, before and after.
export const pathsOf = ({ path, status, patch }: FileDiff): readonly string[] => {
  const former = status === 'renamed' ? FORMER.exec(patch)?.[1] : undefined
  return former === undefined ? [path] : [path, former]
}

// What a file adds and removes, without where.
const changesOf = (d: FileDiff | undefined): string =>
  (d?.patch ?? '').split('\n').filter((l) => /^[+-]/.test(l) && !/^(?:\+\+\+|---) /.test(l)).join('\n')

/**
 * What the resolution of conflicts did: the files that the PR still changes, but not in the same way as before. Those
 * that it no longer changes at all are not in `after`, so look for them separately.
 */
export const changedByResolution = (before: readonly FileDiff[], after: readonly FileDiff[]): readonly FileDiff[] =>
  after.filter((d) => changesOf(d) !== changesOf(before.find((b) => b.path === d.path)))
