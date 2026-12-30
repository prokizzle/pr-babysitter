// Reads the unified diff of one file, with or without the header that git puts above it.

export interface Line {
  readonly text: string
  // Whether the other side of the diff does not have it here.
  readonly isChanged: boolean
}

export interface Hunk {
  readonly removed: readonly string[]
  readonly added: readonly string[]
  // The part of the file that the hunk shows, as it was and as it is.
  readonly before: readonly Line[]
  readonly after: readonly Line[]
}

const HUNK = /^@@ .*$/gm
const HEADER = /^(?:diff --git|index|similarity index|rename from|old mode|new file mode|deleted file mode|Binary files|---) /m

const readHunk = (body: string): Hunk => {
  const lines = body.split('\n').map((l) => l.replace(/\r$/, ''))
  const of = (signs: string) => lines.filter((l) => l !== '' && signs.includes(l.charAt(0)))
  const text = (line: string) => line.slice(1)
  const side = (sign: string) => of(` ${sign}`).map((l) => ({ text: text(l), isChanged: l.startsWith(sign) }))
  return {
    removed: of('-').map(text),
    added: of('+').map(text),
    before: side('-'),
    after: side('+'),
  }
}

export const hunksOf = (patch: string): readonly Hunk[] => {
  const [head = '', ...hunks] = patch.split(HUNK)
  // A line of a hunk can look like a header, but only a header comes before the first hunk.
  if (hunks.length > 0) return hunks.map(readHunk)
  return head.trim() === '' || HEADER.test(head) ? [] : [readHunk(head)]
}
