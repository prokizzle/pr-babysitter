// Finds tests that a PR had added and that are gone after its conflicts were resolved. The new diff of the PR shows
// nothing of them, so they are looked for in the files themselves.
import { kindOfDeleted, roleOf, type FileRole } from './check-files.js'
import { isCaseIn, READINGS } from './test-cases.js'
import type { Weakening } from './weakening.js'

export interface FileTexts {
  readonly path: string
  // Where the PR began, at its old head, and after the resolution. null: there is no such file.
  readonly base: string | null
  readonly was: string | null
  readonly now: string | null
}

interface Case {
  // Its name, so that a test is the same one after its content was changed.
  readonly key: string
  readonly line: string
}

// So many lines can be between a test and what says that it is one.
const MOST_ATTRIBUTES = 20

const TITLE = /[(\s](["'`])((?:\\.|(?!\1).)+)\1/
const NAME = /\b(?!func\b)(\w+)\s*(?:<[^>]*>)?\(/
// What says that the function after it is a test. It can be on the line of the function, or above it.
const ATTRIBUTES = /^\s*(?:(?:@\w+(?:\([^)]*\))?|#\[[^\]]*\]|\[[^\]]*\])\s*)+/
const IS_CALL = /^\s*(?:x?it|x?test|fit|specify)\b/

const nameIn = (line: string): string | undefined => {
  const [title, name] = [TITLE.exec(line)?.[2], NAME.exec(line)?.[1]]
  return IS_CALL.test(line) ? title : (name ?? title)
}

const casesIn = (lines: readonly string[], role: FileRole): readonly Case[] => {
  const isCase = isCaseIn(role)
  return lines.flatMap((line, at) => {
    if (!isCase(line)) return []
    const own = line.replace(ATTRIBUTES, '')
    const isBare = own.trim() === ''
    const next = lines.slice(at + 1, at + 1 + MOST_ATTRIBUTES).find((l) => l.replace(ATTRIBUTES, '').trim() !== '')?.trim() ?? ''
    // As in `it(` with the name on the next line.
    const key = nameIn(isBare ? next : own) ?? `${line.trim()}\n${next}`
    return [{ key, line: isBare ? `${line.trim()} ${next}`.trim() : line.trim() }]
  })
}

const linesOf = (text: string | null): readonly string[] => (text ?? '').split(/\r?\n/)

const lostCases = ({ base, was, now }: FileTexts, role: FileRole): readonly string[] =>
  READINGS.flatMap((read) => {
    const at = (text: string | null) => Map.groupBy(casesIn(read(linesOf(text)), role), (c) => c.key)
    const [before, left] = [at(base), at(now)]
    return [...at(was)].flatMap(([key, all]) => {
      const lost = all.length - Math.max(before.get(key)?.length ?? 0, left.get(key)?.length ?? 0)
      return lost > 0 ? all.slice(-lost).map((c) => c.line) : []
    })
  })

export const findLostTests = (files: readonly FileTexts[]): readonly Weakening[] =>
  files.flatMap((file) => {
    const { path, base, was, now } = file
    const role = roleOf(path)
    if (role === null) return []
    const kind = base === null && was !== null && now === null ? kindOfDeleted(path) : null
    if (kind !== null) return [{ path, line: '', kind }]
    return [...new Set(lostCases(file, role))].map((line) => ({ path, line, kind: 'fewer test cases' }))
  })
