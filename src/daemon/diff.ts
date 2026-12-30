// The difference between two commits, in the form in which a forge gives it, but whole.
import { git } from './git.js'

export interface FileDiff {
  readonly path: string
  readonly status: string
  readonly patch: string
}

const OPTIONS = ['-M', '--no-ext-diff', '--no-textconv', '--no-color', '--submodule=short', '--src-prefix=a/', '--dst-prefix=b/'] as const

const STATUS: Readonly<Record<string, string>> = { A: 'added', D: 'removed', R: 'renamed', C: 'added' }

interface Named {
  readonly path: string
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
    names = [...names, { path: fields[at + size - 1] ?? '', status: STATUS[letter] ?? 'modified', parts: letter === 'T' ? 2 : 1 }]
    at += size
  }
  return names
}

// All lines of a file's content have a sign before them, so no text in a file can look like a header. Only \n ends a
// line for git.
const patchesIn = (output: string): readonly string[] => output.split(/(?<=\n)(?=diff --git )/).filter((p) => p !== '')

/** Call the guard of the worktree before it. A patch has its headers, also those of a renamed file. */
export const diffBetween = async (tree: string, from: string, to: string): Promise<readonly FileDiff[]> => {
  const names = namesIn(await git(tree, ['diff', ...OPTIONS, '--name-status', '-z', from, to, '--']))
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

/** What the resolution of conflicts did: the files that the PR no longer changes in the same way as before. */
export const changedByResolution = (before: readonly FileDiff[], after: readonly FileDiff[]): readonly FileDiff[] =>
  after.filter((d) => changesOf(d) !== changesOf(before.find((b) => b.path === d.path)))
