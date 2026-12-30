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

// The versions of packages, whose names often have "coverage" in them. What `name` says decides: `fail_under` and
// `"lines"` are never packages.
const NAME = String.raw`(?<name>[\w@/.-]{1,100})`
const SIGNS = String.raw`(?:[<>=!~]=|[<>^~])`
const RANGE = String.raw`(?:${SIGNS}?\s*v?\d[\w.*-]{0,50}[\s,|]*){1,9}`
// `coverage[toml]>=7,<8`, in quotes or on a line of its own.
const REQUIREMENT = new RegExp(String.raw`(?:["']|^\s*(?:-\s+)?)${NAME}(?:\[[^\]]{0,100}\])?\s*(?:[<>=!~]=|[<>])\s*${RANGE}`, 'g')
const IN_MANIFEST: readonly RegExp[] = [
  // `"coverage": "^7"` and `version "1.2"`. A threshold is seldom in quotes.
  new RegExp(String.raw`${NAME}["']?(?:\s*[:=]\s*|(?<=\bversion)\s+)(?<quote>["'])\s*${RANGE}\k<quote>`, 'g'),
  // `org.example:coverage-tool:1.2`
  new RegExp(String.raw`["'][\w.-]{1,100}:${NAME}:\d[\w.-]{0,50}["']`, 'g'),
]
const SAYS_LIMIT = /thresh|under|(?:^|[-_.])min|statements|branches|functions|lines/i

const withoutVersions = (line: string, isManifest: boolean): string =>
  [REQUIREMENT, ...(isManifest ? IN_MANIFEST : [])].reduce(
    (text, pattern) => text.replace(pattern, (found, name: string) => (SAYS_LIMIT.test(name) ? found : ' ')), line)

const numbersIn = (line: string, isManifest: boolean) => {
  const text = withoutVersions(line, isManifest)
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
        .flatMap((l) => numbersIn(l, role.manifest)),
      (l) => l.name,
    )
  const old = limits(hunks.flatMap((h) => h.removed))
  const now = limits(hunks.flatMap((h) => h.added))
  const found = [...new Set([...old.keys(), ...now.keys()])].flatMap((name) => {
    const [before, after] = [old.get(name) ?? [], now.get(name) ?? []]
    return Array.from({ length: Math.max(before.length, after.length) }, (_, i) => compare(name, before[i], after[i], role)).flat()
  })
  return found.filter((f, i) => found.findIndex((g) => g.line === f.line && g.kind === f.kind) === i)
}
