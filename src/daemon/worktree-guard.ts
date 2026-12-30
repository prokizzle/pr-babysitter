// Finds what an agent or a check command could leave in a worktree so that a later git command runs it. git obeys the
// settings of every repository that it looks into, such as `core.fsmonitor`, which names a program.
import { lstat, readdir, readFile, rm } from 'node:fs/promises'
import { join, normalize } from 'node:path'
import { unlockFolder } from '../sandbox/unlock-folder.js'
import { git, tryGit } from './git.js'
import { changedGitData, type OwnGit } from './git-data.js'

export class WorktreeTampered extends Error {
  override readonly name = 'WorktreeTampered'
}

const codeOf = (error: unknown): string => (error instanceof Error && 'code' in error ? String(error.code) : String(error))

// The disk of a Mac makes no difference between .git and .GIT.
const isGit = (name: string): boolean => name.toLowerCase() === '.git'

const checkOwnGit = async ({ path, gitFile: expected }: OwnGit): Promise<void> => {
  const file = join(path, '.git')
  const isAsMade = async (): Promise<boolean> =>
    (await lstat(path)).isDirectory() && (await lstat(file)).isFile() && (await readFile(file, 'utf8')) === expected
  try {
    if (await isAsMade()) return
  } catch (error) {
    throw new WorktreeTampered(`${file} cannot be read: ${codeOf(error)}`, { cause: error })
  }
  throw new WorktreeTampered(`${file} is not the file that was made with the worktree`)
}

const checkGitData = (own: OwnGit): void => {
  let changed: readonly string[]
  try {
    changed = changedGitData(own)
  } catch (error) {
    throw new WorktreeTampered(`the git data of ${own.path} cannot be read: ${codeOf(error)}`, { cause: error })
  }
  if (changed.length > 0) throw new WorktreeTampered(`git data of the worktree was changed by something else than this program: ${changed.join(', ')}`)
}

// The folders below this one that have a .git of any kind, as paths from the top. Links are not followed: git does
// not follow them either. One folder after the other, so that the program can do other things in between.
const repositoriesBelow = async (top: string, folder = ''): Promise<readonly string[]> => {
  let entries
  try {
    entries = await readdir(join(top, folder), { withFileTypes: true })
  } catch (error) {
    throw new WorktreeTampered(`${join(top, folder)} cannot be read: ${codeOf(error)}`, { cause: error })
  }
  const own = folder !== '' && entries.some((e) => isGit(e.name)) ? [folder] : []
  let below: readonly (readonly string[])[] = []
  for (const e of entries.filter((e) => e.isDirectory() && !isGit(e.name))) {
    const found = await repositoriesBelow(top, folder === '' ? e.name : `${folder}/${e.name}`)
    if (found.length > 0) below = [...below, found]
  }
  return [...own, ...below.flat()]
}

const SUBMODULE = /^160000 [^\t]*\t/

const submodules = async (path: string): Promise<readonly string[]> =>
  (await git(path, ['ls-files', '--stage', '-z'])).split('\0').filter((l) => SUBMODULE.test(l)).map((l) => l.replace(SUBMODULE, ''))

// git leaves these alone. It says nothing of a folder with files of the PR, also if a pattern matches it.
const ignoredAmong = async (path: string, folders: readonly string[]): Promise<readonly string[]> => {
  // With ./ no name is taken for a pattern.
  const { code, stdout, stderr } = await tryGit(path, ['check-ignore', '-z', '--stdin'], folders.map((f) => `./${f}\0`).join(''))
  // 1: none of them.
  if (code !== 0 && code !== 1) throw new Error(`git check-ignore failed with code ${code}: ${stderr.trim()}`)
  return stdout.split('\0').map((f) => f.replace(/^\.\//, ''))
}

const isAtOrBelow = (path: string, folder: string): boolean => {
  const [a, b] = [path.toLowerCase(), folder.toLowerCase()]
  return folder === '.' || a === b || a.startsWith(`${b}/`)
}
const asFolder = (path: string): string => normalize(path).replace(/\/+$/, '')

/**
 * Rejects if git could be led to run something here. Call it before every git command, and before the workflow's script,
 * that follows an agent or a check command, and only after all processes of that job have ended.
 */
export const guardWorktree = async (own: OwnGit, returnedPaths: readonly string[]): Promise<void> => {
  const { path } = own
  // First, because only after these two can git be asked anything in this folder.
  await checkOwnGit(own)
  checkGitData(own)
  const found = await repositoriesBelow(path)
  if (found.length === 0) return
  const looked = await submodules(path)
  const returned = returnedPaths.map(asFolder)
  const used = found.filter((f) =>
    looked.some((s) => isAtOrBelow(f, s)) || returned.some((r) => isAtOrBelow(f, r) || isAtOrBelow(r, f)))
  // git refuses to answer for a path below a submodule, so only if there is none.
  const ignored = used.length > 0 ? [] : await ignoredAmong(path, found)
  const bad = used.length > 0 ? used : found.filter((f) => !ignored.includes(f))
  if (bad.length > 0) throw new WorktreeTampered(`there is another repository in the worktree: ${bad.map((f) => `${f}/.git`).join(', ')}`)
}

const isThere = (path: string): Promise<boolean> =>
  lstat(path).then(() => true, (error: unknown) => {
    if (codeOf(error) === 'ENOENT') return false
    throw error
  })

// For a worktree that is to go: the workflow's script runs git in it, unless it is already gone. Gives what was wrong
// with it. null: nothing was, and it is still there.
export const removeIfTampered = async (own: OwnGit): Promise<string | null> => {
  const { path } = own
  if (!(await isThere(path))) return null
  try {
    await guardWorktree(own, [])
    return null
  } catch (error) {
    if (!(error instanceof WorktreeTampered)) throw error
    await unlockFolder(path)
    await rm(path, { recursive: true, force: true })
    return error.message
  }
}
