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

// What this line has in a list with one of the names, or in one whose name the hunk does not show.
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

interface Listed {
  readonly line: string
  readonly entries: readonly string[]
  // Whether the hunk shows which list it is.
  readonly isNamed: boolean
}

// The entries of such lists that are in changed lines. If the name of a list changed, all of its entries did.
const changedEntries = (lines: readonly Line[], rule: ListRule): readonly Listed[] => {
  const openers = openersOf(lines)
  return lines.flatMap(({ text, isChanged }, at) => {
    const opener = openers[at]
    if (!isChanged && opener?.isChanged !== true) return []
    return [{ line: text.trim(), entries: listed(text, opener, rule), isNamed: opener !== undefined || KEY.test(text) }]
  })
}

const entriesOf = (all: readonly Listed[]): readonly string[] => all.flatMap((l) => l.entries)

// The lines with an entry that was in no such list before. An entry that goes from a list without a name may have been
// in another list, such as `include`. Only for a line in the same hunk, and also without a name, is it the same list:
// where another list begins, the hunk shows its name.
export const addedEntries = (hunks: readonly Hunk[], rule: ListRule): readonly string[] => {
  const all = hunks.map((h) => ({ h, before: changedEntries(h.before, rule) }))
  const named = new Set(entriesOf(all.flatMap(({ before }) => before.filter((l) => l.isNamed))))
  return all.flatMap(({ h, before }) => {
    if (rule.only !== null && !h.after.some((l) => rule.only?.test(l.text))) return []
    const unnamed = new Set(entriesOf(before.filter((l) => !l.isNamed)))
    return changedEntries(h.after, rule)
      .filter(({ entries, isNamed }) => entries.some((entry) => !named.has(entry) && (isNamed || !unnamed.has(entry))))
      .map(({ line }) => line)
  })
}
