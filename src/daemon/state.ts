// Where the program keeps what only its owner may see, and what a plugin gets of the environment.
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { openJournal, type Journal } from '../journal/journal.js'
import type { Clock } from './clock.js'

const OWNER_ONLY = 0o700

// Creates the folder if needed. Only its owner can enter it.
export const ownFolder = (folder: string): void => {
  mkdirSync(folder, { recursive: true, mode: OWNER_ONLY })
  // It may have been there already.
  chmodSync(folder, OWNER_ONLY)
}

export const openState = (folder: string, clock: Clock, onDamage?: (error: Error) => void): Journal => {
  ownFolder(folder)
  return openJournal(join(folder, 'journal.db'), clock.now, onDamage)
}

// A plugin gets nothing by itself. Without the last one, git cannot use the owner's SSH keys.
const FOR_PLUGINS = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'SSH_AUTH_SOCK'] as const

export const pluginEnvironment = (env: NodeJS.ProcessEnv): Readonly<Record<string, string>> =>
  Object.fromEntries(FOR_PLUGINS.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]])))

// `dir` is what the owner wrote. No shell reads it, so `~` has to be read here.
export const worktreesFolder = (dir: string | null, repo: string): string =>
  join((dir ?? '~/worktrees').replace(/^~(?=\/|$)/, homedir()), repo.split('/')[1] ?? repo)
