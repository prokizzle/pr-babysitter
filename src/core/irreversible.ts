// Finds changes that cannot be undone, such as a migration that drops data.
import type { ChangedFile } from './facts.js'
import { undoLines } from './undo-part.js'

const PROSE = /\.(?:md|mdx|markdown|txt|rst|adoc)$/i
const RISKY_PLACES: readonly RegExp[] = [
  // A folder or a part of a file name: `migrations/`, `db/migrate/`, `1.migration.ts`.
  /(?:^|[/_.-])migrat(?:e|ions?)(?:[/_.-]|$)/i,
  /Migration\.\w+$/,
  /(?:^|\/)alembic\/versions\//i,
  /\.sql$/i,
  /(?:^|\/)schema\.(?:rb|prisma|ts|js|py|php)$|\.prisma$/i,
  /\.tf(?:\.json)?$/i,
]

const DESTROYS: readonly RegExp[] = [
  /\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)\b/gi,
  /\bTRUNCATE\b/gi,
  // Migration helpers, such as `drop_table`, `dropColumn` and `remove_columns`.
  /drop_?(?:table|column)|remove_?column/gi,
]
// Goes on to the end of a statement without TYPE, so that no text is read twice.
const ALTER = /\bALTER\s[^;]*?(?:\bTYPE\b|;|$)/gi

const DELETE = /\bDELETE\s+FROM\b/gi
// A comment without an end hides the rest.
const SQL_COMMENT = /--.*|#\s.*|\/\*[\s\S]*?(?:\*\/|$)/g
// A name can be quoted, have several parts, or be filled in by the host language.
const NAME = /(?:\\?"[^"\n+;(),]+"|`[^`\n+;(),]+`|\[[^\]\n]+\]|[\w$#{}%:@-]+)/.source
const TABLE = new RegExp(`^\\s*(?:ONLY\\s+)?${NAME}(?:\\.${NAME})*`, 'i')
// Where a DELETE ends at the latest, after its table. Migration code often has no semicolon there.
// A quote ends the text that holds the statement.
const STATEMENT_END =
  /[;)"'`]|\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|EXECUTE)\b/i
// Not `x.where(...)` and not `{ where: ... }`.
const WHERE = /(?<!\.)\bWHERE\b(?!\s*:)/i

// A picture of the schema that a tool wrote beside its migrations. It is only compared, and never runs.
const SNAPSHOT = /(?:^|\/)meta\/\d+_snapshot\.json$/i

export const isRiskyPlace = (path: string): boolean =>
  !PROSE.test(path) && !SNAPSHOT.test(path) && RISKY_PLACES.some((place) => place.test(path))
const isRisky = ({ path }: ChangedFile): boolean => isRiskyPlace(path)

// Runs of added lines, without the undo part of a migration. No statement goes on from one to the next.
const addedBlocks = (path: string, patch: string): readonly string[] => {
  const undo = undoLines(path, patch)
  let block = 0
  const lines = patch.split('\n').map((line, i) => {
    const counts = line.startsWith('+') && !undo.has(i)
    if (!counts) block += 1
    return { block, counts, text: line.slice(1) }
  })
  const blocks = Map.groupBy(lines.filter((l) => l.counts), (l) => l.block)
  return [...blocks.values()].map((b) => b.map((l) => l.text).join('\n'))
}

// Spaces instead of comments, so that every position stays the same.
const withoutComments = (text: string): string =>
  text.replace(SQL_COMMENT, (comment) => comment.replace(/[^\n]/g, ' '))

// A WHERE that comes later than this is not looked for. Without a limit, a long line full of deletions takes minutes.
const LONGEST_STATEMENT = 2000

const hasWhere = (afterDelete: string): boolean => {
  const code = afterDelete.replace(TABLE, '')
  const end = code.search(STATEMENT_END)
  return WHERE.test(end === -1 ? code : code.slice(0, end))
}

// What looks like a comment can be part of a text, so the block is searched with and without comments.
const destructivePositions = (block: string): readonly number[] => {
  const code = withoutComments(block)
  const isWholeTable = (m: RegExpExecArray): boolean => {
    const end = m.index + m[0].length
    const isInComment = code.charAt(m.index) === ' '
    const after = (text: string) => text.slice(end, end + LONGEST_STATEMENT)
    const restOfLine = () => withoutComments(after(block).split('\n', 1).join(''))
    return !hasWhere(isInComment ? restOfLine() : after(code))
  }
  return [block, code].flatMap((text) => [
    ...DESTROYS.flatMap((pattern) => [...text.matchAll(pattern)]),
    ...[...text.matchAll(ALTER)].filter((m) => /TYPE$/i.test(m[0])),
    ...[...text.matchAll(DELETE)].filter(isWholeTable),
  ]).map((m) => m.index)
}

const lineNumbers = (text: string, positions: readonly number[]): ReadonlySet<number> => {
  let line = 0
  let from = 0
  return new Set(
    positions.toSorted((a, b) => a - b).map((position) => {
      line += text.slice(from, position).split('\n').length - 1
      from = position
      return line
    }),
  )
}

const destructiveLines = (block: string): readonly string[] => {
  const numbers = lineNumbers(block, destructivePositions(block))
  return block
    .split('\n')
    .filter((_, i) => numbers.has(i))
    .map((line) => line.trim())
}

export const findIrreversible = (
  files: readonly ChangedFile[],
): readonly { readonly path: string; readonly line: string }[] =>
  files.filter(isRisky).flatMap(({ path, patch }) => {
    // What cannot be seen could be anything.
    const lines =
      patch === null
        ? ['the diff is not available']
        : addedBlocks(path, patch).flatMap(destructiveLines)
    return lines.map((line) => ({ path, line }))
  })

// Migrations, SQL, database schemas and infrastructure.
export const touchesRiskyPlace = (files: readonly ChangedFile[]): boolean => files.some(isRisky)

// More than this is cut out of the prompt of an agent, which could then only say that it does not know. It is a bit less
// than what a prompt takes, because the text there has a line for each file and marks where secrets were.
const LONGEST_FOR_AGENT = 250_000
const LINE_FOR_FILE = 100

const sizeOf = ({ path, patch }: ChangedFile): number => (patch ?? '').length + path.length + LINE_FOR_FILE

// The same for a change that is too long to be judged. It names the largest file.
export const tooLongToJudge = (files: readonly ChangedFile[]): ReturnType<typeof findIrreversible> => {
  const risky = files.filter(isRisky).toSorted((a, b) => sizeOf(b) - sizeOf(a))
  if (risky.reduce((sum, file) => sum + sizeOf(file), 0) <= LONGEST_FOR_AGENT) return []
  const line = `the change of ${risky.length === 1 ? 'this file' : `the ${risky.length} files of this kind`} is too long for an agent to judge. Nothing in it was found that deletes data`
  return risky.slice(0, 1).map(({ path }) => ({ path, line }))
}
