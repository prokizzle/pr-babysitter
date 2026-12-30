// Finds what a line of a config file belongs to, by the indents.
import type { Line } from './patch.js'

const indentOf = (line: string): number => line.search(/\S/)
export const isDash = (line: string): boolean => /^\s*-\s/.test(line)

// Whether `above` can open the list of a line with this indent. In YAML the entries need not be indented more.
const canOpen = (above: string, indent: number, isEntry: boolean): boolean =>
  indentOf(above) < indent || (isEntry && !isDash(above) && indentOf(above) === indent)

// For each line the one that opens its list: the nearest one above that can. Goes over the lines once, because a patch
// can have very many. `open` holds those that are still the nearest one for some line that can come.
export const openersOf = (lines: readonly Line[]): readonly (Line | undefined)[] => {
  let open: readonly Line[] = []
  return lines.map((line) => {
    if (line.text.trim() === '') return undefined
    const indent = indentOf(line.text)
    const opener = open.findLast((l) => canOpen(l.text, indent, isDash(line.text)))
    open = [...open.filter((l) => canOpen(l.text, indent, isDash(line.text))), line]
    return opener
  })
}
