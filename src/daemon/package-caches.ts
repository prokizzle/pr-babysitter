// Where package managers keep what they downloaded. A job that writes, and a check command, may write there too, or no
// package could be installed. Only folders that exist, and none that has to do with a login or with the program itself.
import { realpathSync, statSync } from 'node:fs'
import { join, sep } from 'node:path'
import { tmpdir } from 'node:os'
import { credentialPathsIn } from '../sandbox/credential-paths.js'

const IN_HOME = [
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

// The marks of the jobs are in the temporary folder. A command that could write there could make itself impossible to
// find.
export const packageCachesIn = (home: string, temporary = tmpdir()): readonly string[] => {
  const closed = [...credentialPathsIn(home), temporary].flatMap((path) => [path, realPath(path) ?? path])
  const real = IN_HOME.map((path) => realPath(join(home, path))).filter((path) => path !== null)
  return [...new Set(real)].filter((path) =>
    statSync(path).isDirectory() && !closed.some((c) => isIn(path, c) || isIn(c, path)))
}
