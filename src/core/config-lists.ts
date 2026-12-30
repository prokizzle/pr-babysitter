// Finds new entries in a list of a config file, such as `exclude` in the settings for coverage.
import { isDash, openersOf } from './openers.js'
import type { Hunk, Line } from './patch.js'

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

// The quoted texts, or else what is there without brackets and dashes.
const entriesIn = (text: string): readonly string[] => {
  const quoted = [...text.matchAll(QUOTED)].map(([entry]) => entry.slice(1, -1))
  if (quoted.length > 0) return quoted
  const rest = text.replace(/^[\s-]+|[[\](){},]/g, '').trim()
  return rest === '' ? [] : [rest]
}

// What this line has in a list with one of the names.
const listed = (line: string, opener: Line | undefined, { names, isWholeFile }: ListRule): readonly string[] => {
  const named = KEY.exec(line)
  // Also `coverage: { exclude: ['a'] }`.
  const inside = names.exec(line)
  if (inside !== null && /^["']?\s*[:=]/.test(line.slice(inside.index + inside[0].length)))
    return entriesIn(line.slice(inside.index + inside[0].length).replace(/^["']?\s*[:=]/, ''))
  if (named !== null && !isDash(line)) return []
  if (opener !== undefined) return names.test(opener.text) || (isWholeFile && NEGATED.test(line)) ? entriesIn(line) : []
  return isWholeFile && BARE_ENTRY.test(line) ? entriesIn(line) : []
}

// The entries of such lists that are in changed lines. If the name of a list changed, all of its entries did.
const changedEntries = (lines: readonly Line[], rule: ListRule) => {
  const openers = openersOf(lines)
  return lines.flatMap(({ text, isChanged }, at) => {
    const opener = openers[at]
    return isChanged || opener?.isChanged === true ? [{ line: text.trim(), entries: listed(text, opener, rule) }] : []
  })
}

// The lines with an entry that was in no such list before.
export const addedEntries = (hunks: readonly Hunk[], rule: ListRule): readonly string[] => {
  const before = new Set(hunks.flatMap((h) => changedEntries(h.before, rule)).flatMap((l) => l.entries))
  return hunks
    .filter((h) => rule.only === null || h.after.some((l) => rule.only?.test(l.text)))
    .flatMap((h) => changedEntries(h.after, rule))
    .filter(({ entries }) => entries.some((entry) => !before.has(entry)))
    .map(({ line }) => line)
}
