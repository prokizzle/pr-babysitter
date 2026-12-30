// Finds what an agent or a check command could leave in a worktree so that a later git command runs it. git obeys the
// settings of every repository that it looks into, such as `core.fsmonitor`, which names a program.
import { lstatSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import { join, normalize } from 'node:path'
import { gitNow } from './git.js'

export class WorktreeTampered extends Error {
  override readonly name = 'WorktreeTampered'
}

const codeOf = (error: unknown): string => (error instanceof Error && 'code' in error ? String(error.code) : String(error))

// The disk of a Mac makes no difference between .git and .GIT.
const isGit = (name: string): boolean => name.toLowerCase() === '.git'

const checkOwnGit = (path: string, expected: string): void => {
  const file = join(path, '.git')
  const isAsMade = (): boolean =>
    lstatSync(path).isDirectory() && lstatSync(file).isFile() && readFileSync(file, 'utf8') === expected
  try {
    if (isAsMade()) return
  } catch (error) {
    throw new WorktreeTampered(`${file} cannot be read: ${codeOf(error)}`, { cause: error })
  }
  throw new WorktreeTampered(`${file} is not the file that was made with the worktree`)
}

// The folders below this one that have a .git of any kind, as paths from the top. Links are not followed: git does
// not follow them either.
const repositoriesBelow = (top: string, folder = ''): readonly string[] => {
  let entries
  try {
    entries = readdirSync(join(top, folder), { withFileTypes: true })
  } catch (error) {
    throw new WorktreeTampered(`${join(top, folder)} cannot be read: ${codeOf(error)}`, { cause: error })
  }
  const own = folder !== '' && entries.some((e) => isGit(e.name)) ? [folder] : []
  const below = entries
    .filter((e) => e.isDirectory() && !isGit(e.name))
    .flatMap((e) => repositoriesBelow(top, folder === '' ? e.name : `${folder}/${e.name}`))
  return [...own, ...below]
}

const SUBMODULE = /^160000 [^\t]*\t/

const submodules = (path: string): readonly string[] =>
  gitNow(path, ['ls-files', '--stage', '-z']).split('\0').filter((l) => SUBMODULE.test(l)).map((l) => l.replace(SUBMODULE, ''))

// git leaves these alone. It says nothing of a folder with files of the PR, also if a pattern matches it.
const ignoredAmong = (path: string, folders: readonly string[]): readonly string[] =>
  // With ./ no name is taken for a pattern. 1: none of them.
  gitNow(path, ['check-ignore', '-z', '--stdin'], folders.map((f) => `./${f}\0`).join(''), [0, 1])
    .split('\0')
    .map((f) => f.replace(/^\.\//, ''))

const isAtOrBelow = (path: string, folder: string): boolean => {
  const [a, b] = [path.toLowerCase(), folder.toLowerCase()]
  return folder === '.' || a === b || a.startsWith(`${b}/`)
}
const asFolder = (path: string): string => normalize(path).replace(/\/+$/, '')

/**
 * Throws if git could be led to run something here. Call it before every git command, and before the workflow's script,
 * that follows an agent or a check command. `expectedGitFile` is the content of `.git` from when the worktree was made.
 */
export const guardWorktree = (path: string, expectedGitFile: string, returnedPaths: readonly string[]): void => {
  // First, because only after it can git be asked anything in this folder.
  checkOwnGit(path, expectedGitFile)
  const found = repositoriesBelow(path)
  if (found.length === 0) return
  const looked = submodules(path)
  const returned = returnedPaths.map(asFolder)
  const used = found.filter((f) =>
    looked.some((s) => isAtOrBelow(f, s)) || returned.some((r) => isAtOrBelow(f, r) || isAtOrBelow(r, f)))
  // git refuses to answer for a path below a submodule, so only if there is none.
  const ignored = used.length > 0 ? [] : ignoredAmong(path, found)
  const bad = used.length > 0 ? used : found.filter((f) => !ignored.includes(f))
  if (bad.length > 0) throw new WorktreeTampered(`there is another repository in the worktree: ${bad.map((f) => `${f}/.git`).join(', ')}`)
}

// For a worktree that is to go: the workflow's script runs git in it, unless it is already gone. Gives what was wrong
// with it. null: nothing was, and it is still there.
export const removeIfTampered = (path: string, expectedGitFile: string): string | null => {
  if (lstatSync(path, { throwIfNoEntry: false }) === undefined) return null
  try {
    guardWorktree(path, expectedGitFile, [])
    return null
  } catch (error) {
    if (!(error instanceof WorktreeTampered)) throw error
    rmSync(path, { recursive: true, force: true })
    return error.message
  }
}
