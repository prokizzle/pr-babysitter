// Looks for a program in the folders of a PATH, as a shell does, but without running it.
import { accessSync, constants, statSync } from 'node:fs'
import { delimiter, join } from 'node:path'

// Without the first ones babysit can do nothing. The others are the agents that it knows.
export const NEEDED_PROGRAMS = ['gh', 'git', 'jq'] as const
export const AGENT_PROGRAMS = ['claude', 'codex'] as const

export const canRun = (file: string): boolean => {
  try {
    accessSync(file, constants.X_OK)
    return statSync(file).isFile()
  } catch {
    return false
  }
}

export const isOnPath = (program: string, path: string): boolean =>
  path.split(delimiter).some((folder) => canRun(join(folder, program)))
