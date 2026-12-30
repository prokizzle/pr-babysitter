// Where package managers keep what they downloaded. A job that writes, and a check command, may write there too, or no
// package could be installed. Only folders that exist, and none that has to do with a login or with the program itself.
import { realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import type { GlobalSettings } from '../core/settings-schema.js'
import { credentialPathsIn } from '../sandbox/credential-paths.js'

export const CACHES_IN_HOME = [
  'Library/pnpm/store',
  'Library/Caches/pnpm',
  '.npm/_cacache',
  'Library/Caches/Yarn',
  'Library/Caches/pip',
  '.cargo/registry',
  '.cargo/git',
  'go/pkg/mod',
  'Library/Caches/go-build',
  '.gradle/caches',
  'Library/Caches/org.swift.swiftpm',
  'Library/Caches/CocoaPods',
  '.bun/install/cache',
  '.cache/uv',
  '.yarn/berry/cache',
] as const

const realPath = (path: string): string | null => {
  try {
    return realpathSync(path)
  } catch {
    // It is not there.
    return null
  }
}

const isIn = (path: string, folder: string): boolean => path === folder || path.startsWith(`${folder}${sep}`)

type OwnFolders = GlobalSettings['sandbox']
const NONE: OwnFolders = { caches: [], closed: [] }

const pathIn = (home: string, path: string): string => path.replace(/^~(?=\/)/, () => home)

// The marks of the jobs are in the temporary folder. A command that could write there could make itself impossible to
// find.
export const packageCachesIn = (home: string, temporary = tmpdir(), own = NONE): readonly string[] => {
  const closed = [...credentialPathsIn(home), ...own.closed.map((path) => pathIn(home, path)), temporary].flatMap((path) => [path, realPath(path) ?? path])
  const caches = [...CACHES_IN_HOME.map((path) => join(home, path)), ...own.caches.map((path) => pathIn(home, path))]
  const real = caches.map(realPath).filter((path) => path !== null)
  return [...new Set(real)].filter((path) =>
    statSync(path).isDirectory() && !closed.some((c) => isIn(path, c) || isIn(c, path)))
}

export interface SandboxFolders {
  // May be written to.
  readonly extraWritable: readonly string[]
  // The owner's own, besides the known logins.
  readonly closed: readonly string[]
}

export const sandboxFolders = (home: string, own: OwnFolders): SandboxFolders => ({
  extraWritable: packageCachesIn(home, tmpdir(), own), closed: own.closed.map((path) => pathIn(home, path)),
})
