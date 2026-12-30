// What an update by Dependabot or Renovate changes. Both say it in the PR's description, and only there.
// Whatever cannot be read becomes a change without versions, which counts as a major one.
import type { DependencyChange } from '../../protocol/forge.js'
import type { PullRequest } from './pull-request.js'

// By account ID, because anybody can choose a similar name.
const BOTS: ReadonlySet<number> = new Set([49_699_333, 29_139_614])

const UNNAMED = 'a package'
const LONGEST_LINE = 5000

const unread = (name: string): DependencyChange => ({ name: name || UNNAMED, from: null, to: null })

// Release notes are in `<details>`. They are text of strangers, and may hold tables of their own.
const outsideDetails = (body: string): string => {
  let depth = 0
  let kept: readonly string[] = []
  let from = 0
  for (const { 0: tag, 1: slash, index } of body.matchAll(/<(\/?)details\b/gi)) {
    if (depth === 0) kept = [...kept, body.slice(from, index)]
    depth = slash === '' ? depth + 1 : Math.max(0, depth - 1)
    from = index + tag.length
  }
  return [...kept, depth === 0 ? body.slice(from) : ''].join('\n')
}

// The text of a link, or the text itself.
const plain = (cell: string): string =>
  (/^\[([^\]]*)\]\(/.exec(cell)?.[1] ?? cell).replaceAll('`', '').trim()

// `^1.2.3` and `~1.2.3` allow no version below 1.2.3. Other ranges stay as they are.
const version = (text: string): string | null => plain(text).replace(/^[\^~](?=\d)/, '') || null

const cellsOf = (line: string): readonly string[] =>
  line.split('|').slice(1, -1).map((cell) => cell.trim())

type RowReader = (cells: readonly string[]) => DependencyChange

const rowReader = (header: readonly string[]): RowReader | null => {
  const [change, from, to] = ['Change', 'From', 'To'].map((name) => header.indexOf(name))
  const nameOf = (cells: readonly string[]) => plain(cells[0] ?? '') || UNNAMED
  if (from !== undefined && to !== undefined && from > 0 && to > 0)
    return (cells) => ({ name: nameOf(cells), from: version(cells[from] ?? ''), to: version(cells[to] ?? '') })
  if (change === undefined || change < 1) return null
  return (cells) => {
    const sides = plain(cells[change] ?? '').split(/→|->/)
    if (sides.length !== 2) return unread(nameOf(cells))
    return { name: nameOf(cells), from: version(sides[0] ?? ''), to: version(sides[1] ?? '') }
  }
}

const inTables = (lines: readonly string[]): readonly DependencyChange[] => {
  let reader: RowReader | null = null
  let changes: readonly DependencyChange[] = []
  let isInTable = false
  for (const line of lines) {
    const isRow = line.startsWith('|')
    if (isRow && !isInTable) reader = rowReader(cellsOf(line))
    else if (isRow && reader !== null && !/^[|\s:-]+$/.test(line)) changes = [...changes, reader(cellsOf(line))]
    isInTable = isRow
  }
  return changes
}

const inSentences = (lines: readonly string[]): readonly DependencyChange[] =>
  lines.flatMap((line) => {
    const [, name, from, to] = /^(?:Bumps|Updates) (\S+) from (\S+) to (\S+?)[.,]?(?: in .*)?$/.exec(line) ?? []
    if (name === undefined || from === undefined || to === undefined) return []
    return [{ name: plain(name) || UNNAMED, from: version(from), to: version(to) }]
  })

// Dependabot also names the packages in its first sentence, which has no versions if there are many.
const namedPackages = (lines: readonly string[]): readonly string[] =>
  lines
    .filter((line) => /^(?:Bumps|Updates) /.test(line))
    .flatMap((line) => [...line.matchAll(/\[([^[\]]+)\]\(/g)].map(([, name]) => plain(name ?? '')))

const announcedCount = (texts: readonly string[]): number =>
  Math.max(0, ...texts.flatMap((text) => [...text.matchAll(/\bwith (\d{1,4}) updates?\b/g)].map(([, n]) => Number(n))))

const keyOf = (c: DependencyChange): string => JSON.stringify([c.name, c.from, c.to])

export const readChanges = (title: string, body: string): readonly DependencyChange[] => {
  const all = outsideDetails(body).split('\n').map((line) => line.trim())
  const lines = all.filter((line) => line.length <= LONGEST_LINE)
  const tooLong = lines.length < all.length ? [unread(UNNAMED)] : []
  const found = [...new Map([...inTables(lines), ...inSentences(lines)].map((c) => [keyOf(c), c])).values()]
  const names = new Set(found.map((c) => c.name))
  const missing = [...new Set(namedPackages(lines))].filter((name) => !names.has(name)).map(unread)
  const rest = announcedCount([title, ...lines]) > found.length + missing.length ? [unread(UNNAMED)] : []
  return [...found, ...missing, ...rest, ...tooLong]
}

// null: the PR is not by one of these bots. On a fork somebody else controls the branch.
export const dependencyUpdate = (
  p: Pick<PullRequest, 'author' | 'isCrossRepository' | 'title' | 'body'>,
): { readonly changes: readonly DependencyChange[] } | null => {
  const isBots = p.author?.__typename === 'Bot' && BOTS.has(p.author.databaseId ?? -1)
  return isBots && !p.isCrossRepository ? { changes: readChanges(p.title, p.body) } : null
}
