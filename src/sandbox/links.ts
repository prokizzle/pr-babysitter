// Follows the links in and to protected paths, because the kernel checks where a link leads to.
import { readdirSync, realpathSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, sep } from 'node:path'

const codeOf = (error: unknown): unknown => (error instanceof Error && 'code' in error ? error.code : null)

// The kernel compares real paths. A path that does not exist yet is resolved as
// far as it does exist.
export const realPath = (path: string): string => {
  if (!isAbsolute(path)) throw new Error(`A sandbox path must be absolute: ${path}`)
  try {
    return realpathSync.native(path)
  } catch (error) {
    if (codeOf(error) !== 'ENOENT') throw error
    return join(realPath(dirname(path)), basename(path))
  }
}

// A login file can be a link into, say, a dotfiles folder: protect both.
const linkAndTarget = (path: string): readonly string[] => [join(realPath(dirname(path)), basename(path)), realPath(path)]

const NOT_LISTABLE: readonly unknown[] = ['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP']

// The links anywhere below a folder. Gives none for a file, and for a folder that this user, and so a command of
// this user, cannot list.
const linksBelow = (folder: string): readonly string[] => {
  try {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
      const path = join(folder, entry.name)
      if (entry.isSymbolicLink()) return [path]
      return entry.isDirectory() ? linksBelow(path) : []
    })
  } catch (error) {
    if (NOT_LISTABLE.includes(codeOf(error))) return []
    throw error
  }
}

const targetOf = (link: string): readonly string[] => {
  try {
    return [realPath(link)]
  } catch (error) {
    // A link that leads round in a circle opens nothing.
    if (NOT_LISTABLE.includes(codeOf(error))) return []
    throw error
  }
}

const holds = (folder: string, path: string): boolean => path === folder || path.startsWith(folder.endsWith(sep) ? folder : `${folder}${sep}`)

/**
 * The paths, where they lead to, and where the links in them lead to. A link inside a
 * folder is not followed to a place that holds one of the paths or one of `open`: such a
 * place, like the home folder, is not what the owner protects, and nothing would work.
 */
export const withLinkTargets = (paths: readonly string[], open: readonly string[]): readonly string[] => {
  const given = paths.flatMap(linkAndTarget)
  const kept = [...given, ...open]
  let found: ReadonlySet<string> = new Set(given)
  let next: readonly string[] = [...found]
  while (next.length > 0) {
    const targets = next.flatMap(linksBelow).flatMap(targetOf)
    next = [...new Set(targets)].filter((t) => !found.has(t) && !kept.some((k) => holds(t, k)))
    found = new Set([...found, ...next])
  }
  return [...found]
}
