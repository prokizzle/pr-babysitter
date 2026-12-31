// How large a dependency update is, and whether a PR still is one.
import type { Actor, DependencyChange, PrFacts, Read } from './facts.js'

// People who pushed to the PR. The program pushes as the owner, so its own pushes are left out.
export const peopleWhoPushed = (
  f: PrFacts,
  ourPushes: ReadonlySet<string>,
): Read<readonly Actor[]> =>
  f.pushes.ok
    ? {
        ok: true,
        value: f.pushes.value
          .filter(({ by, sha }) => by.kind === 'person' && !ourPushes.has(sha))
          .map(({ by }) => by),
      }
    : f.pushes

const VERSION = /^v?(0|[1-9]\d*)(?:\.(\d+)(?:\.\d+)*)?$/

// Versions with the same line promise to be compatible. Below 1.0, each minor version is its own line.
// null: unreadable. A range or a pre-release promises nothing, so it is unreadable too.
const compatibleLine = (version: string | null): string | null => {
  const [, major, minor] = VERSION.exec(version ?? '') ?? []
  if (major === undefined) return null
  if (major !== '0') return major
  return minor === undefined ? null : `0.${minor}`
}

const isMinor = ({ from, to }: DependencyChange): boolean => {
  const line = compatibleLine(from)
  return line !== null && line === compatibleLine(to)
}

// 'none': not a dependency update, or handled as the PR of a person who pushed to it.
export const dependencyLevel = (
  f: PrFacts,
  ourPushes: ReadonlySet<string>,
): 'none' | 'minor' | 'major' => {
  if (!f.dependencyUpdate.ok) return 'major'
  if (f.dependencyUpdate.value === null) return 'none'
  const people = peopleWhoPushed(f, ourPushes)
  if (!people.ok) return 'major'
  if (people.value.length > 0) return 'none'
  const { changes } = f.dependencyUpdate.value
  return changes.length > 0 && changes.every(isMinor) ? 'minor' : 'major'
}
