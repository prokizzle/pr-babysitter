// The git data of a worktree, which is not in the worktree but in the clone: <clone>/.git/worktrees/<name>. Whoever can
// write there can have git run a program: a rebase goes on with the lines of its todo file, and `commondir` says which
// configuration counts. Everything here only reads files, because git itself would already obey them.
import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync } from 'node:fs'
import { join, relative, resolve } from 'node:path'
import type { PrHistory } from '../core/history.js'

export type Tree = NonNullable<PrHistory['workspace']>
export type OwnGit = Pick<Tree, 'path' | 'gitFile' | 'gitLinks' | 'gitState'>

type Digests = ReadonlyMap<string, string>

// No git command of the program changes these after the worktree was made.
const LINK = /^(?:commondir|gitdir|config\.worktree)$/i
// git writes them also when it only looks, and runs nothing that they say. The last two are of its file watcher: a socket,
// and a folder of files that it only waits for.
const LOOSE = /^(?:index|index\.lock|sharedindex\..*|logs|ORIG_HEAD|FETCH_HEAD|COMMIT_EDITMSG|fsmonitor--daemon\.ipc|fsmonitor--daemon)$/

const folderOf = (path: string, gitFile: string): string => {
  const [, folder] = /^gitdir: (.+)\n?$/.exec(gitFile) ?? []
  if (folder === undefined) throw new Error(`${join(path, '.git')} does not say where the git data of the worktree is`)
  return resolve(path, folder)
}

// A link is its target, and never what it leads to.
const digestOf = (file: string): string => {
  const stat = lstatSync(file)
  if (!stat.isFile()) return stat.isSymbolicLink() ? `link to ${readlinkSync(file)}` : 'not a file'
  return createHash('sha256').update(readFileSync(file)).digest('hex')
}

const digestsOf = (folder: string, isMeant: (name: string) => boolean): Digests => {
  if (!lstatSync(folder, { throwIfNoEntry: false })?.isDirectory()) return new Map()
  const files = readdirSync(folder, { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
  const names = files.map((e) => relative(folder, join(e.parentPath, e.name)))
  return new Map(names.filter(isMeant).map((name) => [name, digestOf(join(folder, name))]))
}

// What stays the same for the whole life of the worktree.
export const linksOf = (path: string, gitFile: string): Digests => digestsOf(folderOf(path, gitFile), (name) => LINK.test(name))

// What git was in the middle of: HEAD, and every file of a rebase or merge that is not finished.
export const stateOf = (path: string, gitFile: string): Digests =>
  digestsOf(folderOf(path, gitFile), (name) => !LINK.test(name) && !LOOSE.test(name.split('/')[0] ?? ''))

const changedIn = (before: Digests, now: Digests): readonly string[] =>
  [...new Set([...before.keys(), ...now.keys()])].filter((name) => before.get(name) !== now.get(name)).toSorted()

/** The files of its git data that are not as they were recorded. Without a recorded state, only the links count. */
export const changedGitData = ({ path, gitFile, gitLinks, gitState }: OwnGit): readonly string[] => {
  const links = changedIn(gitLinks, linksOf(path, gitFile))
  const state = gitState === null ? [] : changedIn(gitState, stateOf(path, gitFile))
  return [...links, ...state].map((name) => join(folderOf(path, gitFile), name))
}

/** The real path of the clone's git folder. No job may write in it. Call the guard of the worktree first. */
export const sharedGitOf = ({ path, gitFile }: OwnGit): string => {
  const folder = folderOf(path, gitFile)
  return realpathSync(resolve(folder, readFileSync(join(folder, 'commondir'), 'utf8').trim()))
}
