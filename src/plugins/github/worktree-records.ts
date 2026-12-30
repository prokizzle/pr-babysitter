// Finds the worktree that the workflow's script made for a PR. The script keeps a record of each in the
// clone's git store.
import { existsSync } from 'node:fs'
import { readdir, readFile, realpath } from 'node:fs/promises'
import { dirname, join, sep } from 'node:path'
import { GhError } from './gh.js'
import { run, type Environment } from './process.js'

export interface Worktree {
  readonly path: string
  // Whether the folder is still there.
  readonly exists: boolean
  // The PR's head as the script last saw or pushed it.
  readonly recordedSha: string
}

// The lines of a record: PR, head branch and repository, base branch and repository, the head.
const PR_LINE = 0
const SHA_LINE = 5

const linesOf = async (command: string, args: readonly string[], path: string, env: Environment, signal: AbortSignal) => {
  const { code, stdout } = await run(command, args, { cwd: path, env, signal })
  return code === 0 ? stdout.trim() : null
}

// The same choice as in the script. A jj repo may have no `.git` of its own.
const storeOf = async (path: string, env: Environment, signal: AbortSignal): Promise<string> => {
  const git = (...args: readonly string[]) => linesOf('git', args, path, env, signal)
  // Most machines have no jj.
  const jj = (...args: readonly string[]) =>
    linesOf('jj', [...args, '--ignore-working-copy'], path, env, signal).catch(() => null)
  const store = await git('rev-parse', '--path-format=absolute', '--git-common-dir')
  const top = await git('rev-parse', '--show-toplevel')
  const jjRoot = await jj('root')
  const isJjInside = jjRoot !== null && !`${top ?? ''}/`.startsWith(`${await realpath(jjRoot)}/`)
  const found = isJjInside ? await jj('git', 'root') : store
  if (found === null) throw new GhError(`${path} is not a git repository`)
  return found
}

const readRecord = async (admin: string, pr: number): Promise<Worktree | null> => {
  const record = join(admin, 'pr-branch')
  if (!existsSync(record)) return null
  const lines = (await readFile(record, 'utf8')).split('\n')
  if (lines[PR_LINE] !== String(pr)) return null
  const path = (await readFile(join(admin, 'gitdir'), 'utf8')).trim().replace(/\/\.git$/, '')
  return { path, exists: existsSync(path), recordedSha: lines[SHA_LINE] ?? '' }
}

export const findWorktree = async (
  clone: string,
  pr: number,
  env: Environment,
  signal: AbortSignal,
): Promise<Worktree | null> => {
  const folder = join(await storeOf(clone, env, signal), 'worktrees')
  const names = existsSync(folder) ? (await readdir(folder)).toSorted() : []
  const records = await Promise.all(names.map((name) => readRecord(join(folder, name), pr)))
  return records.find((r) => r !== null) ?? null
}

// The script records real paths. The folder itself may not exist yet, or no longer.
const realOf = async (path: string): Promise<string> => {
  if (existsSync(path)) return realpath(path)
  const parent = dirname(path)
  return parent === path ? path : join(await realOf(parent), path.slice(parent.length))
}

export const isUnder = async (path: string, folder: string): Promise<boolean> =>
  path.startsWith(`${await realOf(folder)}${sep}`)
