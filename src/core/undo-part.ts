// Finds the lines of a migration that only undo it. A part with an unclear start or end is left out,
// so that its lines are looked at like any others.

interface Line {
  readonly index: number
  readonly text: string
}

const UNDO_FILE = /\.down\.sql$/i
const SQL_FILE = /\.sql$/i
const SQL_MARKER = /^\s*--\s*(?:\+goose\s+|migrate:)(?:up|down)\b/i

const PYTHON_START = /^\s*def\s+down(?:grade)?\s*\([^()]*\)[^:]*:$/
const RUBY_START = /^\s*def\s+(?:self\.)?down\s*(?:\(\s*\))?$/

// `public async down(q: Q): Promise<void> `
const METHOD =
  /(?:(?:export|default|async|public|protected|private|static|override|function|fun|void|Task)\s+)*down\s*\([^()]*\)\s*(?::[^(){}.;]*)?/
    .source
// `exports.down = async function (knex) ` and `down: async (q) => `
const VALUE =
  /(?:(?:module\.)?exports\.down|(?:export\s+)?(?:const|let|var)\s+down|down)\s*(?::\s*[\w.<>]+\s*)?[:=]\s*(?:async\s+)?(?:function\b[^(]*\([^()]*\)\s*|(?:\([^()]*\)|\w+)\s*(?::[^(){}=;]*)?=>\s*)/
    .source
const HEAD = `^\\s*(?:${METHOD}|${VALUE})`
const OPEN_BLOCK = new RegExp(`${HEAD}\\{$`, 'i')
const HEAD_ONLY = new RegExp(`${HEAD}$`, 'i')
const ONE_LINE = new RegExp(
  `${HEAD}\\{[^{}]*\\}\\s*[;,]?$|^\\s*${VALUE}(?:await\\s+)?[\\w.]+(?:\\([^()]*\\)[\\w.]*)*[;,]?$`,
  'i',
)

const indentOf = ({ text }: Line): number => text.search(/\S|$/)

// The lines that are indented more than the first one, and the line after them.
const indentedPart = (first: Line, rest: readonly Line[]) => {
  const end = rest.findIndex((l) => l.text !== '' && indentOf(l) <= indentOf(first))
  const closing = end === -1 ? undefined : rest[end]
  return {
    body: end === -1 ? rest : rest.slice(0, end),
    closing: closing !== undefined && indentOf(closing) === indentOf(first) ? closing.text.trim() : '',
  }
}

// True if every closing brace has its opening one, and none is left open.
const isBalanced = (lines: readonly Line[]): boolean => {
  let depth = 0
  for (const brace of lines.flatMap((l) => l.text.match(/[{}]/g) ?? [])) {
    depth += brace === '{' ? 1 : -1
    if (depth < 0) return false
  }
  return depth === 0
}

const undoPartFrom = (first: Line, rest: readonly Line[]): readonly Line[] => {
  if (ONE_LINE.test(first.text)) return [first]
  if (PYTHON_START.test(first.text)) return indentedPart(first, rest).body
  if (RUBY_START.test(first.text)) {
    const { body, closing } = indentedPart(first, rest)
    return /^end\b/.test(closing) && !body.some((l) => /\bdef\b/.test(l.text)) ? body : []
  }
  const opensOnNextLine = HEAD_ONLY.test(first.text) && rest[0]?.text.trim() === '{'
  if (!opensOnNextLine && !OPEN_BLOCK.test(first.text)) return []
  const { body, closing } = indentedPart(first, opensOnNextLine ? rest.slice(1) : rest)
  return closing.startsWith('}') && isBalanced(body) ? body : []
}

const afterDownMarker = (lines: readonly Line[]): readonly Line[] => {
  let isDown = false
  return lines.filter(({ text }) => {
    const marker = SQL_MARKER.exec(text)
    if (marker !== null) isDown = /down$/i.test(marker[0])
    return isDown
  })
}

// The new side of each hunk. Lines are missing between two hunks, so no part goes on from one to the next.
const hunks = (patch: string): readonly (readonly Line[])[] => {
  let hunk = 0
  const lines = patch.split('\n').map((raw, index) => {
    if (raw.startsWith('@@')) hunk += 1
    return { index, hunk, raw, text: raw.slice(1).trimEnd() }
  })
  return [...Map.groupBy(lines.filter((l) => /^[+ ]/.test(l.raw)), (l) => l.hunk).values()]
}

// The numbers of the patch's lines that are in an undo part, counted from 0.
export const undoLines = (path: string, patch: string): ReadonlySet<number> => {
  const find = (lines: readonly Line[]): readonly Line[] => {
    if (UNDO_FILE.test(path)) return lines
    if (SQL_FILE.test(path)) return afterDownMarker(lines)
    return lines.flatMap((line, i) =>
      /\bdown/i.test(line.text) ? undoPartFrom(line, lines.slice(i + 1)) : [],
    )
  }
  return new Set(hunks(patch).flatMap(find).map((l) => l.index))
}
