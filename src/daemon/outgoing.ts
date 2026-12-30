// The last look at what others will see: replies, commit messages and new lines of code. A place and the name of the
// pattern are given, never the secret itself.
import { hunksOf } from '../core/patch.js'
import { findSecrets, redact } from '../shared/redact.js'

export interface AddedLine {
  readonly path: string
  readonly line: string
}

export interface OutgoingProblem {
  readonly where: string
  readonly pattern: string
}

// Without those that were already there. `diff` is that of the new commits, not that of the whole PR.
export const newLinesOf = (diff: readonly { readonly path: string; readonly patch: string }[]): readonly AddedLine[] =>
  diff.flatMap(({ path, patch }) => {
    const hunks = hunksOf(patch)
    const old = new Set(hunks.flatMap((h) => h.removed).map((l) => l.trim()))
    return hunks.flatMap((h) => h.added).filter((l) => !old.has(l.trim())).map((line) => ({ path, line }))
  })

export const outgoingProblems = (o: {
  readonly texts: readonly string[]
  readonly addedLines: readonly AddedLine[]
}): readonly OutgoingProblem[] => {
  const inTexts = o.texts.flatMap((text, i) => findSecrets(text).map((pattern) => ({ where: `text ${i + 1}`, pattern })))
  // Together, because a key can go on over many lines. The name of a file is seen by others too.
  const inFiles = [...Map.groupBy(o.addedLines, (l) => l.path)].flatMap(([path, lines]) =>
    [...new Set([path, lines.map((l) => l.line).join('\n')].flatMap(findSecrets))].map((pattern) => ({ where: redact(path), pattern })))
  return [...inTexts, ...inFiles]
}
