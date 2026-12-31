// Says in words which checks a change makes easier to pass. Each is one sentence of the question to the owner.
import type { Weakening } from '../core/weakening.js'

const sentence = ({ path, line, kind }: Weakening): string => {
  const what = kind.replaceAll('_', ' ')
  return line.trim() === '' ? `In ${path}: ${what}.` : `In ${path}: ${what}: ${line.trim()}`
}

// Without those that the PR had before the conflicts were resolved.
export const weakenedIn = (now: readonly Weakening[], before: readonly Weakening[]): readonly string[] => {
  const known = new Set(before.map(sentence))
  return [...new Set(now.map(sentence))].filter((s) => !known.has(s))
}
