// Finds changes that cannot be undone, such as a migration that drops data.
import type { ChangedFile } from './facts.js'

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

const DESTROYS = [
  /\bDROP\s+(?:TABLE|COLUMN|SCHEMA|DATABASE)\b/,
  /\bTRUNCATE\b/,
  /\bALTER\s[^;]*?\bTYPE\b/,
  // Migration helpers, such as `drop_table`, `dropColumn` and `remove_columns`.
  /drop_?(?:table|column)|remove_?column/,
]
  .map((r) => r.source)
  .join('|')

const DELETE = /\bDELETE\s+FROM\b/gi
const SQL_COMMENT = /--.*$|\/\*[\s\S]*?\*\//gm
// Where a DELETE ends at the latest. Migration code often has no semicolon after it.
const STATEMENT_END = /[;)]|\b(?:SELECT|INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|EXECUTE)\b/i

const isRisky = ({ path }: ChangedFile): boolean =>
  !PROSE.test(path) && RISKY_PLACES.some((place) => place.test(path))

// Other lines become a semicolon, so that no statement continues in another part of the diff.
const addedText = (patch: string): string =>
  patch
    .split('\n')
    .map((line) => (line.startsWith('+') ? line.slice(1) : ';'))
    .join('\n')

const hasWhere = (afterDelete: string): boolean => {
  const code = afterDelete.replace(SQL_COMMENT, ' ')
  const end = code.search(STATEMENT_END)
  return /\bWHERE\b/i.test(end === -1 ? code : code.slice(0, end))
}

const destructiveLines = (patch: string): readonly string[] => {
  const text = addedText(patch)
  const deletes = [...text.matchAll(DELETE)].filter(
    (m) => !hasWhere(text.slice(m.index + m[0].length)),
  )
  const hits = [...text.matchAll(new RegExp(DESTROYS, 'gi')), ...deletes]
  const lineNumbers = new Set(hits.map((m) => text.slice(0, m.index).split('\n').length - 1))
  return text
    .split('\n')
    .filter((_, i) => lineNumbers.has(i))
    .map((line) => line.trim())
}

export const findIrreversible = (
  files: readonly ChangedFile[],
): readonly { readonly path: string; readonly line: string }[] =>
  files.filter(isRisky).flatMap(({ path, patch }) => {
    // What cannot be seen could be anything.
    const lines = patch === null ? ['the diff is not available'] : destructiveLines(patch)
    return lines.map((line) => ({ path, line }))
  })

// Migrations, SQL, database schemas and infrastructure.
export const touchesRiskyPlace = (files: readonly ChangedFile[]): boolean => files.some(isRisky)
