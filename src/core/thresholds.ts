// Finds numbers that a check has to reach, such as a coverage in percent, and that a change makes easier to reach.
import type { FileRole } from './check-files.js'
import type { Hunk } from './patch.js'

const NAMES_LIMIT = /thresh|coverage|\bcov\b|fail[-_]?under|minimum/i
// In the config of a test tool, or of many tools, these alone name a threshold: a hunk need not show what is above them.
const COVERAGE_KEY = /["']?\b(?:statements|branches|functions|lines)\b["']?\s*:/
const TARGET_KEY = /\btarget\s*:/
// For codecov this is no limit, but how far the coverage may drop. Without it, it may not drop.
const ALLOWED_DROP = 'threshold'
// Not a part of a version or a name.
const NUMBER = /(?<![\w.^~@-])\d+(?:\.\d+)?(?!\w|\.\d)/g
const LONGEST_NAME = 100

// The versions of packages, whose names often have "coverage" in them. A threshold that is taken for one is never
// found, so only what is surely a version counts.
const NAME = String.raw`(?<name>[\w@/.-]{1,100})`
const REQUIREMENT = String.raw`${NAME}(?:\[[^\]]{0,100}\])?\s*(?<range>(?:[<>=!~]=|[<>])[^"';#]{1,100})`
const VERSIONS: readonly RegExp[] = [
  // `coverage[toml]>=7,<8`, as an entry of a list or on a line of its own, with nothing else but the condition that can
  // come after a `;`. In a longer text it can be a comparison that a command makes.
  new RegExp(String.raw`(?<=(?:^|[[,])\s{0,40})(?<quote>["'])${REQUIREMENT}(?:;(?:(?!\k<quote>).){0,300})?\k<quote>(?=\s*(?:[\],#]|$))`, 'g'),
  // In tox, a name of the list or the conditions for the entry can come before it. In a list for pip, a backslash after it
  // says that the hashes follow.
  new RegExp(String.raw`^\s*(?:deps\s*=\s*)?(?:[\w{},.!-]{1,100}:\s+)?${REQUIREMENT}(?:[;#].*)?$`, 'g'),
  // `"coverage": "^7"` and `version "1.2"`
  new RegExp(String.raw`${NAME}["']?(?:\s*[:=]\s*|(?<=\bversion)\s+)(?<quote>["'])(?<range>[^"']{1,100})\k<quote>`, 'g'),
]
// `org.example:coverage-tool:1.2`
const COORDINATES = new RegExp(String.raw`["'][\w-]{1,50}(?:\.[\w-]{1,50}){1,9}:${NAME}:\d[\w.-]{0,50}["']`, 'g')
const SAYS_LIMIT = /thresh|under|minimum|required|(?:^|[-_.])min|statements|branches|functions|lines/i
// As in `coverageMin`.
const ENDS_IN_MIN = /[a-z]Min(?![a-z])/
const SAYS_VERSION = /version$/i
const PART = /^([<>=!~]=|[<>^~])?v?(\d[\w.*-]*)$/

const isLimit = (name: string): boolean => SAYS_LIMIT.test(name) || ENDS_IN_MIN.test(name)

// A limit is a whole number, a fraction up to 1 or a coverage in percent, which is seldom below 20. So `7.9`, `>=7`
// and `1.2.3` are versions, and `90`, `>= 90` and `0.9` need not be.
const LOWEST_PERCENT = 20
const isSurelyVersion = (part: string): boolean => {
  const [, sign, version] = PART.exec(part) ?? []
  if (version === undefined) return false
  const n = Number(version)
  return Number.isNaN(n) || (n > 1 && n < LOWEST_PERCENT && (sign !== undefined || version.includes('.')))
}

const isRange = (name: string, range: string): boolean => {
  const parts = range.replace(/\s\\$/, '').replace(/([<>=!~^])\s+/g, '$1').split(/[\s,|]+/).filter((p) => p !== '')
  return parts.every((p) => (SAYS_VERSION.test(name) ? PART.test(p) : isSurelyVersion(p)))
}

const withoutVersions = (line: string): string => {
  const rest = line.replace(COORDINATES, (found, name: string) => (isLimit(name) ? found : ' '))
  return VERSIONS.reduce((text, pattern) => text.replace(pattern, (found, ...args) => {
    const { name, range } = args.at(-1) as { readonly name: string; readonly range: string }
    return !isLimit(name) && isRange(name, range) ? ' ' : found
  }), rest)
}

const numbersIn = (line: string, hasPackages: boolean) => {
  const text = hasPackages ? withoutVersions(line) : line
  return [...text.matchAll(NUMBER)].map(({ index, 0: n }) => {
    const before = text.slice(Math.max(0, index - LONGEST_NAME), index).toLowerCase()
    // The last word before it.
    const name = before.replace(/["'\]\s:=(>]*$/, '').split(/[^\w-]/).at(-1)
    return { name, n: Number(n), line: line.trim() }
  })
}
type Limit = ReturnType<typeof numbersIn>[number]
type Found = { readonly line: string; readonly kind: string }

const compare = (name: string | undefined, was: Limit | undefined, is: Limit | undefined, role: FileRole): readonly Found[] => {
  if (role.coverageTargets && name === ALLOWED_DROP)
    return is !== undefined && is.n > (was?.n ?? 0) ? [{ line: is.line, kind: 'raised allowed drop' }] : []
  if (was === undefined) return []
  if (is !== undefined) return is.n < was.n ? [{ line: is.line, kind: 'lowered threshold' }] : []
  return role.testConfig || role.manifest || role.ci ? [{ line: was.line, kind: 'removed threshold' }] : []
}

export const easierThresholds = (hunks: readonly Hunk[], role: FileRole): readonly Found[] => {
  const isConfig = role.testConfig || role.manifest
  const limits = (lines: readonly string[]) =>
    Map.groupBy(
      lines
        .filter((l) => NAMES_LIMIT.test(l) || (isConfig && COVERAGE_KEY.test(l)) || (role.coverageTargets && TARGET_KEY.test(l)))
        .flatMap((l) => numbersIn(l, role.packages)),
      (l) => l.name,
    )
  const old = limits(hunks.flatMap((h) => h.removed))
  const now = limits(hunks.flatMap((h) => h.added))
  const found = [...new Set([...old.keys(), ...now.keys()])].flatMap((name) => {
    const [before, after] = [old.get(name) ?? [], now.get(name) ?? []]
    return Array.from({ length: Math.max(before.length, after.length) }, (_, i) => compare(name, before[i], after[i], role)).flat()
  })
  return [...new Map(found.map((f) => [`${f.kind} ${f.line}`, f])).values()]
}
