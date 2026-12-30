// Finds new entries in a list of a config file, such as `exclude` in the settings for coverage.
import type { Hunk, NewLine } from './patch.js'

export interface ListRule {
  readonly kind: string
  // The names of the lists.
  readonly names: RegExp
  // The hunk must also say this. null: it need not.
  readonly only: RegExp | null
  // Whether an entry counts too if the name of its list is not in the hunk.
  readonly isWholeFile: boolean
}

const QUOTED = /"[^"]*"|'[^']*'|`[^`]*`/g
const KEY = /^\s*(?:-\s+)?["']?[\w.-]+["']?\s*[:=]/
const BARE_ENTRY = /^\s*(?:-\s+\S.*|["'`][^"'`]*["'`],?)\s*$/
const NEGATED = /^\s*(?:-\s+)?["'`]!/

const indentOf = (line: string): number => line.search(/\S/)
const isDash = (line: string): boolean => /^\s*-\s/.test(line)

// The quoted texts, or else what is there without brackets and dashes.
const entriesIn = (text: string): readonly string[] => {
  const quoted = [...text.matchAll(QUOTED)].map(([entry]) => entry.slice(1, -1))
  if (quoted.length > 0) return quoted
  const rest = text.replace(/^[\s-]+|[[\](){},]/g, '').trim()
  return rest === '' ? [] : [rest]
}

// The line that opens the list of this one: the nearest one above that is indented less. In YAML it need not be.
const openerOf = (lines: readonly NewLine[], at: number, line: string): string | undefined =>
  lines
    .slice(0, at)
    .map((l) => l.text)
    .findLast((l) => l.trim() !== '' && (indentOf(l) < indentOf(line) || (isDash(line) && !isDash(l) && indentOf(l) === indentOf(line))))

// What this line adds to a list with one of the names.
const added = (lines: readonly NewLine[], at: number, line: string, { names, isWholeFile }: ListRule): readonly string[] => {
  const named = KEY.exec(line)
  // Also `coverage: { exclude: ['a'] }`.
  const inside = names.exec(line)
  if (inside !== null && /^["']?\s*[:=]/.test(line.slice(inside.index + inside[0].length)))
    return entriesIn(line.slice(inside.index + inside[0].length).replace(/^["']?\s*[:=]/, ''))
  if (named !== null && !isDash(line)) return []
  const opener = openerOf(lines, at, line)
  if (opener !== undefined) return names.test(opener) || (isWholeFile && NEGATED.test(line)) ? entriesIn(line) : []
  return isWholeFile && BARE_ENTRY.test(line) ? entriesIn(line) : []
}

// The lines that add an entry which was in no removed line.
export const addedEntries = (hunks: readonly Hunk[], rule: ListRule): readonly string[] => {
  const removed = new Set(hunks.flatMap((h) => h.removed).flatMap((l) => [l.trim(), ...entriesIn(l)]))
  return hunks
    .filter((h) => rule.only === null || h.after.some((l) => rule.only?.test(l.text)))
    .flatMap(({ after }) =>
      after.flatMap(({ text, isNew }, at) =>
        isNew && added(after, at, text, rule).some((entry) => !removed.has(entry)) ? [text.trim()] : []))
}
