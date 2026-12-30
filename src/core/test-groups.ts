// The groups that a test is in, such as its `describe` blocks or its class, by how far each line is indented.
import { isComment } from './test-cases.js'

interface Group {
  readonly indent: number
  readonly title: string
}

// Also `])('title', ...`, which ends a table of groups or tests.
const CALL = /^\s*(?:\w+\.)?(?:[xf]?(?:describe|context)|suite)\b|^\s*\]\s*\)\s*\(/
const TYPE = /^\s*(?:[\w()]+\s+)*(?:class|struct|enum|interface|object|extension|mod|module|namespace|trait)\s+([\w.]+(?:::[\w.]+)*)/
// What says that the function or type after it is a test. It can be on the same line, or above it.
export const ATTRIBUTES = /^\s*(?:(?:@\w+(?:\([^)]*\))?|#\[[^\]]*\]|\[[^\]]*\])\s*)+/
// Its title is on the next line.
const OPEN_END = /\(\s*$/
const IS_WHOLE = /\}\s*;?\s*$/
const CLOSER = /^\s*(?:[\])}]|end\b)/
export const TITLE = /[(\s](["'`])((?:\\.|(?!\1)[^\\])+)\1/
// As in Ruby's `describe Name do`.
const CONSTANT = /(?:describe|context)[\s(]+([A-Z][\w:]*)/
// A group and its test in one line.
const ONE_LINE = /^\s*(?:describe|context|suite)(?:\.\w+)*\(\s*(["'`])((?:\\.|(?!\1)[^\\])+)\1\s*,[^{]*\{\s*(?=\S)/

const indentOf = (line: string): number => line.length - line.trimStart().length

const titleIn = (text: string): string | undefined => TITLE.exec(text)?.[2] ?? CONSTANT.exec(text)?.[1]

// null: no group begins in this line.
const groupIn = (line: string, after: string | undefined): string | null => {
  if (IS_WHOLE.test(line)) return null
  if (CALL.test(line)) {
    const next = OPEN_END.test(line) ? ` ${after?.trim() ?? ''}` : ''
    return titleIn(line + next) ?? line.trim()
  }
  return TYPE.exec(line.replace(ATTRIBUTES, ''))?.[1] ?? null
}

export interface Placed {
  readonly line: string
  // The titles of the groups around it, the outermost first.
  readonly outer: readonly string[]
}

export const placed = (lines: readonly string[]): readonly Placed[] => {
  let open: readonly Group[] = []
  return lines.map((line, at) => {
    if (line.trim() === '' || isComment(line)) return { line, outer: [] }
    const indent = indentOf(line)
    const around = open.filter((g) => g.indent < indent)
    const title = groupIn(line, lines[at + 1])
    if (title !== null) open = [...around, { indent, title }]
    else if (CLOSER.test(line)) open = around
    return { line, outer: around.map((g) => g.title) }
  })
}

// Takes a group off the front of a line that also has its test.
export const splitLine = (line: string): { readonly group: readonly string[]; readonly rest: string } => {
  const [start, , title] = ONE_LINE.exec(line) ?? []
  return start === undefined || title === undefined ? { group: [], rest: line } : { group: [title], rest: line.slice(start.length) }
}
