// What git says about a worktree. Call its guard before any of these.
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { Stopped } from '../core/history.js'
import { git, tryGit } from './git.js'

export const headOf = async (tree: string): Promise<string> => (await git(tree, ['rev-parse', 'HEAD'])).trim()

export interface Stop extends Stopped {
  readonly how: 'rebase' | 'merge'
}

const commitAt = async (tree: string, ref: string): Promise<string> => (await git(tree, ['rev-parse', '--verify', ref])).trim()

// Where a rebase or merge stopped at conflicts. null: none is under way.
export const whereStopped = async (tree: string): Promise<Stop | null> => {
  const { code, stdout } = await tryGit(tree, ['rev-parse', '--absolute-git-dir'])
  // Not a repository that git can read, so git did not stop here either.
  if (code !== 0) return null
  const folder = stdout.trim()
  const state = ['rebase-merge', 'rebase-apply'].map((name) => join(folder, name)).find((path) => existsSync(path))
  const how = state !== undefined ? 'rebase' : existsSync(join(folder, 'MERGE_HEAD')) ? 'merge' : null
  if (how === null) return null
  const files = (await git(tree, ['diff', '--name-only', '--diff-filter=U', '-z'])).split('\0').filter((f) => f !== '')
  if (state === undefined) {
    const at = await commitAt(tree, 'MERGE_HEAD')
    return { how, at, onto: at, files }
  }
  return { how, at: await commitAt(tree, 'REBASE_HEAD'), onto: (await readFile(join(state, 'onto'), 'utf8')).trim(), files }
}

// Takes away what a command changed or left. What the repo ignores stays, such as installed packages.
export const cleanTo = async (tree: string, head: string): Promise<void> => {
  await git(tree, ['checkout', '-q', '-f', '--detach', head])
  await git(tree, ['clean', '-fdq'])
}
